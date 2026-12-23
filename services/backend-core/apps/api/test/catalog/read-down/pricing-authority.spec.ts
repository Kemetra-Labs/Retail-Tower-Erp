/**
 * pricing-authority.spec.ts — pricing bundle B (spec 044 §6.1): the sell-path branch and the
 * delta signal, over the real ReadDownController + ReadDownService (snapshot harness,
 * Testcontainers Postgres, RLS-active).
 *
 * A dedicated tenant/store/products, so flipping its authority never bleeds into the shared
 * read-down fixtures. Pricing data is hand-seeded at revision 1 (Book + default Zone + events,
 * the equivalence-sweep seed shape, triggers off via `session_replication_role = replica` — the
 * legacy-import authority-flip precedent), and the authority row is flipped by direct SQL the
 * same way: there is no cutover writer yet (PR-16b), which is exactly the state bundle B ships
 * in.
 *
 * What this proves:
 *   - legacy (and `cutover_in_progress`) serve the Tenant ⊕ Override COALESCE unchanged;
 *   - `pricing` serves the Pricing resolver's price with Store > Book precedence, never prices a
 *     product Pricing leaves unpriced (no legacy fallback), and keeps the override's
 *     `is_active` / `tax_category`;
 *   - the cursor carries the served pricing state, and the delta read answers
 *     `snapshot_required` on a flip either way, a publish advancing the head revision, and a
 *     passed scheduled-price boundary;
 *   - a pre-bundle-B cursor (no authority component) advances under legacy and re-baselines
 *     under pricing;
 *   - a multi-page snapshot walk under legacy serves every product once at one cursor (the
 *     page token's afterProductId survives beside the pinned authority component), and a
 *     pre-bundle-B page token (no component) continues the walk from its product id;
 *   - a missing authority row fails the snapshot closed (500), never legacy prices.
 * RTV-19 A2 (spec 044 §7.2, §7.3, §12; contract 1.3.0-draft), under `pricing` only:
 *   - active products without a current price are listed (snapshot and delta), never retired or
 *     inactive ones, never another tenant's, and every page and op validates against the contract;
 *   - a device without `X-Pos-Pricing-Capable: 1` is refused before any `snapshot_required`;
 *   - every flip forces one re-baseline, a legacy cursor held across a cutover and its rollback included.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import {
  resetHarness,
  startSnapshotHarness,
  stopSnapshotHarness,
  type HarnessHandle,
} from "./snapshot/__snapshot-harness";
import { schemaChecker } from "../../_helpers/scoped-http-harness";

const CAPABLE = { "x-pos-pricing-capable": "1" };

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = id("b1e001");
const TENANT = id("b1a001");
const STORE = id("b1c001");
const BOOK = id("b1b001");
const ZONE = id("b1b002");
const CS1 = id("b1b003");
const CS2 = id("b1b004");
/** Legacy 9.99, store override 8.50; Pricing Book 12.00, Store-scope 11.00 (Store wins). */
const P_PRICED = id("b1d001");
/** Legacy 5.00, no Pricing event: sellable under legacy, listed without a price under pricing. */
const P_LEGACY_ONLY = id("b1d002");
/** Pricing Book 20.00 now, 21.00 from FUTURE_MS: the scheduled-price boundary. */
const P_FUTURE = id("b1d003");
const OVERRIDE = id("b1d0a1");
const FUTURE_MS = Math.floor((Date.now() + 3_600_000) / 1000) * 1000;

let h: HarnessHandle;

interface SnapshotPage {
  items: Array<{
    product_id: string;
    price: { amount: string; currency_code: string };
    tax_category: string;
  }>;
  unpriced_items?: Array<{ product_id: string; tax_category: string }>;
  pricingAuthority: string;
  cursor: string;
  next_page_token: string | null;
}

function skip(): boolean {
  if (!h.harness) {
    // eslint-disable-next-line no-console
    console.warn("[pricing-authority.spec] skipping — Docker unavailable");
    return true;
  }
  return false;
}

/** Run `fn` on an admin client with triggers off (the authority-flip / hand-seed precedent). */
async function withReplica(fn: (query: (sql: string, params?: unknown[]) => Promise<unknown>) => Promise<void>): Promise<void> {
  const c = await h.harness!.env.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await fn((sql, params) => c.query(sql, params as never));
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

/** Flip the tenant's authority by direct SQL (no cutover writer exists yet). */
async function setAuthority(authority: "legacy" | "cutover_in_progress" | "pricing"): Promise<void> {
  await withReplica(async (query) => {
    await query(`UPDATE tenant_pricing_authority SET authority = $2 WHERE tenant_id = $1`, [TENANT, authority]);
  });
}

async function snapshot(): Promise<SnapshotPage> {
  const res = await h.harness!.http().get("/api/pos/v1/catalog/snapshot").set(CAPABLE);
  expect(res.status).toBe(200);
  return res.body as SnapshotPage;
}

async function deltas(since: string): Promise<{ status: number; body: unknown }> {
  const res = await h.harness!.http().get("/api/pos/v1/catalog/deltas").set(CAPABLE).query({ since });
  return { status: res.status, body: res.body };
}

const priceOf = (page: SnapshotPage, productId: string): string | undefined =>
  page.items.find((row) => row.product_id === productId)?.price.amount;

/** The decoded opaque cursor body (the test reads the mechanism; consumers must not). */
function cursorBody(cursor: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>;
}

const encodeBody = (body: Record<string, unknown>): string =>
  Buffer.from(JSON.stringify(body), "utf8").toString("base64url");

beforeAll(async () => {
  h = await startSnapshotHarness();
  if (!h.harness) return;
  const admin = h.harness.env.admin;
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'pricing-bundle-b@test.invalid') ON CONFLICT DO NOTHING`, [ACTOR]);
  await admin.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'pricing-bundle-b', 'Pricing Bundle B', 'EGP')`,
    [TENANT],
  );
  await admin.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES ($1, $2, 'PBB', 'PBB', 'UTC', true)`,
    [STORE, TENANT],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, default_price, default_currency_code, is_active, tax_category, created_by, updated_by)
     VALUES ($1, $4, 'PBB Priced', '9.99', 'EGP', true, 'standard', $5, $5),
            ($2, $4, 'PBB Legacy Only', '5.00', 'EGP', true, 'standard', $5, $5),
            ($3, $4, 'PBB Future', '20.00', 'EGP', true, 'standard', $5, $5)`,
    [P_PRICED, P_LEGACY_ONLY, P_FUTURE, TENANT, ACTOR],
  );
  // The override prices P_PRICED at 8.50 under legacy and carries its tax category under either
  // authority (the override still governs is_active / tax_category under Pricing).
  await admin.query(
    `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, price, currency_code, tax_category, created_by, updated_by)
     VALUES ($1, $2, $3, $4, '8.50', 'EGP', 'reduced', $5, $5)`,
    [OVERRIDE, TENANT, STORE, P_PRICED, ACTOR],
  );
  await withReplica(async (query) => {
    await query(
      `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, pricing_context, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', 'retail', true, $3, $3)`,
      [BOOK, TENANT, ACTOR],
    );
    await query(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, $3, 'DEFAULT', 'DEFAULT', true, $4, $4)`,
      [ZONE, TENANT, BOOK, ACTOR],
    );
    await query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, created_by_user_id, correlation_id, published_by_user_id, published_at)
       VALUES ($1, $2, 'pricing', 'legacy_import', 'seed', 'published', 1, $3, $3, $3, now())`,
      [CS1, TENANT, ACTOR],
    );
    await query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
       VALUES (gen_random_uuid(), $1, 1, $2, 'legacy_import', $3, $3)`,
      [TENANT, CS1, ACTOR],
    );
    const event = `INSERT INTO price_events (id, tenant_id, price_book_id, scope, store_id, product_id, price, currency_code, time_basis,
                                             effective_from, effective_to, state, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
                   VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'EGP', 'absolute', $7, $8, 'active', 1, $9, 'legacy_import', $10, $10)`;
    const past = new Date("2020-01-01T00:00:00Z");
    await query(event, [TENANT, BOOK, "book", null, P_PRICED, "12.00", past, null, CS1, ACTOR]);
    await query(event, [TENANT, BOOK, "store", STORE, P_PRICED, "11.00", past, null, CS1, ACTOR]);
    await query(event, [TENANT, BOOK, "book", null, P_FUTURE, "20.00", past, new Date(FUTURE_MS), CS1, ACTOR]);
    await query(event, [TENANT, BOOK, "book", null, P_FUTURE, "21.00", new Date(FUTURE_MS), null, CS1, ACTOR]);
  });
}, 180_000);

afterAll(async () => {
  await stopSnapshotHarness(h);
}, 60_000);

beforeEach(() => {
  resetHarness(h);
  if (h.harness) {
    h.harness.contextGuard.tenantId = TENANT;
    h.harness.contextGuard.storeId = STORE;
  }
});

describe("pricing bundle B — sell-path branch", () => {
  it("legacy serves the Tenant ⊕ Override COALESCE unchanged", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const page = await snapshot();
    expect(priceOf(page, P_PRICED)).toBe("8.50");
    expect(priceOf(page, P_LEGACY_ONLY)).toBe("5.00");
    expect(cursorBody(page.cursor)).toMatchObject({ pa: "legacy" });
  });

  it("legacy: a multi-page snapshot walk serves page 2+ (page-token product id beside the authority component)", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const pageAt = async (pageToken: string | null): Promise<SnapshotPage> => {
      const res = await h.harness!
        .http()
        .get("/api/pos/v1/catalog/snapshot")
        .query(pageToken === null ? { limit: 1 } : { limit: 1, page_token: pageToken });
      expect(res.status).toBe(200);
      return res.body as SnapshotPage;
    };
    // Ordered by product_id: P_PRICED, P_LEGACY_ONLY, P_FUTURE — all sellable under legacy.
    const first = await pageAt(null);
    expect(first.items.map((row) => row.product_id)).toEqual([P_PRICED]);
    expect(first.next_page_token).not.toBeNull();
    // The token carries the page position (`a`) AND the pinned authority (`pa`), neither
    // overwriting the other.
    expect(cursorBody(first.next_page_token!)).toMatchObject({ a: P_PRICED, pa: "legacy" });

    const second = await pageAt(first.next_page_token);
    expect(second.items.map((row) => row.product_id)).toEqual([P_LEGACY_ONLY]);
    expect(second.cursor).toBe(first.cursor);
    const third = await pageAt(second.next_page_token);
    expect(third.items.map((row) => row.product_id)).toEqual([P_FUTURE]);
    expect(third.cursor).toBe(first.cursor);
    expect(third.next_page_token).toBeNull();

    // A pre-bundle-B page token (no authority component) continues from its product id:
    // authority falls back to the current (legacy) state, the pinned head is unchanged.
    const preBundleBody = cursorBody(first.next_page_token!);
    delete preBundleBody["pa"];
    const continued = await pageAt(encodeBody(preBundleBody));
    expect(continued.items.map((row) => row.product_id)).toEqual([P_LEGACY_ONLY]);
    expect(continued.cursor).toBe(first.cursor);
  });

  it("cutover_in_progress still serves legacy", async () => {
    if (skip()) return;
    await setAuthority("cutover_in_progress");
    const page = await snapshot();
    expect(priceOf(page, P_PRICED)).toBe("8.50");
    expect(priceOf(page, P_LEGACY_ONLY)).toBe("5.00");
    expect(cursorBody(page.cursor)).toMatchObject({ pa: "legacy" });
  });

  it("pricing serves the resolver price (Store scope beats Book), never prices the unpriced, keeps override tax", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    const page = await snapshot();
    // Store-scope 11.00, not Book 12.00, not the legacy override 8.50.
    expect(priceOf(page, P_PRICED)).toBe("11.00");
    expect(page.items.find((row) => row.product_id === P_PRICED)?.tax_category).toBe("reduced");
    // No Pricing event: listed without a price, never the legacy 5.00.
    expect(priceOf(page, P_LEGACY_ONLY)).toBeUndefined();
    expect(page.unpriced_items?.map((row) => row.product_id)).toEqual([P_LEGACY_ONLY]);
    expect(priceOf(page, P_FUTURE)).toBe("20.00");
    expect(cursorBody(page.cursor)).toMatchObject({ pa: "pricing", pr: 1, pb: FUTURE_MS });
  });

  it("a missing authority row fails closed (500), never legacy prices", async () => {
    if (skip()) return;
    await withReplica(async (query) => {
      await query(`DELETE FROM tenant_pricing_authority WHERE tenant_id = $1`, [TENANT]);
    });
    try {
      const res = await h.harness!.http().get("/api/pos/v1/catalog/snapshot");
      expect(res.status).toBe(500);
    } finally {
      await withReplica(async (query) => {
        await query(`INSERT INTO tenant_pricing_authority (tenant_id, authority) VALUES ($1, 'legacy')`, [TENANT]);
      });
    }
  });
});

describe("pricing bundle B — delta signal", () => {
  it("a flip to pricing makes a legacy cursor snapshot_required; a flip back does the same", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const legacyCursor = (await snapshot()).cursor;
    await setAuthority("pricing");
    expect((await deltas(legacyCursor)).status).toBe(409);
    const pricingCursor = (await snapshot()).cursor;
    expect((await deltas(pricingCursor)).status).toBe(200);
    await setAuthority("legacy");
    expect((await deltas(pricingCursor)).status).toBe(409);
    expect((await deltas(legacyCursor)).status).toBe(200);
  });

  it("a publish advancing the head revision makes the cursor snapshot_required", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    const cursor = (await snapshot()).cursor;
    expect(cursorBody(cursor)).toMatchObject({ pa: "pricing", pr: 1 });
    // A publish, hand-seeded as revision 2 (the publish runtime is covered by its own specs;
    // here only the head moving matters).
    await withReplica(async (query) => {
      await query(
        `INSERT INTO change_sets (id, tenant_id, domain, kind, title, state, revision_no, validated_at_revision,
                                  preview_hash, target_store_set_hash, sensitive,
                                  created_by_user_id, correlation_id, approved_by_user_id, approved_at,
                                  published_by_user_id, published_at)
         VALUES ($1, $2, 'pricing', 'standard', 'seed-2', 'published', 2, 1,
                 'sha256:' || repeat('0', 64), 'sha256:' || repeat('0', 64), false,
                 $3, $3, $3, now(), $3, now())`,
        [CS2, TENANT, ACTOR],
      );
      await query(
        `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, correlation_id)
         VALUES (gen_random_uuid(), $1, 2, $2, 'publish', $3, $3)`,
        [TENANT, CS2, ACTOR],
      );
    });
    expect((await deltas(cursor)).status).toBe(409);
    const fresh = (await snapshot()).cursor;
    expect(cursorBody(fresh)).toMatchObject({ pa: "pricing", pr: 2 });
    expect((await deltas(fresh)).status).toBe(200);
  });

  it("a passed scheduled-price boundary makes the cursor snapshot_required", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    const cursor = (await snapshot()).cursor;
    const body = cursorBody(cursor);
    expect(body).toMatchObject({ pa: "pricing", pb: FUTURE_MS });
    // The same cursor as it will read once FUTURE_MS has passed: its boundary in the past.
    const passed = encodeBody({ ...body, pb: Date.now() - 1000 });
    expect((await deltas(passed)).status).toBe(409);
    expect((await deltas(cursor)).status).toBe(200);
  });

  it("a pre-bundle-B cursor advances under legacy and re-baselines under pricing", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const body = cursorBody((await snapshot()).cursor);
    delete body["pa"];
    const preBundle = encodeBody(body);
    expect((await deltas(preBundle)).status).toBe(200);
    await setAuthority("pricing");
    expect((await deltas(preBundle)).status).toBe(409);
  });
});

/** A flip as the cutover and R1 make it: the authority and a new `authority_flip_sequence` together (spec 044 §6.3, §8.2). */
async function flip(authority: "legacy" | "pricing"): Promise<string> {
  const c = await h.harness!.env.admin.query<{ flip: string }>(
    `UPDATE tenant_pricing_authority
        SET authority = $2, authority_flip_sequence = nextval(pg_get_serial_sequence('catalog_change_log', 'sequence'))
      WHERE tenant_id = $1 RETURNING authority_flip_sequence::text AS flip`,
    [TENANT, authority],
  );
  return c.rows[0]!.flip;
}

describe("RTV-19 A2 — price-less rows under pricing", () => {
  /** Active, a first price only from FUTURE_MS. */
  const P_SCHEDULED = id("b1d011");
  /** Price-less like the one above, but retired, inactive, and inactive at this store. */
  const P_RETIRED = id("b1d012");
  const P_INACTIVE = id("b1d013");
  const P_STORE_OFF = id("b1d014");
  /** Throws when a body does not match the published schema. */
  const conforms = schemaChecker("read-down");

  beforeAll(async () => {
    if (!h.harness) return;
    const admin = h.harness.env.admin;
    await admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, is_active, retired_at, tax_category, created_by, updated_by)
       VALUES ($1, $5, 'PBB Scheduled', true, NULL, 'standard', $6, $6),
              ($2, $5, 'PBB Retired', true, NULL, 'standard', $6, $6),
              ($3, $5, 'PBB Inactive', true, NULL, 'standard', $6, $6),
              ($4, $5, 'PBB Store Off', true, NULL, 'standard', $6, $6)`,
      [P_SCHEDULED, P_RETIRED, P_INACTIVE, P_STORE_OFF, TENANT, ACTOR],
    );
    // The change log (0015) skips the INSERT of a product without a legacy price, and logs every edit of one.
    await admin.query(`UPDATE tenant_products SET name = 'PBB Scheduled 2' WHERE id = $1`, [P_SCHEDULED]);
    await admin.query(`UPDATE tenant_products SET retired_at = now() WHERE id = $1`, [P_RETIRED]);
    await admin.query(`UPDATE tenant_products SET is_active = false WHERE id = $1`, [P_INACTIVE]);
    await admin.query(
      `INSERT INTO store_product_overrides (id, tenant_id, store_id, product_id, is_active, created_by, updated_by)
       VALUES (gen_random_uuid(), $1, $2, $3, false, $4, $4)`,
      [TENANT, STORE, P_STORE_OFF, ACTOR],
    );
    await withReplica(async (query) => {
      await query(
        `INSERT INTO price_events (id, tenant_id, price_book_id, scope, product_id, price, currency_code, time_basis,
                                   effective_from, state, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
         VALUES (gen_random_uuid(), $1, $2, 'book', $3, '3.00', 'EGP', 'absolute', $4, 'active', 1, $5, 'legacy_import', $6, $6)`,
        [TENANT, BOOK, P_SCHEDULED, new Date(FUTURE_MS), CS1, ACTOR],
      );
    });
  });

  it("the snapshot lists the active price-less products, a scheduled price included, and no other", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    const page = await snapshot();
    expect(page.pricingAuthority).toBe("pricing");
    expect(page.items.map((row) => row.product_id)).toEqual([P_PRICED, P_FUTURE]);
    expect(page.unpriced_items!.map((row) => row.product_id)).toEqual([P_LEGACY_ONLY, P_SCHEDULED]);
    for (const row of page.unpriced_items!) expect(row).not.toHaveProperty("price");
    conforms("CatalogSnapshotPage", page);
  });

  it("legacy omits them and has no unpriced_items, with or without the header", async () => {
    if (skip()) return;
    for (const authority of ["legacy", "cutover_in_progress"] as const) {
      await setAuthority(authority);
      const [plain, capable] = [await h.harness!.http().get("/api/pos/v1/catalog/snapshot"), await snapshot()];
      expect(plain.status).toBe(200);
      const { cursor: _a, ...rest } = plain.body as SnapshotPage;
      const { cursor: _b, ...same } = capable;
      expect(rest).toEqual({ items: expect.any(Array), pricingAuthority: "legacy", next_page_token: null });
      expect(rest).toEqual(same);
      expect(capable.items.map((row) => row.product_id)).toEqual([P_PRICED, P_LEGACY_ONLY, P_FUTURE]);
    }
  });

  it("`limit` bounds both lists together, and a walk lists every product once", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    const priced: string[] = [];
    const unpriced: string[] = [];
    let token: string | null = null;
    do {
      const res = await h.harness!.http().get("/api/pos/v1/catalog/snapshot").set(CAPABLE).query({ limit: 2, ...(token === null ? {} : { page_token: token }) });
      expect(res.status).toBe(200);
      conforms("CatalogSnapshotPage", res.body);
      const page = res.body as SnapshotPage;
      expect(page.items.length + page.unpriced_items!.length).toBeLessThanOrEqual(2);
      priced.push(...page.items.map((row) => row.product_id));
      unpriced.push(...page.unpriced_items!.map((row) => row.product_id));
      token = page.next_page_token;
    } while (token !== null);
    expect([priced, unpriced]).toEqual([[P_PRICED, P_FUTURE], [P_LEGACY_ONLY, P_SCHEDULED]]);
  });

  it("a delta upserts a price-less product as unpriced_row, a priced one as row, and removes a retired one", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    const { cursor } = await snapshot();
    // From the start of the log: every product of the tenant changed since.
    const since = encodeBody({ ...cursorBody(cursor), x: "0", q: "0" });
    // The read serves a change once every lower transaction on the shared server has finished (RT-1625).
    const deadline = Date.now() + 20_000;
    let ops: Array<{ op: string; product_id: string; row?: unknown; unpriced_row?: unknown }> = [];
    for (;;) {
      const res = await deltas(since);
      expect(res.status).toBe(200);
      conforms("CatalogDeltaPage", res.body);
      ops = (res.body as { ops: typeof ops }).ops;
      if (ops.length === 7 || Date.now() > deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const shape = Object.fromEntries(ops.map((o) => [o.product_id, [o.op, "row" in o, "unpriced_row" in o]]));
    expect(shape).toEqual({
      [P_PRICED]: ["upsert", true, false],
      [P_FUTURE]: ["upsert", true, false],
      [P_LEGACY_ONLY]: ["upsert", false, true],
      [P_SCHEDULED]: ["upsert", false, true],
      [P_RETIRED]: ["remove_from_sellable", false, false],
      [P_INACTIVE]: ["remove_from_sellable", false, false],
      [P_STORE_OFF]: ["remove_from_sellable", false, false],
    });
  }, 60_000);
});

describe("RTV-19 A2 — the capability gate", () => {
  const read = (path: string, header: string | null, query: Record<string, unknown> = {}) => {
    const req = h.harness!.http().get(`/api/pos/v1/catalog/${path}`).query(query);
    return header === null ? req : req.set("X-Pos-Pricing-Capable", header);
  };
  const codeOf = (body: unknown): string => (body as { error: { code: string } }).error.code;

  it("legacy ignores the header, whatever it says", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const { cursor } = await snapshot();
    for (const header of [null, "0", "1", "yes"]) {
      expect((await read("snapshot", header)).status).toBe(200);
      expect((await read("deltas", header, { since: cursor })).status).toBe(200);
    }
  });

  it("pricing refuses anything but `1` with pos_upgrade_required, before every snapshot_required", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const legacyCursor = (await snapshot()).cursor;
    await setAuthority("pricing");
    const { cursor } = await snapshot();
    // Each of the last two is a snapshot_required for a capable device.
    const sequenceOnly = encodeBody({ t: TENANT, s: STORE, q: "1" });
    for (const since of [legacyCursor, sequenceOnly]) expect(codeOf((await deltas(since)).body)).not.toBe("pos_upgrade_required");
    for (const header of [null, "0", "", "true", "1, 1"]) {
      const snap = await read("snapshot", header);
      expect([snap.status, codeOf(snap.body)]).toEqual([409, "pos_upgrade_required"]);
      for (const since of [cursor, legacyCursor, sequenceOnly]) {
        const delta = await read("deltas", header, { since });
        expect([delta.status, codeOf(delta.body)]).toEqual([409, "pos_upgrade_required"]);
      }
    }
    // A foreign cursor stays a non-disclosing 404.
    expect((await read("deltas", null, { since: encodeBody({ ...cursorBody(cursor), s: ZONE }) })).status).toBe(404);
  });

  it("a walk that crosses a flip: refused on the page after a cutover, and after a rollback of a pricing walk", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const legacyWalk = ((await read("snapshot", null, { limit: 1 })).body as SnapshotPage).next_page_token!;
    await setAuthority("pricing");
    expect(codeOf((await read("snapshot", null, { limit: 1, page_token: legacyWalk })).body)).toBe("pos_upgrade_required");
    const pricingWalk = ((await read("snapshot", "1", { limit: 1 })).body as SnapshotPage).next_page_token!;
    await setAuthority("legacy");
    // Its pages still list price-less rows, so the header still decides; a fresh walk does not need it.
    expect(codeOf((await read("snapshot", null, { limit: 1, page_token: pricingWalk })).body)).toBe("pos_upgrade_required");
    const rest = await read("snapshot", "1", { page_token: pricingWalk });
    expect(rest.status).toBe(200);
    expect(rest.body).toMatchObject({ pricingAuthority: "pricing", unpriced_items: expect.arrayContaining([expect.objectContaining({ product_id: P_LEGACY_ONLY })]) });
    expect((await read("snapshot", null, { limit: 1 })).status).toBe(200);
  });
});

describe("RTV-19 A2 — every flip forces one re-baseline (spec 044 §7.3, §12)", () => {
  it("cutover and R1 with no catalogue change: each cursor from before a flip is refused once, none after", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const before = (await snapshot()).cursor;
    expect(cursorBody(before)).not.toHaveProperty("pf");
    const preBundle = encodeBody({ ...cursorBody(before), pa: undefined });
    expect((await deltas(before)).status).toBe(200);

    const cutover = await flip("pricing");
    expect((await deltas(before)).status).toBe(409);
    const during = (await snapshot()).cursor;
    expect(cursorBody(during)).toMatchObject({ pa: "pricing", pf: cutover });
    const next = await deltas(during);
    expect(next.status).toBe(200);
    expect(cursorBody((next.body as { cursor: string }).cursor)).toMatchObject({ pf: cutover });

    const rollback = await flip("legacy");
    expect(BigInt(rollback)).toBeGreaterThan(BigInt(cutover));
    expect((await deltas(during)).status).toBe(409);
    // Held across both flips: `legacy` on both sides, so only the flip sequence tells them apart.
    expect((await deltas(before)).status).toBe(409);
    expect((await deltas(preBundle)).status).toBe(409);
    const after = (await snapshot()).cursor;
    expect(cursorBody(after)).toMatchObject({ pa: "legacy", pf: rollback });
    expect((await deltas(after)).status).toBe(200);
  });

  it("a walk that crosses a flip ends on the cursor it began with, which the next delta refuses", async () => {
    if (skip()) return;
    await flip("pricing");
    const walk = (pageToken?: string) =>
      h.harness!.http().get("/api/pos/v1/catalog/snapshot").set(CAPABLE).query({ limit: 1, ...(pageToken === undefined ? {} : { page_token: pageToken }) });
    const first = (await walk()).body as SnapshotPage;
    await flip("legacy");
    await flip("pricing");
    const second = (await walk(first.next_page_token!)).body as SnapshotPage;
    expect(second.cursor).toBe(first.cursor);
    expect((await deltas(second.cursor)).status).toBe(409);
  });
});
