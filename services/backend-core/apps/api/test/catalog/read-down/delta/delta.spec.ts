/**
 * delta.spec.ts — 010 US2-DELTA acceptance (T040–T043).
 *
 * Exercises the real ReadDownController.getDeltas + ReadDownService.getDeltas
 * over Testcontainers Postgres (RLS-active) with the read-down fixtures seeded.
 * Reuses the snapshot harness (the same ReadDownController serves BOTH routes).
 *
 * The load-bearing property (data-model §3/§4): the stored change-log `op` is
 * ADVISORY — the delta READ re-resolves Tenant ⊕ Override per (tenant, store)
 * and DERIVES the wire op from CURRENT sellability. These tests prove that:
 *   - T040 upsert: a price change post-C yields an `upsert` with the freshly
 *     re-resolved row + an advanced cursor;
 *   - T041 removal tombstone: a retire post-C yields `remove_from_sellable`
 *     (row omitted), never an active row with a stale price;
 *   - T042 idempotent replay: the same `since` yields the same logical set; the
 *     R9 override-masking case (a tenant change to a field store S overrides) is
 *     a harmless idempotent re-upsert — S's resolved row is unchanged;
 *   - T043 snapshot_required (stale cursor) + foreign-scope cursor → non-disclosing;
 *   - RT-1625: a change whose LOWER sequence commits LAST is still served on the
 *     next delta read (the sequence is allocated before commit, so the cursor is a
 *     (writer_xid, sequence) position bounded by the snapshot xmin).
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1. WSL-only.
 */
import {
  READ_DOWN_FIXTURE_IDS,
  resetHarness,
  startSnapshotHarness,
  stopSnapshotHarness,
  STORE_A_X,
  TENANT_A,
  type HarnessHandle,
} from "../snapshot/__snapshot-harness";

let h: HarnessHandle;
const F = READ_DOWN_FIXTURE_IDS;
const ACTOR = "0a000000-0000-7000-8000-0000000000ac"; // ACTOR_A from the harness

// Dedicated products per mutating test — each delta test mutates its OWN product
// so destructive state (esp. T041's retire) never bleeds across the shared
// serial container. Each is priced+sellable (EGP 2dp) in tenant A; the masking
// product additionally carries an A-X override (8.50) over a DIFFERENT tenant
// price (9.99) — the discriminator that proves the override masks a tenant
// change. Seeded delta-local (not in seed-read-down) so the snapshot spec's
// item-set assertions are unaffected.
const P_UPSERT = "0a000000-0000-7000-8000-00000d020111";
const P_REMOVE = "0a000000-0000-7000-8000-00000d020222";
const P_REPLAY = "0a000000-0000-7000-8000-00000d020333";
const P_MASK = "0a000000-0000-7000-8000-00000d020444";
const P_MASK_OVERRIDE = "0a000000-0000-7000-8000-00000d020a44";
const P_LATE = "0a000000-0000-7000-8000-00000d020555";
const P_EARLY = "0a000000-0000-7000-8000-00000d020666";
const TENANT_A_ID = TENANT_A;
const STORE_AX_ID = STORE_A_X;

beforeAll(async () => {
  h = await startSnapshotHarness();
  if (!h.harness) return;
  // Seed the dedicated products (priced + active + representable, EGP 2dp).
  await h.harness.env.admin.query(
    `INSERT INTO tenant_products
       (id, tenant_id, name, default_price, default_currency_code, is_active,
        tax_category, created_by, updated_by)
     VALUES
       ($1, $5, 'D020 Upsert', '10.00', 'EGP', true, 'standard', $6, $6),
       ($2, $5, 'D020 Remove', '10.00', 'EGP', true, 'standard', $6, $6),
       ($3, $5, 'D020 Replay', '10.00', 'EGP', true, 'standard', $6, $6),
       ($4, $5, 'D020 Mask',   '9.99',  'EGP', true, 'standard', $6, $6),
       ($7, $5, 'D020 Late',   '10.00', 'EGP', true, 'standard', $6, $6),
       ($8, $5, 'D020 Early',  '10.00', 'EGP', true, 'standard', $6, $6)
     ON CONFLICT DO NOTHING`,
    [P_UPSERT, P_REMOVE, P_REPLAY, P_MASK, TENANT_A_ID, ACTOR, P_LATE, P_EARLY],
  );
  // The masking product's A-X override (8.50) — wins over the tenant 9.99.
  await h.harness.env.admin.query(
    `INSERT INTO store_product_overrides
       (id, tenant_id, store_id, product_id, price, currency_code,
        is_active, created_by, updated_by)
     VALUES ($1, $2, $3, $4, '8.50', 'EGP', true, $5, $5)
     ON CONFLICT DO NOTHING`,
    [P_MASK_OVERRIDE, TENANT_A_ID, STORE_AX_ID, P_MASK, ACTOR],
  );
}, 180_000);
afterAll(async () => {
  await stopSnapshotHarness(h);
}, 60_000);
beforeEach(() => resetHarness(h));

function skip(): boolean {
  if (!h.harness) {
    // eslint-disable-next-line no-console
    console.warn("[delta.spec] skipping — Docker unavailable");
    return true;
  }
  return false;
}

interface DeltaOp {
  op: "upsert" | "remove_from_sellable";
  product_id: string;
  row?: { price: { amount: string; currency_code: string } };
  row_cursor: string;
}
interface DeltaPage {
  ops: DeltaOp[];
  cursor: string;
  next_page_token: string | null;
}
interface SnapshotPage {
  items: Array<{ product_id: string }>;
  cursor: string;
  next_page_token: string | null;
}

/** Take a snapshot to obtain a current opaque cursor for (TENANT_A, STORE_A_X). */
async function snapshotCursor(): Promise<string> {
  const res = await h.harness!.http().get("/api/pos/v1/catalog/snapshot");
  expect(res.status).toBe(200);
  return (res.body as SnapshotPage).cursor;
}

/**
 * RT-1625: a change is served once every transaction that could still write a
 * lower position has finished. The horizon is the server-wide snapshot xmin, and
 * other spec files share this Postgres server, so a write that just committed
 * can wait behind another spec's open transaction. Re-read from the SAME `since`
 * until `served` holds (or the deadline passes and the caller's assertions fail).
 */
async function deltasUntil(
  since: string,
  served: (page: DeltaPage) => boolean,
  timeoutMs = 15_000,
): Promise<DeltaPage> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const res = await h.harness!.http().get("/api/pos/v1/catalog/deltas").query({ since });
    expect(res.status).toBe(200);
    const page = res.body as DeltaPage;
    if (served(page) || Date.now() > deadline) return page;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const has = (productId: string) => (page: DeltaPage): boolean =>
  page.ops.some((o) => o.product_id === productId);

/** Direct admin write to a catalog source table → fires the 0015 trigger. */
async function adminQuery(sql: string, params: unknown[]): Promise<void> {
  await h.harness!.env.admin.query(sql, params as never);
}

// ===========================================================================
// T040 — upsert after a price change
// ===========================================================================
describe("posGetCatalogDeltas — upsert after change (T040)", () => {
  it("a tenant_products price change after C yields an upsert + advanced cursor", async () => {
    if (skip()) return;
    const since = await snapshotCursor();
    // Change P_UPSERT's TENANT price (no override → the tenant price resolves).
    await adminQuery(
      `UPDATE tenant_products SET default_price = '11.00', updated_by = $2 WHERE id = $1`,
      [P_UPSERT, ACTOR],
    );
    const body = await deltasUntil(since, has(P_UPSERT));
    const op = body.ops.find((o) => o.product_id === P_UPSERT);
    expect(op).toBeDefined();
    expect(op!.op).toBe("upsert");
    expect(op!.row).toBeDefined();
    // No override on P_UPSERT → the new tenant price (11.00) re-resolves.
    expect(op!.row!.price.amount).toBe("11.00");
    // Cursor advanced past `since`.
    expect(body.cursor).not.toBe(since);
  });
});

// ===========================================================================
// T041 — removal tombstone (retire becomes not-sellable)
// ===========================================================================
describe("posGetCatalogDeltas — removal tombstone (T041)", () => {
  it("retiring a sellable product after C yields remove_from_sellable (row omitted)", async () => {
    if (skip()) return;
    const since = await snapshotCursor();
    // Retire P_REMOVE (its OWN product — the destructive mutation no longer
    // bleeds onto the products other tests assert sellable).
    await adminQuery(
      `UPDATE tenant_products SET retired_at = now(), updated_by = $2 WHERE id = $1`,
      [P_REMOVE, ACTOR],
    );
    const page = await deltasUntil(since, has(P_REMOVE));
    const op = page.ops.find(
      (o) => o.product_id === P_REMOVE,
    );
    expect(op).toBeDefined();
    expect(op!.op).toBe("remove_from_sellable");
    expect(op!.row).toBeUndefined(); // never an active row with a stale price
  });
});

// ===========================================================================
// T042 — idempotent replay + R9 override-masking
// ===========================================================================
describe("posGetCatalogDeltas — idempotent replay + R9 override-masking (T042)", () => {
  it("re-requesting the same `since` yields the same logical change set (FR-021)", async () => {
    if (skip()) return;
    const since = await snapshotCursor();
    await adminQuery(
      `UPDATE tenant_products SET default_price = '13.00', updated_by = $2 WHERE id = $1`,
      [P_REPLAY, ACTOR],
    );
    const a = await deltasUntil(since, has(P_REPLAY));
    const b = await deltasUntil(since, has(P_REPLAY));
    const opsA = a.ops;
    const opsB = b.ops;
    // Same logical set (same product_ids + ops). RT-1625: the advanced cursor is
    // the visibility horizon, which moves on as unrelated transactions finish,
    // so only the change set (FR-021) is compared, not the cursor token.
    expect(opsA.map((o) => o.product_id)).toContain(P_REPLAY);
    expect(opsB.map((o) => [o.product_id, o.op]).sort()).toEqual(
      opsA.map((o) => [o.product_id, o.op]).sort(),
    );
  });

  it("R9 override-masking: a tenant change to a field store A-X OVERRIDES is a harmless idempotent re-upsert", async () => {
    if (skip()) return;
    const since = await snapshotCursor();
    // P_MASK: tenant 9.99, but store A-X overrides price (8.50). The tenant-wide
    // (store_id IS NULL) change-log row appears in A-X's delta union; re-resolving
    // re-writes A-X's row to the SAME value (8.50 — the override still wins).
    await adminQuery(
      `UPDATE tenant_products SET default_price = '99.00', updated_by = $2 WHERE id = $1`,
      [P_MASK, ACTOR],
    );
    const page = await deltasUntil(since, has(P_MASK));
    const op = page.ops.find(
      (o) => o.product_id === P_MASK,
    );
    expect(op).toBeDefined();
    expect(op!.op).toBe("upsert");
    // The re-resolved row is UNCHANGED for A-X — the override masks the tenant
    // change (8.50, not 99.00). A harmless idempotent re-upsert.
    expect(op!.row!.price.amount).toBe("8.50");
  });
});

// ===========================================================================
// T043 — snapshot_required (stale cursor) + foreign-scope cursor
// ===========================================================================
describe("posGetCatalogDeltas — snapshot_required + foreign cursor (T043)", () => {
  it("a foreign-scope `since` cursor → non-disclosing 404 (FR-024)", async () => {
    if (skip()) return;
    // Mint a cursor under a DIFFERENT store, present it under (A, STORE_A_X).
    // A cursor encodes (tenant, store, seq); decode validates the scope.
    const foreign = Buffer.from(
      JSON.stringify({ t: TENANT_A, s: "0f000000-0000-7000-8000-0000000000ff", q: "1" }),
      "utf8",
    ).toString("base64url");
    const res = await h.harness!
      .http()
      .get("/api/pos/v1/catalog/deltas")
      .query({ since: foreign });
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("0f000000");
  });

  it("RT-1625: a legacy sequence-only `since` (issued before RT-1625) → snapshot_required (409)", async () => {
    if (skip()) return;
    await adminQuery(
      `UPDATE tenant_products SET default_price = '20.00', updated_by = $2 WHERE id = $1`,
      [F.sellableProduct, ACTOR],
    );
    // A pre-RT-1625 cursor carries only a sequence, which can sit past a lower
    // sequence that committed late. It is never trusted: the POS re-baselines.
    const legacy = Buffer.from(
      JSON.stringify({ t: TENANT_A, s: STORE_A_X, q: "0" }),
      "utf8",
    ).toString("base64url");
    const res = await h.harness!
      .http()
      .get("/api/pos/v1/catalog/deltas")
      .query({ since: legacy });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain("snapshot_required");
  });

  it("RT-1625: a `since` ahead of the current visibility horizon (another or restored database) → snapshot_required (409)", async () => {
    if (skip()) return;
    const ahead = Buffer.from(
      JSON.stringify({ t: TENANT_A, s: STORE_A_X, x: "18446744073709551615", q: "0" }),
      "utf8",
    ).toString("base64url");
    const res = await h.harness!
      .http()
      .get("/api/pos/v1/catalog/deltas")
      .query({ since: ahead });
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain("snapshot_required");
  });
});

// ===========================================================================
// RT-1625 — a lower sequence that commits last is served on the next read
// ===========================================================================
describe("posGetCatalogDeltas — late commit of a lower sequence (RT-1625)", () => {
  /** The newest change-log sequence of each product (admin: superuser, RLS bypassed). */
  async function newestSequence(productId: string): Promise<bigint> {
    const r = await h.harness!.env.admin.query<{ seq: string }>(
      `SELECT max(sequence)::text AS seq FROM catalog_change_log WHERE product_id = $1`,
      [productId],
    );
    return BigInt(r.rows[0]!.seq);
  }

  async function deltas(since: string): Promise<DeltaPage> {
    const res = await h.harness!.http().get("/api/pos/v1/catalog/deltas").query({ since });
    expect(res.status).toBe(200);
    return res.body as DeltaPage;
  }

  it("two concurrent writers, the lower sequence committing last: the next delta read still serves it", async () => {
    if (skip()) return;
    const since = await snapshotCursor();
    const late = await h.harness!.env.admin.connect();
    const early = await h.harness!.env.admin.connect();
    let lateOpen = false;
    try {
      // LATE takes the LOWER sequence first and holds its transaction open.
      await late.query("BEGIN");
      lateOpen = true;
      await late.query(
        `UPDATE tenant_products SET default_price = '31.00', updated_by = $2 WHERE id = $1`,
        [P_LATE, ACTOR],
      );
      // EARLY takes the HIGHER sequence and commits first.
      await early.query("BEGIN");
      await early.query(
        `UPDATE tenant_products SET default_price = '32.00', updated_by = $2 WHERE id = $1`,
        [P_EARLY, ACTOR],
      );
      await early.query("COMMIT");

      // A delta read while LATE is still running: LATE's change is invisible.
      // Before RT-1625 this read served EARLY and advanced the cursor to EARLY's
      // sequence, which is past LATE's, so LATE was never served.
      const during = await deltas(since);
      expect(during.ops.map((o) => o.product_id)).not.toContain(P_LATE);

      await late.query("COMMIT");
      lateOpen = false;
      // The scenario really is "lower sequence commits last".
      expect(await newestSequence(P_LATE)).toBeLessThan(await newestSequence(P_EARLY));

      // The POS persists the advanced cursor and reads again from it.
      // EARLY may already have been served by `during`; otherwise wait for it too.
      const after = await deltasUntil(during.cursor, (p) => has(P_LATE)(p) && (has(P_EARLY)(during) || has(P_EARLY)(p)));
      const served = [...during.ops, ...after.ops];
      const lateOp = after.ops.find((o) => o.product_id === P_LATE);
      expect(lateOp?.op).toBe("upsert");
      expect(lateOp?.row?.price.amount).toBe("31.00");
      // EARLY is served exactly by one of the two reads, at its new price.
      const earlyOp = served.find((o) => o.product_id === P_EARLY);
      expect(earlyOp?.row?.price.amount).toBe("32.00");
    } finally {
      if (lateOpen) await late.query("ROLLBACK").catch(() => undefined);
      late.release();
      early.release();
    }
  });

  it("a delta page never advances its cursor past a writer that is still running", async () => {
    if (skip()) return;
    const since = await snapshotCursor();
    const open = await h.harness!.env.admin.connect();
    let isOpen = false;
    try {
      await open.query("BEGIN");
      isOpen = true;
      await open.query(
        `UPDATE tenant_products SET default_price = '41.00', updated_by = $2 WHERE id = $1`,
        [P_LATE, ACTOR],
      );
      // A change that commits while `open` is still running.
      await adminQuery(
        `UPDATE tenant_products SET default_price = '42.00', updated_by = $2 WHERE id = $1`,
        [P_EARLY, ACTOR],
      );
      const first = await deltas(since);
      const replay = await deltas(first.cursor);
      // Nothing past the running writer is served yet, and re-reading from the
      // returned cursor is stable (it did not jump past the running writer).
      expect(replay.ops.map((o) => o.product_id)).not.toContain(P_LATE);

      await open.query("COMMIT");
      isOpen = false;
      const after = await deltasUntil(first.cursor, (p) => has(P_LATE)(p) && has(P_EARLY)(p));
      const ids = after.ops.map((o) => o.product_id);
      expect(ids).toContain(P_LATE);
      expect(ids).toContain(P_EARLY);
    } finally {
      if (isOpen) await open.query("ROLLBACK").catch(() => undefined);
      open.release();
    }
  });
});
