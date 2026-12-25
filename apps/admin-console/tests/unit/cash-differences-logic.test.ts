import { ar } from "@/i18n/messages/ar";
import { en } from "@/i18n/messages/en";
import type { StoreCashDifferences } from "@/lib/cash-differences-queries";
import {
  canReadCashDifferences,
  hasGaps,
  noDifference,
  shiftListLink,
} from "@/lib/cashDifferencesLogic";
import {
  buildListQuery,
  filtersFromSearch,
  validateFilters,
} from "@/shift-closes/shiftCloseFilters";
import { describe, expect, test } from "vitest";

/** RTV-144 the pure rules of Insights › Cash differences: nothing is netted or derived here. */
const S1 = "0195a3c4-0000-7000-8000-0000000c5001";
const PERIOD = { from: "2026-10-16", to: "2026-10-22" };

const store = (over: Partial<StoreCashDifferences> = {}): StoreCashDifferences => ({
  storeRef: S1,
  storeName: "Cairo",
  currencies: [],
  repeatedShortage: null,
  uncountedForcedCloses: 0,
  openShifts: 0,
  silentTills: 0,
  ...over,
});
const currency = (closesWithDifference: number) => ({
  currencyCode: "EGP",
  shortTotal: "0.0000",
  overTotal: "0.0000",
  shortCloses: 0,
  overCloses: 0,
  countedCloses: 3,
  countedForcedCloses: 0,
  closesWithDifference,
  closesAtOrOverLimit: 0,
});

/** The shift list's own reading of a link, in the store's zone. */
function listQuery(link: string) {
  const filters = filtersFromSearch(new URLSearchParams(link.split("?")[1]));
  expect(validateFilters(filters)).toEqual({});
  return buildListQuery({ filters, timeZone: "Africa/Cairo" });
}

test("the contract's roles only", () => {
  for (const r of ["owner", "tenant_admin", "store_manager"]) {
    expect(canReadCashDifferences(r)).toBe(true);
  }
  for (const r of ["store_staff", "cashier", "", null, undefined]) {
    expect(canReadCashDifferences(r)).toBe(false);
  }
});

test("gaps are any of the three counts", () => {
  expect(hasGaps(store())).toBe(false);
  for (const key of ["uncountedForcedCloses", "openShifts", "silentTills"] as const) {
    expect(hasGaps(store({ [key]: 1 }))).toBe(true);
  }
});

test("'no difference' needs counted closes; none counted is not 'no difference'", () => {
  expect(noDifference(store())).toBe(false);
  expect(noDifference(store({ currencies: [currency(0)] }))).toBe(true);
  expect(noDifference(store({ currencies: [currency(0), currency(1)] }))).toBe(false);
});

describe("the shift list link", () => {
  test("store and local days; the list asks for non-zero differences only", () => {
    expect(listQuery(shiftListLink(S1, PERIOD))).toEqual({
      store_id: S1,
      closed_from: "2026-10-15T21:00:00.000Z",
      closed_to: "2026-10-22T21:00:00.000Z",
      min_abs_variance: "0.0001",
      page_size: 25,
    });
  });

  test("the limit, in its own currency", () => {
    const link = shiftListLink(S1, PERIOD, { amount: "50.0000", currency: "EGP" });
    expect(listQuery(link)).toMatchObject({ min_abs_variance: "50.0000", currency_code: "EGP" });
  });
});

test("no message of the view names theft or a suspect", () => {
  const words = [...Object.entries(en), ...Object.entries(ar)]
    .filter(([key]) => key.startsWith("cashDifferences."))
    .map(([, value]) => value)
    .join(" ");
  expect(words).not.toMatch(/theft|stolen|suspect|سرقة|حرامي/i);
});
