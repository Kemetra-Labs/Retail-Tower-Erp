/**
 * RTV-145 — the pure rules of the sales change: the split and its verdict, the products that add up
 * to the change, and the two-full-periods rule. No database.
 */
import {
  assembleSalesChange,
  splitChange,
  type AssembleSalesChangeInput,
} from "../../src/console-sales/console-sales-change.projections";
import { periodsOf } from "../../src/console-sales/console-sales-change.query";
import type { StoreSalesFactRow, StoreSalesLineRow } from "../../src/sales";

const money = (units: number): bigint => BigInt(Math.round(units * 10_000));
const split = (n1: number, s1: number, n0: number, s0: number) =>
  splitChange({ count: n1, total: money(s1) }, { count: n0, total: money(s0) });

describe("splitChange", () => {
  it("gives the receipts part at the earlier average and the rest to the basket", () => {
    // 100 receipts of 100 -> 90 of 80: receipts (90-100)*100, basket 7200-10000+1000.
    expect(split(90, 7200, 100, 10_000)).toEqual({
      verdict: "explained",
      receiptsPart: money(-1000),
      basketPart: money(-1800),
    });
  });

  it("rounds the receipts part to two places half-even, and the parts still add up", () => {
    // (31-30) * 100.01 / 30 = 3.3336.. -> 3.33
    const r = split(31, 90, 30, 100.01);
    expect(r.receiptsPart).toBe(money(3.33));
    expect(r.receiptsPart! + r.basketPart!).toBe(money(90) - money(100.01));
    // (31-30) * 30.15 / 30 = 1.005 -> 1.00 (half to even)
    expect(split(31, 30.15, 30, 30.15).receiptsPart).toBe(money(1));
  });

  it("keeps the finer places a total itself uses", () => {
    expect(split(31, 100.0005, 30, 100.0005).receiptsPart).toBe(money(3.3334));
  });

  it("says the parts point opposite ways as they are", () => {
    // Fewer receipts, bigger basket.
    expect(split(80, 9600, 100, 10_000)).toMatchObject({ receiptsPart: money(-2000), basketPart: money(1600) });
  });

  it("is no notable change only when the total and both parts are under 5%", () => {
    expect(split(101, 10_100, 100, 10_000).verdict).toBe("no_notable_change");
    // The total barely moves, but each part is large.
    expect(split(80, 9990, 100, 10_000).verdict).toBe("explained");
    // Exactly 5% is notable.
    expect(split(100, 9500, 100, 10_000).verdict).toBe("explained");
    expect(split(40, 0, 40, 0).verdict).toBe("no_notable_change");
  });

  it("does not split with no sales in a period or under 30 receipts in either", () => {
    expect(split(0, 0, 100, 10_000)).toEqual({ verdict: "no_sales_in_a_period", receiptsPart: null, basketPart: null });
    expect(split(100, 10_000, 0, 0).verdict).toBe("no_sales_in_a_period");
    expect(split(29, 2900, 100, 10_000).verdict).toBe("too_few_receipts");
    expect(split(100, 10_000, 29, 2900).verdict).toBe("too_few_receipts");
    expect(split(30, 3000, 30, 3000).verdict).toBe("no_notable_change");
  });
});

describe("periodsOf", () => {
  it("is the full days before today and the same weekdays before them", () => {
    expect(periodsOf("2027-03-03", 7)).toEqual({
      period: { from: "2027-02-24", to: "2027-03-02" },
      previous: { from: "2027-02-17", to: "2027-02-23" },
    });
    expect(periodsOf("2027-03-03", 28).previous).toEqual({ from: "2027-01-06", to: "2027-02-02" });
  });
});

const PRODUCT = (n: number): string => `0c000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const fact = (business_date: string, n: number, amount: string): StoreSalesFactRow => ({
  kind: "sale",
  business_date,
  currency_code: "EGP",
  n,
  amount,
});
const line = (
  is_current: boolean,
  product: number | null,
  quantity: string,
  amount: string,
  unit = "unit",
): StoreSalesLineRow => ({
  is_current,
  currency_code: "EGP",
  product_ref: product === null ? null : PRODUCT(product),
  unit,
  line_name: product === null ? "Loose item" : `Line ${product}`,
  quantity,
  amount,
});

const input = (over: Partial<AssembleSalesChangeInput>): AssembleSalesChangeInput => ({
  storeRef: PRODUCT(999),
  storeName: "Maadi",
  storeTimezone: "Africa/Cairo",
  periodDays: 7,
  asOf: "2027-03-03T08:00:00.000Z",
  ...periodsOf("2027-03-03", 7),
  firstSaleDate: "2027-01-01",
  tillNotHeardFrom: false,
  facts: [fact("2027-02-17", 40, "4000.0000"), fact("2027-02-24", 32, "2560.0000")],
  lines: [],
  products: [],
  ...over,
});

describe("assembleSalesChange", () => {
  it("is not comparable until the store has sold for two full periods", () => {
    expect(assembleSalesChange(input({ firstSaleDate: "2027-02-17" })).comparable).toBe(true);
    const late = assembleSalesChange(input({ firstSaleDate: "2027-02-18" }));
    expect(late).toMatchObject({ comparable: false, currencies: [] });
    expect(assembleSalesChange(input({ firstSaleDate: null })).comparable).toBe(false);
  });

  it("puts each day beside the same weekday of the period before, zero-filled", () => {
    const [egp] = assembleSalesChange(input({})).currencies;
    expect(egp!.days).toHaveLength(7);
    expect(egp!.days[0]).toEqual({
      date: "2027-02-24",
      previousDate: "2027-02-17",
      current: { count: 32, total: "2560.0000" },
      previous: { count: 40, total: "4000.0000" },
      change: "-1440.0000",
    });
    expect(egp!.days[6]!.current).toEqual({ count: 0, total: "0.0000" });
    expect(egp).toMatchObject({
      change: "-1440.0000",
      changeRatio: "-0.3600",
      split: { receiptsPart: "-800.0000", basketPart: "-640.0000" },
      current: { averageSale: "80.0000" },
      previous: { averageSale: "100.0000" },
    });
  });

  it("lists the movers, gathers the rest and states what the lines do not carry", () => {
    const fell = Array.from({ length: 12 }, (_, i) => line(false, i + 1, "1", `${100 + i}.0000`));
    const lines = [
      ...fell,
      line(true, 20, "4", "200.0000"),
      line(false, 20, "1", "40.0000"),
      line(false, 21, "2", "30.0000", "box"),
      line(true, 21, "1", "10.0000", "unit"),
      line(true, null, "1", "15.0000"),
    ];
    const [egp] = assembleSalesChange(
      input({
        lines,
        products: [{ product_ref: PRODUCT(12), name: "Milk", category_ref: PRODUCT(500), category_name: "Dairy" }],
      }),
    ).currencies;
    const p = egp!.products;
    expect(p.fell).toHaveLength(10);
    expect(p.fell[0]).toMatchObject({ name: "Milk", change: "-111.0000" });
    expect(p.fell[1]).toMatchObject({ name: "Line 11", change: "-110.0000" });
    expect(p.rose).toEqual([
      {
        productRef: PRODUCT(20),
        name: "Line 20",
        currentAmount: "200.0000",
        previousAmount: "40.0000",
        change: "160.0000",
        quantities: {
          unit: "unit",
          currentQuantity: "4.000000",
          previousQuantity: "1.000000",
          currentAveragePrice: "50.0000",
          previousAveragePrice: "40.0000",
        },
      },
    ]);
    // Products 1, 2 and 21 are not listed: 100 + 101 + 30 before, 10 now.
    expect(p.otherProducts).toEqual({ currentAmount: "10.0000", previousAmount: "231.0000", change: "-221.0000" });
    expect(p.withoutProduct.change).toBe("15.0000");
    const units = [...p.fell, ...p.rose].reduce((a, r) => a + Number(r.change), 0);
    expect(units + Number(p.otherProducts.change) + Number(p.withoutProduct.change) + Number(p.notInLines)).toBe(-1440);
    expect(egp!.categories.fell).toEqual([
      expect.objectContaining({ categoryRef: null, name: null }),
      expect.objectContaining({ name: "Dairy", change: "-111.0000" }),
    ]);
    expect(egp!.categories.rose).toEqual([]);
  });

  it("gives no quantities to a product sold in two units, and no average price for none sold", () => {
    const [egp] = assembleSalesChange(
      input({ lines: [line(false, 1, "2", "30.0000", "box"), line(true, 1, "1", "10.0000"), line(false, 2, "3", "90.0000")] }),
    ).currencies;
    const byName = new Map(egp!.products.fell.map((r) => [r.name, r.quantities]));
    expect(byName.get("Line 1")).toBeNull();
    expect(byName.get("Line 2")).toMatchObject({ currentQuantity: "0.000000", currentAveragePrice: null });
  });
});
