/**
 * RT-1667 — the first failing boundary of one sale (OPS-03), a pure function of enum values only: no
 * arithmetic, no clock, no text. The boundary vocabulary and the rule ids are the E1 ones
 * (`test/ai/eval/e1/e1.types.ts`, `e1.baseline.tracks.ts`): processing (A*), ERP sale posting (B*),
 * ERP reversal posting (C*), the first failed track wins; U1 is an enum value this build does not know.
 *
 *   failed-retryable / failed-needs-repair       -> bc_sale_processing (A3 / A4)
 *   captured                                      -> undetermined, processing_pending (A2)
 *   synced, erpPosting.sale = failed              -> erp_sale_posting (B3 matched class, B4 unrecognised
 *                                                    class, B5 walk capped, B3 also when no backlog row)
 *   synced, reversal = failed                     -> erp_reversal_posting (C3)
 *   synced, posted with saleDocumentRef           -> none_failed (B1)
 *   synced, posted WITHOUT saleDocumentRef        -> undetermined, posting_not_proven (B1)
 *   synced, pending (reversal none/posted/pending) -> none_failed, posting_pending (B2)
 *   synced, unknown (or a value not in the enum)  -> undetermined, state_unknown, posting_not_proven (B7)
 *   reversal unknown (sale posted or pending)     -> undetermined, state_unknown (C4)
 *   an unknown syncStatus value                   -> undetermined, state_unknown (U1)
 *
 * "Posted to ERPNext" is stated only for B1 with a non-null document ref; `unknown` is never "not posted".
 */
import type { MoxBoundary, MoxDecline, MoxDiagnosisRule, MoxErpPostingState, MoxNotice, MoxSyncState } from "./mox.constants";

export interface DiagnosisInput {
  readonly syncStatus: string;
  /** Null when the sale detail was not read. */
  readonly erpPosting: {
    readonly sale: string;
    readonly saleDocumentRef: string | null;
    readonly reversal: string | null;
  } | null;
  /** The backlog walk's result, when the walk ran. */
  readonly backlog: "matched" | "matched_unrecognised" | "no_match" | "walk_capped" | "not_walked";
}

export interface DiagnosisOutcome {
  readonly syncState: MoxSyncState;
  readonly erpPostingState: MoxErpPostingState;
  readonly firstFailingBoundary: MoxBoundary;
  readonly rule: MoxDiagnosisRule;
  readonly notices: readonly MoxNotice[];
  readonly declined: readonly MoxDecline[];
  /** True only when the sale is proven posted: `posted` and a non-null `saleDocumentRef`. */
  readonly postedProven: boolean;
}

const SYNC_KNOWN = ["captured", "synced", "failed-retryable", "failed-needs-repair"] as const;
const ERP_KNOWN = ["posted", "pending", "failed", "unknown"] as const;

const syncStateOf = (value: string): MoxSyncState => ((SYNC_KNOWN as readonly string[]).includes(value) ? (value as MoxSyncState) : "unknown");
const erpStateOf = (value: string | undefined): MoxErpPostingState =>
  value === undefined ? "not_read" : (ERP_KNOWN as readonly string[]).includes(value) ? (value as MoxErpPostingState) : "unknown";

function outcome(
  input: DiagnosisInput,
  boundary: MoxBoundary,
  rule: MoxDiagnosisRule,
  extra: { notices?: MoxNotice[]; declined?: MoxDecline[]; postedProven?: boolean } = {},
): DiagnosisOutcome {
  return {
    syncState: syncStateOf(input.syncStatus),
    erpPostingState: erpStateOf(input.erpPosting?.sale),
    firstFailingBoundary: boundary,
    rule,
    notices: extra.notices ?? [],
    declined: extra.declined ?? [],
    postedProven: extra.postedProven ?? false,
  };
}

function failedSaleRule(backlog: DiagnosisInput["backlog"]): MoxDiagnosisRule {
  if (backlog === "walk_capped") return "B5";
  if (backlog === "matched_unrecognised") return "B4";
  return "B3";
}

/** A reversal that is neither absent, posted nor pending (failed is checked first): `unknown`, or a value this build does not know. */
function reversalUnknown(reversal: string | null): boolean {
  return reversal !== null && reversal !== "posted" && reversal !== "pending";
}

export function diagnose(input: DiagnosisInput): DiagnosisOutcome {
  const sync = input.syncStatus;
  if (sync === "failed-retryable") return outcome(input, "bc_sale_processing", "A3");
  if (sync === "failed-needs-repair") return outcome(input, "bc_sale_processing", "A4");
  if (sync === "captured") return outcome(input, "undetermined", "A2", { notices: ["processing_pending"] });
  if (sync !== "synced") return outcome(input, "undetermined", "U1", { notices: ["state_unknown"] });

  const erp = input.erpPosting;
  if (erp === null) return outcome(input, "undetermined", "U1", { notices: ["state_unknown"] });
  if (erp.sale === "failed") return outcome(input, "erp_sale_posting", failedSaleRule(input.backlog));
  if (erp.reversal === "failed") return outcome(input, "erp_reversal_posting", "C3");
  if (erp.sale === "posted") {
    if (erp.saleDocumentRef === null) return outcome(input, "undetermined", "B1", { declined: ["posting_not_proven"] });
    if (reversalUnknown(erp.reversal)) {
      return outcome(input, "undetermined", "C4", { notices: ["state_unknown"], postedProven: true });
    }
    return outcome(input, "none_failed", "B1", { postedProven: true });
  }
  if (erp.sale === "pending") {
    // An unknown reversal is undetermined (C4), as on a posted sale; B2 only with none, posted or pending.
    if (reversalUnknown(erp.reversal)) return outcome(input, "undetermined", "C4", { notices: ["state_unknown"] });
    return outcome(input, "none_failed", "B2", { notices: ["posting_pending"] });
  }
  return outcome(input, "undetermined", "B7", { notices: ["state_unknown"], declined: ["posting_not_proven"] });
}
