/** Jira RTV-28: what a write-off line is worth under the Pricing authority. No price, for any reason, is unknown, never free. */
import type { PoolClient } from "pg";

import { readStoreProductPrices, type SellPathPricingPort } from "../../src/catalog";

describe("readStoreProductPrices under the pricing authority", () => {
  it("answers every product, and reads a price a data defect hides as unknown", async () => {
    const [good, unpriced, broken, missing] = ["a1", "b1", "c1", "d1"];
    const price = { price: "10.0000", currencyCode: "EGP" };
    const pricing = {
      readState: async () => ({ servedAuthority: "pricing" }),
      resolvePrices: async () => new Map<string, unknown>([[good!, price], [unpriced!, null], [broken!, "error"]]),
    } as unknown as SellPathPricingPort;
    const prices = await readStoreProductPrices({} as PoolClient, pricing, {
      tenantId: "t",
      storeId: "s",
      productIds: [good!, unpriced!, broken!, missing!],
    });
    expect([...prices]).toEqual([[good, price], [unpriced, null], [broken, null], [missing, null]]);
  });
});
