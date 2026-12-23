/**
 * RT-1485 (PR #1180 review) — every page of one snapshot prices under the pricing state and the
 * instant pinned on its first page.
 *
 * Before the fix a continuation page priced under the CURRENT state: a publish, a store time-zone
 * change or a passed price boundary between two pages of one walk left the till's baseline mixing
 * two revisions (or two zones, or two sides of a boundary) under one cursor. The page token now
 * pins the state and the instant beside the head, so the next delta read (which compares the
 * pinned component with the current state) is the single place a move is detected.
 */
import type { Pool, PoolClient } from "pg";

import { decodeCursor } from "../../../../src/catalog/read-down/read-down.cursor";
import { ReadDownService } from "../../../../src/catalog/read-down/read-down.service";
import type {
  ReadStateOptions,
  SellPathPricingPort,
  SellPathPricingState,
} from "../../../../src/catalog/store-resolution/sell-path-pricing.port";

const TENANT = "0a000000-0000-7000-8000-000014850001";
const STORE = "0a000000-0000-7000-8000-000014850002";
const P1 = "0a000000-0000-7000-8000-000014850011";
const P2 = "0a000000-0000-7000-8000-000014850012";
const P3 = "0a000000-0000-7000-8000-000014850013";

const row = (id: string) => ({
  product_id: id,
  sku: null,
  aliases: null,
  name: id,
  resolved_price: "1.0000",
  resolved_currency: "EGP",
  resolved_tax_category: "standard",
  resolved_active: true,
  retired_at: null,
  row_sequence: null,
});

/** A client that answers the horizon with xmin 900 and the catalogue page with the rows after `a`. */
function fakePool(): Pool {
  const rows = [row(P1), row(P2), row(P3)];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (/pg_snapshot_xmin\(pg_current_snapshot\(\)\)/i.test(sql)) return { rows: [{ xmin: "900" }], rowCount: 1 };
      if (/tp\.id AS product_id/.test(sql)) {
        const after = (params ?? []).find((p) => typeof p === "string" && rows.some((r) => r.product_id === p));
        const from = after === undefined ? 0 : rows.findIndex((r) => r.product_id === after) + 1;
        const limit = Number((params ?? []).find((p) => typeof p === "number") ?? 2);
        const page = rows.slice(from, from + limit);
        return { rows: page, rowCount: page.length };
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => undefined,
  } as unknown as PoolClient;
  return { connect: async () => client } as unknown as Pool;
}

/** A pricing port whose current state moves between calls, recording what each page priced under. */
function movingPricing(states: SellPathPricingState[]) {
  const reads: Array<ReadStateOptions | undefined> = [];
  const priced: Array<{ state: SellPathPricingState; instantMs: number; productIds: readonly string[] }> = [];
  const port: SellPathPricingPort = {
    readState: async (_c, _t, _s, _i, options) => {
      reads.push(options);
      return states[Math.min(reads.length - 1, states.length - 1)]!;
    },
    resolvePrices: async (_c, input) => {
      priced.push({ state: input.state, instantMs: input.instant.getTime(), productIds: input.productIds });
      return new Map(input.productIds.map((id) => [id, { price: "2.0000", currencyCode: "EGP" }]));
    },
    shadowCompare: async () => null,
  };
  return { port, reads, priced };
}

const FIRST: SellPathPricingState = {
  servedAuthority: "pricing",
  headRevision: 7,
  nextBoundaryMs: 4_102_444_800_000,
  storeTimezone: "Africa/Cairo",
  flipSequence: null,
};

describe("RT-1485 snapshot pages price under the state pinned on page 1", () => {
  it.each([
    ["a publish advancing the head revision", { ...FIRST, headRevision: 8, nextBoundaryMs: null }],
    ["a store time-zone change", { ...FIRST, storeTimezone: "Asia/Dubai", nextBoundaryMs: null }],
    ["an authority flip back to legacy", { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null } as const],
  ])("a continuation after %s still prices at the pinned revision, zone and instant", async (_label, moved) => {
    const { port, reads, priced } = movingPricing([FIRST, moved]);
    const service = new ReadDownService(fakePool(), port);

    const first = await service.getSnapshot(TENANT, STORE, { pricingCapable: true, limit: 1 });
    expect(first.next_page_token).not.toBeNull();
    const second = await service.getSnapshot(TENANT, STORE, { pricingCapable: true, limit: 1, pageToken: first.next_page_token });

    // Both pages priced under the identical state and instant.
    expect(priced).toHaveLength(2);
    expect(priced[1]!.state).toEqual(FIRST);
    expect(priced[1]!.instantMs).toBe(priced[0]!.instantMs);
    expect(second.pricingAuthority).toBe("pricing");
    // One cursor for the whole walk, labelled with the pinned state, so the next delta read
    // compares it with the moved state and re-baselines.
    expect(second.cursor).toBe(first.cursor);
    expect(decodeCursor(second.cursor, TENANT, STORE).authority).toEqual(FIRST);
    // Only the first page pays for the boundary scan; a continuation still reads the authority
    // (a missing authority row fails every page closed).
    expect(reads).toEqual([{ withBoundary: true }, { withBoundary: false }]);
  });

  it("a page token issued before the pinned instant prices under the current state, as before", async () => {
    const moved: SellPathPricingState = { ...FIRST, headRevision: 8 };
    const { port, priced } = movingPricing([FIRST, moved]);
    const service = new ReadDownService(fakePool(), port);
    const first = await service.getSnapshot(TENANT, STORE, { pricingCapable: true, limit: 1 });
    const body = JSON.parse(Buffer.from(first.next_page_token!, "base64url").toString("utf8")) as Record<string, unknown>;
    delete body.pi;
    const oldToken = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");

    await service.getSnapshot(TENANT, STORE, { pricingCapable: true, limit: 1, pageToken: oldToken });

    expect(priced[1]!.state).toEqual(moved);
  });
});
