/**
 * RTV-19 (spec 044 §5.1, PR-11 shadow) — the read-down's shadow call, unit level.
 *
 * What this proves:
 *   - a retired product is never compared (the import and the sweep cover live products only);
 *   - under `legacy` the served rows go to the Pricing port as legacy priced them (price and
 *     currency before the sellable filter), inside a savepoint that is released afterwards, and
 *     every non-`equal` class is recorded on the mismatch metric;
 *   - under `pricing` there is no shadow: Pricing is what is served, nothing to compare;
 *   - a tenant with nothing to compare (the port answers null) records nothing;
 *   - a shadow failure never fails the read: the savepoint is rolled back (so the read's
 *     transaction stays usable), the failure is counted, and nothing is thrown.
 */
import * as shadowMetrics from "../../../src/catalog/read-down/pricing-shadow.metrics";
import { shadowSellPathPrices } from "../../../src/catalog/store-resolution/sell-path-pricing.shadow";
import type { SellPathPricingPort, ShadowTally } from "../../../src/catalog/store-resolution/sell-path-pricing.port";

const TENANT = "0a000000-0000-7000-8000-00000000a001";
const STORE = "0a000000-0000-7000-8000-00000000c001";
const NOW = new Date("2026-12-19T10:00:00.000Z");

const tally = (over: Partial<Record<keyof ShadowTally, number>>): ShadowTally => ({
  equal: 0,
  reason_only: 0,
  import_lag: 0,
  blocked_exception: 0,
  unexplained: 0,
  ...over,
});

function fakeClient() {
  const statements: string[] = [];
  return {
    statements,
    client: { query: jest.fn(async (sql: string) => { statements.push(sql); return { rows: [], rowCount: 0 }; }) },
  };
}

function fakePort(shadowCompare: SellPathPricingPort["shadowCompare"]): SellPathPricingPort {
  return {
    readState: jest.fn(),
    resolvePrices: jest.fn(),
    shadowCompare: jest.fn(shadowCompare),
  } as unknown as SellPathPricingPort;
}

const rows = [
  { product_id: "p1", resolved_price: "9.99", resolved_currency: "EGP", retired_at: null },
  { product_id: "p2", resolved_price: null, resolved_currency: null, retired_at: null },
  { product_id: "p3", resolved_price: "1.00", resolved_currency: "EGP", retired_at: new Date("2026-01-01T00:00:00Z") },
];

let mismatch: jest.SpyInstance;
let failure: jest.SpyInstance;

beforeEach(() => {
  mismatch = jest.spyOn(shadowMetrics, "recordPricingShadowMismatch").mockImplementation(() => undefined);
  failure = jest.spyOn(shadowMetrics, "recordPricingShadowFailure").mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe("shadowSellPathPrices", () => {
  it("under legacy compares the served rows in a savepoint and records each non-equal class", async () => {
    const { client, statements } = fakeClient();
    const port = fakePort(async () => tally({ equal: 1, unexplained: 2, import_lag: 1 }));

    await shadowSellPathPrices(port, client as never, TENANT, STORE, { servedAuthority: "legacy" }, NOW, rows);

    expect(port.shadowCompare).toHaveBeenCalledWith(client, {
      tenantId: TENANT,
      storeId: STORE,
      instant: NOW,
      rows: [
        { productId: "p1", price: "9.99", currencyCode: "EGP" },
        { productId: "p2", price: null, currencyCode: null },
      ],
    });
    expect(statements).toEqual(["SAVEPOINT pricing_shadow", "RELEASE SAVEPOINT pricing_shadow"]);
    expect(mismatch.mock.calls).toEqual([
      ["import_lag", 1],
      ["unexplained", 2],
    ]);
    expect(failure).not.toHaveBeenCalled();
  });

  it("under pricing does nothing", async () => {
    const { client, statements } = fakeClient();
    const port = fakePort(async () => tally({}));

    await shadowSellPathPrices(port, client as never, TENANT, STORE, { servedAuthority: "pricing" }, NOW, rows);

    expect(port.shadowCompare).not.toHaveBeenCalled();
    expect(statements).toEqual([]);
  });

  it("with no rows does nothing", async () => {
    const { client, statements } = fakeClient();
    const port = fakePort(async () => tally({}));

    await shadowSellPathPrices(port, client as never, TENANT, STORE, { servedAuthority: "legacy" }, NOW, []);

    expect(port.shadowCompare).not.toHaveBeenCalled();
    expect(statements).toEqual([]);
  });

  it("records nothing when the port has nothing to compare (not imported)", async () => {
    const { client, statements } = fakeClient();
    const port = fakePort(async () => null);

    await shadowSellPathPrices(port, client as never, TENANT, STORE, { servedAuthority: "legacy" }, NOW, rows);

    expect(statements).toEqual(["SAVEPOINT pricing_shadow", "RELEASE SAVEPOINT pricing_shadow"]);
    expect(mismatch).not.toHaveBeenCalled();
    expect(failure).not.toHaveBeenCalled();
  });

  it("a failing savepoint statement is counted and not thrown", async () => {
    const client = { query: jest.fn(async () => { throw new Error("connection lost"); }) };
    const port = fakePort(async () => tally({}));

    await expect(
      shadowSellPathPrices(port, client as never, TENANT, STORE, { servedAuthority: "legacy" }, NOW, rows),
    ).resolves.toBeUndefined();

    expect(port.shadowCompare).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledTimes(1);
  });

  it("a shadow failure rolls back to the savepoint, is counted, and is not thrown", async () => {
    const { client, statements } = fakeClient();
    const port = fakePort(async () => {
      throw new Error("division by zero");
    });

    await expect(
      shadowSellPathPrices(port, client as never, TENANT, STORE, { servedAuthority: "legacy" }, NOW, rows),
    ).resolves.toBeUndefined();

    expect(statements).toEqual(["SAVEPOINT pricing_shadow", "ROLLBACK TO SAVEPOINT pricing_shadow", "RELEASE SAVEPOINT pricing_shadow"]);
    expect(failure).toHaveBeenCalledTimes(1);
    expect(mismatch).not.toHaveBeenCalled();
  });
});
