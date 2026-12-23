/**
 * RTV-19 A2 — what the sell path answers for a product without a price: null only when it simply has
 * none at the instant, `error` when a data defect keeps Pricing from answering (the read-down counts it).
 */
import type { PoolClient } from "pg";

import type { SellPathPricingState } from "../../src/catalog";
import { PricingSellPathAdapter } from "../../src/pricing/pricing-sell-path.adapter";

const TENANT = "0e000000-0000-7000-8000-000019a30001";
const STORE = "0e000000-0000-7000-8000-000019a30002";
const [PRICED, NONE, TOO_PRECISE] = ["11", "12", "13"].map((n) => `0e000000-0000-7000-8000-000019a300${n}`) as [string, string, string];
const BOOK = "0e000000-0000-7000-8000-000019a30003";

const STATE: SellPathPricingState = { servedAuthority: "pricing", headRevision: 1, nextBoundaryMs: null, storeTimezone: "UTC", flipSequence: null };

const eventRow = (productId: string, price: string) => ({
  id: productId, tenant_id: TENANT, price_book_id: BOOK, scope: "book", price_zone_id: null, store_id: null, product_id: productId,
  sell_unit: "each", price_kind: "regular", price, time_basis: "absolute", effective_from: new Date(0), effective_to: null,
  effective_from_local: null, effective_to_local: null, published_in_revision: "1", ended_in_revision: null, change_set_id: BOOK,
});

async function answers(state: SellPathPricingState, withBook = true) {
  const book = { id: BOOK, tenant_id: TENANT, currency_code: "EGP", tax_price_basis: "inclusive", default_zone_id: STORE };
  const client = {
    query: async (sql: string) => {
      if (/FROM price_books/.test(sql)) return { rows: withBook ? [book] : [] };
      if (/FROM price_events/.test(sql)) return { rows: [eventRow(PRICED, "3.0000"), eventRow(TOO_PRECISE, "3.1234")] };
      return { rows: [] };
    },
  } as unknown as PoolClient;
  const productIds = [PRICED, NONE, TOO_PRECISE];
  const prices = await new PricingSellPathAdapter().resolvePrices(client, { tenantId: TENANT, storeId: STORE, productIds, state, instant: new Date() });
  return productIds.map((productId) => prices.get(productId));
}

describe("sell-path answers", () => {
  it("a price, no price at the instant, and a price the currency cannot represent", async () => {
    expect(await answers(STATE)).toEqual([{ price: "3.0000", currencyCode: "EGP" }, null, "error"]);
  });

  it("no Book, no published revision and no store zone are errors for every product", async () => {
    const all = ["error", "error", "error"];
    expect(await answers(STATE, false)).toEqual(all);
    expect(await answers({ ...STATE, headRevision: null })).toEqual(all);
    expect(await answers({ ...STATE, storeTimezone: null })).toEqual(all);
  });
});
