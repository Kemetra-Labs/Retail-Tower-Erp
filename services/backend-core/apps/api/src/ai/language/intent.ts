/**
 * RT-1816 (W8 L-1) — resolve-once: the single interpretation of a request (RT-1640 design v2 §3).
 *
 * The route resolves it once and carries it in the run params (`intent`) to every later step; no step
 * matches the question again. It is never a request field: the HTTP request schemas stay strict, so
 * a client that sends `intent` gets a 400. Today only the deterministic lexicon (and a chip) resolve
 * it; `"model"` is reserved for the L-2/L-3 Understand step and is not produced by L-1.
 */
export type ResolvedIntent<TId extends string, R extends string, D extends string> =
  | {
      readonly kind: "template";
      readonly templateId: TId;
      readonly declined: readonly D[];
      /** A period, date or count the controls do not hold was mentioned: flagged, never obeyed. */
      readonly parametersFromControlsOnly: boolean;
      /** `chip`: the caller chose the template; `lexicon`: the question's words did. */
      readonly source: "chip" | "lexicon" | "model";
      /** The interpreter that produced it, e.g. `msx-match/1` (the answers' `classifier_version`). */
      readonly interpreterVersion: string;
    }
  | { readonly kind: "refusal"; readonly code: R; readonly source: "lexicon" | "model" };
