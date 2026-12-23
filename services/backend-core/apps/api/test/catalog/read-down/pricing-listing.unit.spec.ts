/**
 * RTV-19 A2 — how the read-down lists what Pricing answers, on a scripted pricing port and client:
 *   - a priced row is listed at its exact price, one the read-down's own minor-unit list does not know included;
 *   - an unpriced and an error answer are both listed without a price, and only the error is an unpriced issue;
 *   - the availability snapshot keeps the priced set of the read-down (one predicate);
 *   - a device about to be refused does not pay for the price-boundary scan;
 *   - the shadow stops with the cutover, for a walk begun under `legacy` too.
 */
import type { Pool, PoolClient } from "pg";

import { PosUpgradeRequiredException } from "../../../src/common/pos-pricing-capable";
import { ReadDownService } from "../../../src/catalog/read-down/read-down.service";
import type { SellPathPrice, SellPathPricingPort, SellPathPricingState } from "../../../src/catalog/store-resolution/sell-path-pricing.port";
import { readStoreSellablePage } from "../../../src/catalog/store-resolution/store-sellable-page";
import * as metrics from "../../../src/observability/metrics/api.metrics";

const TENANT = "0a000000-0000-7000-8000-000019a20001";
const STORE = "0a000000-0000-7000-8000-000019a20002";
const [OMR, NONE, BROKEN, OFF] = ["11", "12", "13", "14"].map((n) => `0a000000-0000-7000-8000-000019a200${n}`) as [string, string, string, string];

const PRICING: SellPathPricingState = { servedAuthority: "pricing", headRevision: 1, nextBoundaryMs: null, storeTimezone: "Asia/Muscat", flipSequence: "5" };
const LEGACY: SellPathPricingState = { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null };

const row = (id: string, active = true) => ({
  product_id: id,
  sku: null,
  aliases: null,
  name: id,
  resolved_price: "1.2340",
  resolved_currency: "OMR",
  resolved_tax_category: "standard",
  resolved_active: active,
  retired_at: null,
  row_sequence: null,
  low_stock_level: null,
});
const ROWS = [row(OMR), row(NONE), row(BROKEN), row(OFF, false)];

const client = {
  query: async (sql: string, params: unknown[] = []) => {
    if (/pg_snapshot_xmin/.test(sql)) return { rows: [{ xmin: "900" }] };
    if (!/tp\.id AS product_id/.test(sql)) return { rows: [] };
    const after = params.find((p) => ROWS.some((r) => r.product_id === p));
    return { rows: ROWS.filter((r) => after === undefined || r.product_id > (after as string)) };
  },
  release: () => undefined,
} as unknown as PoolClient;
const pool = { connect: async () => client } as unknown as Pool;

const ANSWERS: Record<string, SellPathPrice | "error" | null> = {
  [OMR]: { price: "1.2340", currencyCode: "OMR" },
  [NONE]: null,
  [BROKEN]: "error",
  [OFF]: { price: "2.0000", currencyCode: "OMR" },
};

function port(...states: SellPathPricingState[]) {
  const readState = jest.fn<ReturnType<SellPathPricingPort["readState"]>, Parameters<SellPathPricingPort["readState"]>>();
  for (const state of states) readState.mockResolvedValueOnce(state);
  const shadowCompare = jest.fn(async () => null);
  const resolvePrices: SellPathPricingPort["resolvePrices"] = async (_c, input) => new Map(input.productIds.map((id) => [id, ANSWERS[id] ?? null]));
  return { readState, resolvePrices, shadowCompare };
}

let issue: jest.SpyInstance;
beforeEach(() => {
  issue = jest.spyOn(metrics, "recordCatalogUnpricedIssue").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe("RTV-19 A2 read-down listing", () => {
  it("lists a price at its exact amount, and an unpriced or failed one without a price", async () => {
    const page = await new ReadDownService(pool, port(PRICING)).getSnapshot(TENANT, STORE, { pricingCapable: true });
    expect(page.items.map((i) => [i.product_id, i.price])).toEqual([[OMR, { amount: "1.234", currency_code: "OMR" }]]);
    expect(page.unpriced_items).toEqual(
      [NONE, BROKEN].map((id) => ({ product_id: id, sku: id, name: id, aliases: [], tax_category: "standard", active: true, row_cursor: page.cursor })),
    );
    // The failed one only: a price-less product is ordinary under `pricing`, a resolver error is not.
    expect(issue).toHaveBeenCalledTimes(1);
  });

  it("legacy still leaves out and counts every price it cannot represent", async () => {
    const page = await new ReadDownService(pool, port(LEGACY)).getSnapshot(TENANT, STORE);
    expect(page.items).toEqual([]);
    expect(page).not.toHaveProperty("unpriced_items");
    expect(issue).toHaveBeenCalledTimes(4);
  });

  it("the availability snapshot sells exactly the priced rows", async () => {
    const page = await readStoreSellablePage(client, { tenantId: TENANT, storeId: STORE, afterProductId: null, limit: 10 }, port(PRICING));
    expect(page.items.map((i) => i.productId)).toEqual([OMR]);
  });

  it("refuses a device without the capability before the boundary scan", async () => {
    const pricing = port(PRICING, PRICING);
    const service = new ReadDownService(pool, pricing);
    await expect(service.getSnapshot(TENANT, STORE)).rejects.toThrow(PosUpgradeRequiredException);
    const since = Buffer.from(JSON.stringify({ t: TENANT, s: STORE, q: "1" })).toString("base64url");
    await expect(service.getDeltas(TENANT, STORE, since)).rejects.toThrow(PosUpgradeRequiredException);
    expect(pricing.readState.mock.calls.map((call) => call[4])).toEqual([{ withBoundary: false }, { withBoundary: false }]);
  });

  it("a legacy walk is compared until the cutover, and not after it", async () => {
    const pricing = port(LEGACY, PRICING);
    const service = new ReadDownService(pool, pricing);
    const first = await service.getSnapshot(TENANT, STORE, { limit: 1, pricingCapable: true });
    expect(pricing.shadowCompare).toHaveBeenCalledTimes(1);
    const second = await service.getSnapshot(TENANT, STORE, { limit: 1, pricingCapable: true, pageToken: first.next_page_token });
    expect(second.pricingAuthority).toBe("legacy");
    expect(pricing.shadowCompare).toHaveBeenCalledTimes(1);
  });
});
