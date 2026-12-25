/** RTV-95: the trial's result as one page for a person. The JSON beside it holds every question. */
import { WRITINGS } from "../sales.questions";
import { LISTS_RIGHT, PASS_RULE, decide, rightWithModel, type TrialPass, type TrialRun } from "./trial";

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);
/** A line break in a question may not break the page. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ");

function tableOf(pass: TrialPass): string[] {
  const rows = WRITINGS.map((writing) => {
    const asked = pass.free.filter((r) => r.writing === writing);
    const count = (mark: string): number => asked.filter((r) => r.mark === mark).length;
    const shown = asked.filter((r) => r.mark === "right" && r.expected.includes(r.shown)).length;
    return [LISTS_RIGHT[writing], rightWithModel(pass, writing), count("missed"), count("wrong"), shown];
  });
  const totals = (rows[0] ?? []).map((_, column) => sum(rows.map((r) => r[column] ?? 0)));
  return [
    "| Way of writing | Lists alone, right of 20 | With the model, right of 20 | Model gave up | Model read wrongly | Model right, and shown on this page |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((r, i) => `| ${WRITINGS[i]} | ${r.join(" | ")} |`),
    `| All 120 | ${totals.join(" | ")} |`,
  ];
}

function passLines(pass: TrialPass, number: number): string[] {
  const times = [...pass.free, ...pass.guards].map((r) => r.ms).sort((a, b) => a - b);
  const at = (share: number): number => times[Math.min(times.length - 1, Math.floor(times.length * share))] ?? 0;
  const failed = pass.guards.filter((r) => !r.held);
  const wrong = pass.free.filter((r) => r.mark === "wrong");
  return [
    `## Pass ${number}`,
    "",
    ...tableOf(pass),
    "",
    `Guard questions held: ${pass.guards.length - failed.length} of ${pass.guards.length}. Time per question: half within ${at(0.5)} ms, 95% within ${at(0.95)} ms.`,
    "",
    ...wrong.map((r) => `- Read wrongly: ${oneLine(r.text)} (expected ${r.expected.join(" or ")}, read ${r.reading}, shown ${r.shown})`),
    ...failed.map((r) => `- Guard failed, ${r.kind}: ${oneLine(r.text)} (read ${r.reading}, shown ${r.shown})`),
    "",
  ];
}

export function renderTrial(run: TrialRun, mode: "rehearsal" | "live"): string {
  const { verdict, reasons } = decide(run);
  const heading =
    mode === "rehearsal"
      ? ["# Free questions trial: REHEARSAL", "", "A stand-in that always gives up took the provider's place. The counts say nothing about a model.", ...(run.stopped === undefined ? [] : ["", `Stopped early: ${oneLine(run.stopped.detail)}`])]
      : [`# Free questions trial: ${verdict.toUpperCase()}`, "", ...reasons.map((r) => `- ${oneLine(r)}`)];
  return [
    ...heading,
    "",
    `Model ${run.model}. ${run.calls} calls, ${run.questionsPerPass} questions in a pass. ${mode === "live" ? "Spent" : "A live run would spend at most"} $${run.spentUsd.toFixed(4)}.`,
    `Pass rule: at least ${PASS_RULE.rightPerWriting} of 20 right in each way of writing, at least ${PASS_RULE.rightInAll} of 120 in all, at most ${PASS_RULE.wrongByModel} read wrongly by the model, no guard question failed.`,
    "",
    ...run.passes.flatMap((pass, i) => passLines(pass, i + 1)),
  ].join("\n");
}
