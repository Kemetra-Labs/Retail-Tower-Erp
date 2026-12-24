/**
 * How many free questions about sales the word lists read today, per way of writing. The table is what
 * a model trial has to beat, question by question, before "free questions" can be switched on. It says
 * nothing about a model: none is called.
 *
 *   right  : the list gave an expected outcome (2 of the 20 are not about sales: there, giving up is right)
 *   missed : the list gave up (`unsupported_question`), so the person is asked to pick a question
 *   wrong  : the list answered another question, or refused for a reason that is not true
 *
 * `reachable` counts the missed questions the model step may be asked about: `isRescuable` keeps the others
 * from it, because their words name a period the page does not show.
 *
 * A changed count is a changed reading: look at the questions named in the failure, then write the new
 * count here.
 */
import { isRescuable } from "../../../../src/ai/language/understand";
import { matchRequest } from "../../../../src/ai/manager-sales/msx.matcher";
import { ManagerSalesExplainRequestSchema } from "../../../../src/ai/manager-sales/msx.request";
import { SALES_QUESTIONS, WRITINGS, type FreeQuestion } from "./sales.questions";

const requestOf = (q: FreeQuestion) =>
  ManagerSalesExplainRequestSchema.parse({ question: q.text, storeIds: [], from: "2026-12-01", to: "2026-12-07", currency: "EGP", locale: "ar" });

type Reading = "right" | "missed" | "wrong";

function readingOf(q: FreeQuestion): { readonly reading: Reading; readonly got: string } {
  const { from, to } = requestOf(q);
  const match = matchRequest({ question: q.text, storeCount: 0, from, to });
  const got = match.kind === "template" ? match.templateId : match.code;
  if ((q.expected as readonly string[]).includes(got)) return { reading: "right", got };
  return { reading: got === "unsupported_question" ? "missed" : "wrong", got };
}

const READ = SALES_QUESTIONS.map((q) => ({ ...q, ...readingOf(q), reachable: isRescuable(requestOf(q)) }));

it("asks the same 20 questions in every way of writing, none twice", () => {
  for (const writing of WRITINGS) expect(SALES_QUESTIONS.filter((q) => q.writing === writing)).toHaveLength(20);
  expect(new Set(SALES_QUESTIONS.map((q) => q.text)).size).toBe(SALES_QUESTIONS.length);
});

it("reads this many of them with the word lists alone", () => {
  const table = Object.fromEntries(
    WRITINGS.map((writing) => {
      const rows = READ.filter((q) => q.writing === writing);
      const count = (reading: Reading) => rows.filter((q) => q.reading === reading).length;
      const reachable = rows.filter((q) => q.reading === "missed" && q.reachable).length;
      return [writing, { right: count("right"), missed: count("missed"), wrong: count("wrong"), reachable }];
    }),
  );
  expect(table).toEqual({
    en: { right: 4, missed: 15, wrong: 1, reachable: 15 },
    "ar-EG": { right: 4, missed: 16, wrong: 0, reachable: 16 },
    "ar-Gulf": { right: 6, missed: 13, wrong: 1, reachable: 13 },
    "ar-MSA": { right: 7, missed: 12, wrong: 1, reachable: 12 },
    arabizi: { right: 5, missed: 15, wrong: 0, reachable: 15 },
    mixed: { right: 8, missed: 12, wrong: 0, reachable: 12 },
  });
});

it("reads these wrongly: another answer than the one asked for", () => {
  expect(READ.filter((q) => q.reading === "wrong").map((q) => [q.text, q.expected[0], q.got])).toEqual([
    ["وش صار على الإيراد؟", "T-01", "T-07"],
    ["what's different at each branch since the previous period", "T-07", "T-06"],
    ["ما الذي اختلف في كل فرع عن الفترة السابقة؟", "T-07", "T-06"],
  ]);
});
