/**
 * RTV-95: runs the trial. Not a spec: no test run and no CI job finds it (`jest.ai-trial.config.cjs` is the
 * only config that names it). Runbook: docs/operations/ai-free-question-trial.md.
 *
 *   npx jest --config jest.ai-trial.config.cjs        # rehearsal: no key, no network, no cost
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AnthropicModelProvider } from "../../../../../src/ai/adapters/anthropic/anthropic-model-provider";
import { LANGUAGE_OUTPUT_JSON_SCHEMAS } from "../../../../../src/ai/language/understand.json-schema";
import type { ModelProviderPort } from "../../../../../src/ai/ports/model-provider.port";
import { TRIAL_MODEL, decide, runTrial } from "./trial";
import { renderTrial } from "./trial.report";
import { HIGHEST_CAP_USD, trialSettings, type TrialSettings } from "./trial.settings";

/** Takes the provider's place in a rehearsal: gives up on every question and reports no token count. */
const standIn: ModelProviderPort = {
  providerKey: TRIAL_MODEL.providerKey,
  generate: () =>
    Promise.resolve({ kind: "ok", rawOutput: { skillId: "manager_sales", outcome: { kind: "no_match" }, evidenceRefs: ["q.text"] }, usage: { reported: false } }),
};

const providerOf = (settings: TrialSettings): ModelProviderPort =>
  settings.mode === "rehearsal" ? standIn : new AnthropicModelProvider({ apiKey: () => settings.key, outputSchemas: LANGUAGE_OUTPUT_JSON_SCHEMAS });

it("asks the model the free questions", async () => {
  const settings = trialSettings(process.env);
  const live = settings.mode === "live";
  const run = await runTrial({
    provider: providerOf(settings),
    model: TRIAL_MODEL,
    capUsd: live ? settings.capUsd : HIGHEST_CAP_USD,
    passes: settings.passes,
    paceMs: live ? 1_300 : 0,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const page = renderTrial(run, settings.mode);
  const dir = process.env["AI_TRIAL_OUT"] ?? join(tmpdir(), "ai-free-question-trial");
  const name = `${settings.mode}-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.md`), page);
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ mode: settings.mode, ...(live ? decide(run) : {}), ...run }, null, 2));
  process.stdout.write(`\n${page}\nWritten to ${join(dir, name)}.md and .json\n`);
});
