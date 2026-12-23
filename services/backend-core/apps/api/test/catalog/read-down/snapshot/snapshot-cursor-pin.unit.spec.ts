/**
 * RT-1312 F19 (RT447-F05) — a snapshot continuation reuses the head pinned on page 1.
 *
 * Before the fix, the controller passed only `page_token`, and the service re-read the
 * change-log head (`max(sequence)`) on every page. A catalog edit during a multi-page walk then
 * changed the cursor, and the POS rejected the whole refresh (read-down-client.ts cursor-drift
 * rule). The page token now carries the pinned head, so a continuation never re-reads it.
 * The database end-to-end proof is in snapshot.spec.ts (T033 + RT-1312 F19).
 */
import type { Pool, PoolClient } from "pg";

import { ReadDownCursorError, decodeCursor } from "../../../../src/catalog/read-down/read-down.cursor";
import { ReadDownService } from "../../../../src/catalog/read-down/read-down.service";
import type { SellPathPricingPort } from "../../../../src/catalog/store-resolution/sell-path-pricing.port";
import { encodeOpaque } from "../../../../src/common/cursor/opaque-cursor";

/** Pricing bundle B: a legacy-authority tenant; the resolver is never reached. */
const legacyPricing: SellPathPricingPort = {
  readState: async () => ({ servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null }),
  resolvePrices: async () => {
    throw new Error("resolvePrices must not run under legacy authority");
  },
  shadowCompare: async () => null,
};

const TENANT = "0a000000-0000-7000-8000-000013120001";
const STORE = "0a000000-0000-7000-8000-000013120002";
const AFTER = "0a000000-0000-7000-8000-000013120003";

/** A pool whose client answers the horizon query with `xmin` and every other read with no rows. */
function fakePool(xmin: string): { pool: Pool; headReads: () => number } {
  let headReads = 0;
  const client = {
    query: async (sql: string) => {
      if (/pg_snapshot_xmin\(pg_current_snapshot\(\)\)/i.test(sql)) {
        headReads += 1;
        return { rows: [{ xmin }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
  } as unknown as PoolClient;
  const pool = { connect: async () => client } as unknown as Pool;
  return { pool, headReads: () => headReads };
}

describe("RT-1312 F19 snapshot cursor pinned across pages", () => {
  it("a continuation page uses the head pinned in its page token, not the current head", async () => {
    const { pool, headReads } = fakePool("999");
    const service = new ReadDownService(pool, legacyPricing);
    const pageToken = encodeOpaque({ t: TENANT, s: STORE, a: AFTER, x: "77", q: "5" });

    const page = await service.getSnapshot(TENANT, STORE, { pageToken });

    expect(decodeCursor(page.cursor, TENANT, STORE)).toMatchObject({ xid: "77", sequence: "5" });
    expect(headReads()).toBe(0);
  });

  it("RT-1625: a first page pins the visibility horizon (xmin, 0) as its cursor", async () => {
    const { pool, headReads } = fakePool("999");
    const service = new ReadDownService(pool, legacyPricing);

    const page = await service.getSnapshot(TENANT, STORE, {});

    expect(decodeCursor(page.cursor, TENANT, STORE)).toMatchObject({ xid: "999", sequence: "0" });
    expect(headReads()).toBe(1);
  });

  it("RT-1625: a page token pinned before RT-1625 (sequence only) continues at the origin, so deltas replay and never skip", async () => {
    const { pool, headReads } = fakePool("999");
    const service = new ReadDownService(pool, legacyPricing);
    const pageToken = encodeOpaque({ t: TENANT, s: STORE, a: AFTER, q: "5" });

    const page = await service.getSnapshot(TENANT, STORE, { pageToken });

    expect(decodeCursor(page.cursor, TENANT, STORE)).toMatchObject({ xid: "0", sequence: "0" });
    expect(headReads()).toBe(0);
  });

  it("a page token without a pinned head (issued before the fix) still continues at the current head", async () => {
    const { pool } = fakePool("999");
    const service = new ReadDownService(pool, legacyPricing);
    const legacyToken = encodeOpaque({ t: TENANT, s: STORE, a: AFTER });

    const page = await service.getSnapshot(TENANT, STORE, { pageToken: legacyToken });

    expect(decodeCursor(page.cursor, TENANT, STORE)).toMatchObject({ xid: "999", sequence: "0" });
  });

  it.each([
    ["30 digits", "9".repeat(30)],
    ["one above bigint max", "9223372036854775808"],
    ["not digits", "12a"],
  ])("a page token whose pinned head is out of range (%s) is a cursor error, never a database error", async (_label, q) => {
    const { pool } = fakePool("999");
    const service = new ReadDownService(pool, legacyPricing);
    const pageToken = encodeOpaque({ t: TENANT, s: STORE, a: AFTER, q });

    await expect(service.getSnapshot(TENANT, STORE, { pageToken })).rejects.toBeInstanceOf(ReadDownCursorError);
  });

  it.each([
    ["21 digits", "1".repeat(21)],
    ["one above xid8 max", "18446744073709551616"],
    ["not digits", "7a"],
  ])("RT-1625: a page token whose pinned xid is out of range (%s) is a cursor error", async (_label, x) => {
    const { pool } = fakePool("999");
    const service = new ReadDownService(pool, legacyPricing);
    const pageToken = encodeOpaque({ t: TENANT, s: STORE, a: AFTER, x, q: "5" });

    await expect(service.getSnapshot(TENANT, STORE, { pageToken })).rejects.toBeInstanceOf(ReadDownCursorError);
  });
});
