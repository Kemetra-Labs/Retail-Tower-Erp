/**
 * RT-1816 (W8 L-1) — the descriptor of a Tier-0 skill's language surface (RT-1640 design v2 §3): its
 * templates with a one-line repo-owned English summary, its closed refusal and decline codes, and
 * synthetic examples per dialect. Data only: the deterministic match stays in each skill's matcher.
 * A later Understand step (L-3) reads the summaries and examples; never tenant text.
 */
type Dialect = "ar-EG" | "ar-Gulf" | "ar-MSA" | "en" | "mixed";

interface SkillExample<TId extends string, R extends string> {
  readonly dialect: Dialect;
  /** Synthetic text only. */
  readonly text: string;
  readonly expect: { readonly templateId: TId } | { readonly refusal: R };
}

export interface SkillDescriptor<TId extends string, R extends string, D extends string> {
  readonly skillId: string;
  /** The entitlement key, e.g. `ai.manager_sales.ask_explain`. */
  readonly featureId: string;
  /** The deterministic match, e.g. `msx-match/1`; unchanged while the behaviour is unchanged. */
  readonly matchVersion: string;
  readonly templates: readonly { readonly id: TId; readonly summary: string }[];
  readonly refusalCodes: readonly R[];
  /** The refusals decided before any read (the match), as opposed to after a read. */
  readonly preReadRefusals: readonly R[];
  readonly declineCodes: readonly D[];
  readonly examples: readonly SkillExample<TId, R>[];
}
