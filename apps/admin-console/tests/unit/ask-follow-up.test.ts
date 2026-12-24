import { type AskControls, followUpControls } from "@/ai-manager-sales/managerSalesLogic";
import { type NamedPeriod, namedPeriodOf, periodRange, storeNamed } from "@/lib/ask-follow-up";
import { followUpShift } from "@/shift-closes/ask/shiftAskLogic";
import { describe, expect, test } from "vitest";

/** RTV-114: a short follow-up moves the panel's own controls, and nothing it did not name. */
const STORES = [
  { id: "maadi", name: "فرع المعادي", timezone: "Africa/Cairo" },
  { id: "nasr", name: "Nasr City", timezone: "Africa/Cairo" },
  { id: "october", name: "٦ أكتوبر", timezone: "Africa/Cairo" },
  { id: "twin-1", name: "Downtown", timezone: "Africa/Cairo" },
  { id: "twin-2", name: "Downtown Branch", timezone: "Africa/Cairo" },
  { id: "nameless" },
];

describe("the period a refusal names", () => {
  test("a known period is read; anything else is no follow-up", () => {
    expect(namedPeriodOf({ period: "yesterday" })).toBe("yesterday");
    for (const body of [undefined, null, "yesterday", {}, { period: "2026-12-24" }, { period: 1 }])
      expect(namedPeriodOf(body)).toBeUndefined();
  });

  // 2026-12-24 is a Thursday; the week starts on Saturday.
  test.each<[NamedPeriod, string, string, string]>([
    ["today", "2026-12-24", "2026-12-24", "2026-12-24"],
    ["yesterday", "2027-01-01", "2026-12-31", "2026-12-31"],
    ["day_before_yesterday", "2027-03-01", "2027-02-27", "2027-02-27"],
    ["this_week", "2026-12-24", "2026-12-19", "2026-12-24"],
    ["this_week", "2026-12-19", "2026-12-19", "2026-12-19"],
    ["this_week", "2026-12-25", "2026-12-19", "2026-12-25"],
    ["last_week", "2026-12-24", "2026-12-12", "2026-12-18"],
    ["this_month", "2026-12-24", "2026-12-01", "2026-12-24"],
    ["last_month", "2027-01-05", "2026-12-01", "2026-12-31"],
    ["last_month", "2027-03-31", "2027-02-01", "2027-02-28"],
  ])("%s on %s is %s to %s", (period, today, from, to) => {
    expect(periodRange(period, today)).toEqual({ from, to });
  });
});

describe("the store a follow-up names", () => {
  test.each([
    ["طب والمعادي؟", "maadi"],
    ["و فرع المعادى", "maadi"],
    ["وللمعادي؟", "maadi"],
    ["طيب وفي المعادي", "maadi"],
    ["المَعادي", "maadi"],
    ["and Nasr City?", "nasr"],
    ["what about the nasr city branch", "nasr"],
    ["و٦ اكتوبر؟", "october"],
    ["and all stores?", "all"],
    ["طب وكل الفروع؟", "all"],
  ])("%s", (text, store) => {
    expect(storeNamed(text, STORES)).toBe(store);
  });

  test.each([
    ["another word beside the name", "sales in Nasr City"],
    ["a part of a name", "and Nasr?"],
    ["two stores of that name", "and Downtown?"],
    ["no store at all", "and?"],
    ["only the word branch", "وفرع؟"],
    ["an unknown store", "والزمالك؟"],
    ["nothing", ""],
  ])("%s selects nothing", (_, text) => {
    expect(storeNamed(text, STORES)).toBeUndefined();
  });
});

describe("a store whose name starts with a joining word", () => {
  const mall = { id: "mall", name: "Mall" };
  const theMall = { id: "the-mall", name: "The Mall" };
  test.each([
    ["and The Mall?", [theMall], "the-mall"],
    ["and The Mall?", [mall, theMall], "the-mall"],
    ["what about the mall branch", [mall, theMall], "the-mall"],
    ["and Mall?", [mall, theMall], "mall"],
    ["and the Mall?", [mall], "mall"],
  ])("%s", (text, stores, id) => {
    expect(storeNamed(text, stores)).toBe(id);
  });
});

describe("sales controls", () => {
  const controls: AskControls = {
    allStores: true,
    pickedStoreIds: [],
    from: "2026-12-17",
    to: "2026-12-24",
    currency: "EGP",
    locale: "ar",
  };
  // 23:30 on the 23rd in UTC is already the 24th in Cairo.
  const now = new Date("2026-12-23T23:30:00Z");
  const words = (said: string, period?: NamedPeriod) => ({ said, period });

  test("a period moves the dates only, by the stores' own today", () => {
    expect(followUpControls(words("وامبارح؟", "yesterday"), controls, STORES, now)).toEqual({
      from: "2026-12-23",
      to: "2026-12-23",
    });
  });

  test("today is that of the picked stores", () => {
    const far = [...STORES, { id: "la", name: "LA", timezone: "America/Los_Angeles" }];
    const picked = { ...controls, allStores: false, pickedStoreIds: ["la"] };
    expect(followUpControls(words("today", "today"), picked, far, now)).toEqual({
      from: "2026-12-23",
      to: "2026-12-23",
    });
  });

  test("a store moves the stores only; other words move nothing", () => {
    expect(followUpControls(words("والمعادي؟"), controls, STORES)).toEqual({
      allStores: false,
      pickedStoreIds: ["maadi"],
    });
    expect(followUpControls(words("and all stores"), controls, STORES)).toEqual({
      allStores: true,
      pickedStoreIds: [],
    });
    expect(followUpControls(words("what is the profit"), controls, STORES)).toBeNull();
  });
});

describe("shift controls", () => {
  const controls = {
    pickedStoreIds: ["maadi"],
    day: "today",
    date: "",
    locale: "ar",
  } as const;
  const now = new Date("2026-12-24T10:00:00Z");
  const step = (
    said: string,
    last: "T-S2" | "T-S5" | "T-S6" | "T-S8",
    period?: NamedPeriod,
    tenantWide = true,
  ) => followUpShift({ said, period, last }, controls, STORES, tenantWide, now);

  test("one day at a time: a day moves the day, a longer period says so", () => {
    expect(step("", "T-S2", "yesterday")).toEqual({ patch: { day: "yesterday" }, ask: "T-S2" });
    expect(step("", "T-S2", "day_before_yesterday")).toEqual({
      patch: { day: "date", date: "2026-12-22" },
      ask: "T-S2",
    });
    for (const period of ["this_week", "last_week", "this_month", "last_month"] as const)
      expect(step("", "T-S2", period)).toEqual({ hint: "aiManagerShift.followUp.oneDay" });
  });

  test("open shifts have no day", () => {
    for (const last of ["T-S5", "T-S6"] as const)
      expect(step("", last, "yesterday")).toEqual({ hint: "aiManagerShift.followUp.openNow" });
  });

  test("a store asks the question that fits one store or all of them", () => {
    const one = { pickedStoreIds: ["nasr"] };
    const every = { pickedStoreIds: STORES.map((s) => s.id) };
    expect(step("and Nasr City", "T-S2")).toEqual({ patch: one, ask: "T-S2" });
    expect(step("and Nasr City", "T-S5")).toEqual({ patch: one, ask: "T-S6" });
    expect(step("and all stores", "T-S6")).toEqual({ patch: { pickedStoreIds: [] }, ask: "T-S5" });
    expect(step("and all stores", "T-S8")).toEqual({ patch: { pickedStoreIds: [] }, ask: "T-S8" });
    expect(step("and all stores", "T-S2")).toEqual({ patch: every, ask: "T-S2" });
    expect(step("and all stores", "T-S8", undefined, false)).toEqual({ patch: every, ask: "T-S8" });
    expect(step("and the profit", "T-S2")).toBeNull();
  });
});
