/**
 * RTV-95: how a trial run is asked for. The default is a rehearsal: no key, no network, no cost. A live run
 * spends the owner's money, so it needs three things said out loud: `AI_TRIAL_LIVE=yes`, a key and a cap. It
 * is refused on a CI machine whatever else is set.
 */
/** The highest cap the runner accepts. One pass costs a few cents, so more than this is a typing mistake. */
export const HIGHEST_CAP_USD = 5;
const HIGHEST_PASSES = 3;

export type TrialSettings =
  | { readonly mode: "rehearsal"; readonly passes: number }
  | { readonly mode: "live"; readonly passes: number; readonly capUsd: number; readonly key: string };

type Env = Readonly<Record<string, string | undefined>>;

function passesOf(env: Env): number {
  const passes = Number(env["AI_TRIAL_PASSES"] ?? "1");
  if (!Number.isInteger(passes) || passes < 1 || passes > HIGHEST_PASSES) throw new Error(`AI_TRIAL_PASSES must be 1 to ${HIGHEST_PASSES}`);
  return passes;
}

/** Throws with what is missing. No message ever holds the key. */
export function trialSettings(env: Env): TrialSettings {
  const passes = passesOf(env);
  if ((env["AI_TRIAL_LIVE"] ?? "") === "") return { mode: "rehearsal", passes };
  if (env["AI_TRIAL_LIVE"] !== "yes") throw new Error("AI_TRIAL_LIVE must be `yes`, or not set at all for a rehearsal");
  if ((env["CI"] ?? "") !== "") throw new Error("a live trial never runs on a CI machine");
  const key = (env["AI_TRIAL_API_KEY"] ?? "").trim();
  if (key === "") throw new Error("a live trial needs AI_TRIAL_API_KEY");
  const capUsd = Number(env["AI_TRIAL_CAP_USD"] ?? "");
  if (!(capUsd > 0 && capUsd <= HIGHEST_CAP_USD)) throw new Error(`a live trial needs AI_TRIAL_CAP_USD, above 0 and at most ${HIGHEST_CAP_USD}`);
  return { mode: "live", passes, capUsd, key };
}
