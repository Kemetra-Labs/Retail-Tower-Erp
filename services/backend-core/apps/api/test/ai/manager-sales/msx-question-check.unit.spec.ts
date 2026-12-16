/**
 * RT-1820 (T-1, fixes F-1) — the post-read check that a question's period and store words are what
 * the controls hold, verified against the read's store-local current business date.
 */
import { questionDiffersFromControls, type QuestionCheckInput } from "../../../src/ai/manager-sales/msx.question-check";

const TODAY = "2026-11-18";

function input(question: string | undefined, over: Partial<QuestionCheckInput> = {}): QuestionCheckInput {
  return {
    question,
    range: { from: TODAY, to: TODAY },
    baseline: undefined,
    currentDates: [TODAY],
    selectedCount: 0,
    coveredRefs: ["a1", "a2", "a3"],
    scope: { storeCount: 3, stores: [{ ref: "a1", name: "Maadi" }, { ref: "a2", name: "Nasr City" }, { ref: "a3", name: "Riyadh Olaya" }] },
    ...over,
  };
}

const range = (from: string, to: string): Pick<QuestionCheckInput, "range"> => ({ range: { from, to } });

describe("RT-1820 questionDiffersFromControls", () => {
  it("no question, an empty question or no period/store word is never flagged", () => {
    expect(questionDiffersFromControls(input(undefined))).toBe(false);
    expect(questionDiffersFromControls(input("؟؟"))).toBe(false);
    expect(questionDiffersFromControls(input("Total sales"))).toBe(false);
  });

  describe("position words against the current business date", () => {
    it.each([
      // [question, from, to, flagged]
      ["How much today?", TODAY, TODAY, false],
      ["بعنا كام النهارده؟", TODAY, TODAY, false],
      ["كم المبيعات اليوم", TODAY, TODAY, false],
      ["How much today?", "2026-11-17", "2026-11-17", true], // the F-1 case: a 1-day range that is not today
      ["How much yesterday?", "2026-11-17", "2026-11-17", false],
      ["كم بعنا أمس؟", "2026-11-17", "2026-11-17", false],
      ["بعنا كام امبارح", "2026-11-17", "2026-11-17", false],
      ["How much yesterday?", TODAY, TODAY, true], // F-1: same length, wrong day
      ["كم بعنا البارحة", TODAY, TODAY, true],
      ["sales this week", "2026-11-12", TODAY, false],
      ["sales this week", "2026-11-15", TODAY, false], // week to date from any week start
      ["sales this week", "2026-11-08", "2026-11-14", true], // a completed older week
      ["كم صار مجموع المبيعات هالأسبوع؟", "2026-11-08", "2026-11-14", true],
      ["المبيعات هذا الأسبوع", "2026-11-12", TODAY, false],
      ["sales last week", "2026-11-08", "2026-11-14", false],
      ["مبيعات الأسبوع اللي فات", "2026-11-11", "2026-11-17", false],
      ["sales last week", "2026-11-01", "2026-11-07", true], // two weeks ago
      ["sales last week", "2026-11-12", TODAY, true], // includes today
      ["sales this month", "2026-11-01", TODAY, false],
      ["مبيعات الشهر ده", "2026-11-01", TODAY, false],
      ["sales this month", "2026-10-19", TODAY, true], // a rolling 31 days is not this month
      ["sales last month", "2026-10-01", "2026-10-31", false],
      ["مبيعات الشهر الماضي", "2026-10-01", "2026-10-31", false],
      ["sales last month", "2026-10-18", "2026-11-17", false], // a rolling month ending yesterday
      ["sales last month", "2026-09-01", "2026-09-30", true],
      // RT-1847: Arabizi position words.
      ["be3na kam enaharda", TODAY, TODAY, false],
      ["be3na kam enaharda", "2026-11-17", "2026-11-17", true],
      ["be3na kam embare7", "2026-11-17", "2026-11-17", false],
      ["be3na kam embare7", TODAY, TODAY, true],
      ["be3na kam awel embare7", "2026-11-16", "2026-11-16", false],
      ["el mabe3at el esbo3 da", "2026-11-08", "2026-11-14", true],
      ["el mabe3at el esbo3 elly fat", "2026-11-11", "2026-11-17", false],
      ["el mabe3at el shahr elly fat", "2026-09-01", "2026-09-30", true],
      // Review round 1: more dialect forms and the day before yesterday (anchor minus 2).
      ["مبيعات لليوم", TODAY, TODAY, false],
      ["مبيعات لليوم", "2026-11-17", "2026-11-17", true],
      ["بعنا كام مبارح", TODAY, TODAY, true],
      ["sales the day before yesterday", "2026-11-16", "2026-11-16", false],
      ["sales the day before yesterday", "2026-11-17", "2026-11-17", true],
      ["بعنا كام اول امبارح", "2026-11-16", "2026-11-16", false],
      ["بعنا كام اول امبارح", "2026-11-17", "2026-11-17", true],
      ["كم بعنا أول أمس", "2026-11-17", "2026-11-17", true],
      ["مبيعات الأسبوع الفائت", "2026-11-01", "2026-11-07", true],
      ["مبيعات الشهر اللي راح", "2026-10-01", "2026-10-31", false],
      ["مبيعات الشهر المنصرم", "2026-09-01", "2026-09-30", true],
      // Review round 1 (CodeRabbit): the Egyptian spelling "انهارده".
      ["مجموع المبيعات انهارده", TODAY, TODAY, false],
      ["مجموع المبيعات انهارده", "2026-11-17", "2026-11-17", true],
      // Gulf and MSA forms of the week and month families.
      ["كم بعنا هالشهر", "2026-11-01", TODAY, false],
      ["كم بعنا هالشهر", "2026-10-01", "2026-10-31", true],
      ["ما مبيعات الأسبوع الماضي", "2026-11-08", "2026-11-14", false],
      ["ما مبيعات الأسبوع الماضي", "2026-11-12", TODAY, true],
      ["ما مبيعات الشهر الحالي", "2026-11-01", TODAY, false],
      ["ما مبيعات الشهر السابق", "2026-10-01", "2026-10-31", false],
    ])("%s on %s..%s → flagged %s", (question, from, to, flagged) => {
      expect(questionDiffersFromControls(input(question, range(from, to)))).toBe(flagged);
    });

    it("a year word is never verified (the range is at most 31 days)", () => {
      expect(questionDiffersFromControls(input("sales this year", range("2026-11-01", TODAY)))).toBe(true);
      expect(questionDiffersFromControls(input("مبيعات السنة اللي فاتت"))).toBe(true);
      expect(questionDiffersFromControls(input("This year's total sales", range("2026-11-01", TODAY)))).toBe(true);
      expect(questionDiffersFromControls(input("last year's sales", range("2026-11-01", TODAY)))).toBe(true);
    });

    it.each([
      ["How much today?", TODAY, TODAY],
      ["How much yesterday?", "2026-11-17", "2026-11-17"],
      ["sales the day before yesterday", "2026-11-16", "2026-11-16"],
      ["sales this week", "2026-11-12", TODAY],
      ["sales last week", "2026-11-08", "2026-11-14"],
      ["sales this month", "2026-11-01", TODAY],
      ["sales last month", "2026-10-01", "2026-10-31"],
    ])("every family: %s on %s..%s is verified on one anchor and flagged with none or several", (question, from, to) => {
      expect(questionDiffersFromControls(input(question, range(from, to)))).toBe(false);
      expect(questionDiffersFromControls(input(question, { ...range(from, to), currentDates: [] }))).toBe(true);
      expect(questionDiffersFromControls(input(question, { ...range(from, to), currentDates: [TODAY, "2026-11-17"] }))).toBe(true);
    });

    it("an unverifiable anchor (no store date, or stores on different business dates) flags a position word", () => {
      expect(questionDiffersFromControls(input("How much today?", { currentDates: [] }))).toBe(true);
      expect(questionDiffersFromControls(input("How much today?", { currentDates: [TODAY, "2026-11-17"] }))).toBe(true);
      // Several stores on the same date are one anchor.
      expect(questionDiffersFromControls(input("How much today?", { currentDates: [TODAY, TODAY] }))).toBe(false);
      // No position word: nothing to verify.
      expect(questionDiffersFromControls(input("Total sales", { currentDates: [] }))).toBe(false);
    });

    it("\"last week\" on a comparison is verified by the baseline too; \"this week\" never is", () => {
      const cmp = { ...range("2026-11-12", TODAY), baseline: { from: "2026-11-05", to: "2026-11-11" } };
      expect(questionDiffersFromControls(input("this week versus last week", cmp))).toBe(false);
      const old = { ...range("2026-11-01", "2026-11-07"), baseline: { from: "2026-10-25", to: "2026-10-31" } };
      expect(questionDiffersFromControls(input("this week versus last week", old))).toBe(true);
      const thisOnBaseline = { ...range("2026-11-01", "2026-11-07"), baseline: { from: "2026-11-12", to: TODAY } };
      expect(questionDiffersFromControls(input("sales this week", thisOnBaseline))).toBe(true);
    });

    it("\"today vs yesterday\" on today's controls is verified by the baseline (T-06)", () => {
      const t06 = { ...range(TODAY, TODAY), baseline: { from: "2026-11-17", to: "2026-11-17" } };
      expect(questionDiffersFromControls(input("today vs yesterday", t06))).toBe(false);
      expect(questionDiffersFromControls(input("مبيعات النهارده مقارنة بامبارح", t06))).toBe(false);
      // The baseline never verifies a day the controls hold elsewhere.
      const older = { ...range("2026-11-16", "2026-11-16"), baseline: { from: "2026-11-15", to: "2026-11-15" } };
      expect(questionDiffersFromControls(input("today vs yesterday", older))).toBe(true);
    });

    it("a clitic or a longer word is not a position word (\"خامس\" is not \"امس\", \"todays\" is)", () => {
      expect(questionDiffersFromControls(input("ترتيب الفرع الخامس", range("2026-11-08", "2026-11-14")))).toBe(false);
      expect(questionDiffersFromControls(input("todays sales", range("2026-11-17", "2026-11-17")))).toBe(true);
    });
  });

  describe("store words against the controls", () => {
    it("RT-1847: Arabizi store words are checked like the English ones", () => {
      expect(questionDiffersFromControls(input("be3na kam kol el fero3", { selectedCount: 1, coveredRefs: ["a1"] }))).toBe(true);
      expect(questionDiffersFromControls(input("be3na kam kol el fero3"))).toBe(false);
      expect(questionDiffersFromControls(input("be3na kam el fer3 da"))).toBe(true);
      expect(questionDiffersFromControls(input("be3na kam el fer3 da", { coveredRefs: ["a1"] }))).toBe(false);
    });

    it("\"all stores\" on a strict subset is flagged; on the whole scope it is not", () => {
      expect(questionDiffersFromControls(input("total for all stores", { selectedCount: 1, coveredRefs: ["a1"] }))).toBe(true);
      expect(questionDiffersFromControls(input("مبيعات كل الفروع", { selectedCount: 2, coveredRefs: ["a1", "a2"] }))).toBe(true);
      expect(questionDiffersFromControls(input("total for all stores"))).toBe(false);
      expect(questionDiffersFromControls(input("total for all stores", { selectedCount: 3, coveredRefs: ["a1", "a2", "a3"] }))).toBe(false);
      // A selection whose scope size no read listed cannot be verified as "all".
      expect(questionDiffersFromControls(input("total for all stores", { selectedCount: 3, scope: undefined }))).toBe(true);
    });

    it("more \"all stores\" forms on a strict subset are flagged", () => {
      const subset = { selectedCount: 1, coveredRefs: ["a1"] };
      for (const q of ["sales of both stores", "all of my stores", "all locations", "مبيعات الفرعين", "مبيعات كل فرع"]) {
        expect(questionDiffersFromControls(input(q, subset))).toBe(true);
      }
    });

    it("\"this store\" on anything but one store is flagged", () => {
      expect(questionDiffersFromControls(input("sales of this store"))).toBe(true);
      expect(questionDiffersFromControls(input("مبيعات الفرع ده", { selectedCount: 1, coveredRefs: ["a1"] }))).toBe(false);
    });

    it("an in-scope store named but not covered is flagged; a covered or unknown name is not", () => {
      const oneStore = { selectedCount: 1, coveredRefs: ["a1"] };
      expect(questionDiffersFromControls(input("sales in Nasr City", oneStore))).toBe(true);
      expect(questionDiffersFromControls(input("sales in Maadi", oneStore))).toBe(false);
      expect(questionDiffersFromControls(input("sales in Zamalek Branch B1", oneStore))).toBe(false); // not in the caller's scope: never resolved
      expect(questionDiffersFromControls(input("sales in Nasr City"))).toBe(false); // whole scope covers it
    });

    it("known gap: with no read listing the scope, a named store cannot be checked (documented)", () => {
      expect(questionDiffersFromControls(input("sales in Nasr City", { selectedCount: 1, coveredRefs: ["a1"], scope: undefined }))).toBe(false);
    });
  });
});
