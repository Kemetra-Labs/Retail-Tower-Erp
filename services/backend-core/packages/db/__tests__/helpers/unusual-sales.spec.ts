/**
 * RTV-82 — the fixed rule behind the unusual results: thresholds, weeks compared, currencies.
 */
import { assembleStoreDay, fromUnits, judgeReversals, judgeSales, toUnits } from "../../src/helpers/unusual-sales";

const u = toUnits;
const WEEKS = [u("100"), u("110"), u("90"), u("100")];

const store = (firstDate: string | null) => ({
  store_id: "s1",
  store_name: "Nile",
  timezone: "Africa/Cairo",
  day: "2026-12-23",
  first_date: firstDate,
  may_be_incomplete: false,
});
const sale = (date: string, amount: string, currency = "EGP") => ({
  store_id: "s1",
  business_date: date,
  kind: "sale" as const,
  currency_code: currency,
  amount,
  n: 1,
});

describe("RTV-82 unusual results rule", () => {
  it("is low only under every week AND at most 70% of the median", () => {
    expect(judgeSales(u("70"), WEEKS)).toBe("sales_below");
    expect(judgeSales(u("70.0001"), WEEKS)).toBeNull();
    // Under 70% of the median but not under the quietest week.
    expect(judgeSales(u("50"), [u("100"), u("100"), u("100"), u("40")])).toBeNull();
  });

  it("is high only over every week AND at least 150% of the median", () => {
    expect(judgeSales(u("150"), WEEKS)).toBe("sales_above");
    expect(judgeSales(u("149.9999"), WEEKS)).toBeNull();
    expect(judgeSales(u("200"), [u("100"), u("100"), u("100"), u("200")])).toBeNull();
  });

  it("raises nothing when the usual day has no sales", () => {
    expect(judgeSales(u("500"), [0n, 0n, 0n, u("10")])).toBeNull();
  });

  it("needs at least 3 voids and returns, more than any week and twice the median", () => {
    expect(judgeReversals(3n, [0n, 1n, 0n, 0n])).toBe(true);
    expect(judgeReversals(2n, [0n, 0n, 0n, 0n])).toBe(false);
    expect(judgeReversals(5n, [3n, 3n, 2n, 3n])).toBe(false);
    expect(judgeReversals(4n, [4n, 1n, 1n, 1n])).toBe(false);
  });

  it("keeps money exact", () => {
    expect(fromUnits(u("123456789012345.6789"))).toBe("123456789012345.6789");
    expect(fromUnits(u("-0.5"))).toBe("-0.5000");
  });

  it("counts a quiet week since the first sale as zero, and lists the weeks newest first", () => {
    const day = assembleStoreDay(store("2026-11-25"), [
      sale("2026-12-16", "100.0000"),
      sale("2026-12-02", "100.0000"),
      sale("2026-11-25", "100.0000"),
      sale("2026-12-23", "0.0000"),
    ]);
    expect(day.weeksCompared).toBe(4);
    expect(day.judged).toBe(true);
    // 2026-12-09 had no sale: the quietest week is zero, so nothing is under it.
    expect(day.findings).toEqual([]);
    expect(day.sales).toEqual([{ currencyCode: "EGP", total: "0.0000", usual: "100.0000" }]);
  });

  it("notices a day with no sales at all", () => {
    const day = assembleStoreDay(
      store("2026-11-25"),
      ["2026-12-16", "2026-12-09", "2026-12-02", "2026-11-25"].map((d) => sale(d, "100.0000")),
    );
    expect(day.findings).toMatchObject([{ kind: "sales_below", value: "0.0000", usual: "100.0000", low: "100.0000" }]);
    expect(day.findings[0]!.weeks.map((w) => w.businessDate)).toEqual([
      "2026-12-16",
      "2026-12-09",
      "2026-12-02",
      "2026-11-25",
    ]);
  });

  it("does not judge a store with under four weeks of history, or none", () => {
    for (const first of ["2026-12-02", null]) {
      const day = assembleStoreDay(store(first), [sale("2026-12-16", "100.0000")]);
      expect(day.judged).toBe(false);
      expect(day.findings).toEqual([]);
    }
  });

  it("never adds one currency to another", () => {
    const dates = ["2026-12-16", "2026-12-09", "2026-12-02", "2026-11-25"];
    const day = assembleStoreDay(store("2026-11-25"), [
      ...dates.map((d) => sale(d, "100.0000")),
      ...dates.map((d) => sale(d, "10.0000", "USD")),
      sale("2026-12-23", "100.0000"),
    ]);
    expect(day.findings.map((f) => [f.kind, f.currencyCode])).toEqual([["sales_below", "USD"]]);
  });
});
