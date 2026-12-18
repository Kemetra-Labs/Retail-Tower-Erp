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
 *   - `pricing` serves the Pricing resolver's price with Store > Book precedence, excludes a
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
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import {
  resetHarness,
  startSnapshotHarness,
  stopSnapshotHarness,
  type HarnessHandle,
} from "./snapshot/__snapshot-harness";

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
/** Legacy 5.00, no Pricing event: sellable under legacy, excluded under pricing. */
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
  const res = await h.harness!.http().get("/api/pos/v1/catalog/snapshot");
  expect(res.status).toBe(200);
  return res.body as SnapshotPage;
}

async function deltas(since: string): Promise<{ status: number; body: unknown }> {
  const res = await h.harness!.http().get("/api/pos/v1/catalog/deltas").query({ since });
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

  it("pricing serves the resolver price (Store scope beats Book), excludes the unpriced, keeps override tax", async () => {
    if (skip()) return;
    await setAuthority("pricing");
    const page = await snapshot();
    // Store-scope 11.00, not Book 12.00, not the legacy override 8.50.
    expect(priceOf(page, P_PRICED)).toBe("11.00");
    expect(page.items.find((row) => row.product_id === P_PRICED)?.tax_category).toBe("reduced");
    // No Pricing event: excluded, never the legacy 5.00.
    expect(priceOf(page, P_LEGACY_ONLY)).toBeUndefined();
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
