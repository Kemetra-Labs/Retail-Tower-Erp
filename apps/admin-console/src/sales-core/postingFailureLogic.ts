/**
 * RT-1072 (RT-977 §7, §10 slice 2) pure helpers for the sale detail's ERPNext
 * posting-failure banner and its repair. No React, no fetch.
 *
 * Every line the banner shows traces to a contract field:
 *   - What: `erpPosting.sale` / `erpPosting.reversal` = `failed`;
 *   - cause: `erpPostingFailure.<side>.rejectionCategory` (an open set, D6: an
 *     unknown or null value gets the generic line);
 *   - Safety: the detail read itself, and `repairPosting` never mutating the sale;
 *   - Action: `disclosure` and `repair` (the handle), never the client role;
 *   - Evidence: `deadLetteredAt`, and `reason` only under `full`.
 *
 * Disclosure is the server's (D2): under `category_only` the reason, the
 * RT-332 document and the repair handle are never shown, even if sent.
 * A `reconciliation_required` dead-letter is never offered a repair (RT-332).
 *
 * RT-399: helpers return catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import type { SaleDetail } from "@/lib/sale-queries";

export type PostingSide = "sale" | "reversal";
export type PostingFailure = NonNullable<SaleDetail["erpPostingFailure"]>;
export type PostingFailureDetail = NonNullable<PostingFailure["sale"]>;
export type Disclosure = PostingFailure["disclosure"];

const SIDES: readonly PostingSide[] = ["sale", "reversal"];

const WHAT_KEYS: Record<PostingSide, MessageKey> = {
  sale: "sales.erpFailure.sale",
  reversal: "sales.erpFailure.reversal",
};

const FIELD_KEYS: Record<PostingSide, MessageKey> = {
  sale: "sales.erp.sale",
  reversal: "sales.erp.reversal",
};

export const RECONCILIATION_REQUIRED = "reconciliation_required";

/** The categories whose map `repairPosting` re-checks (RT-977 §7): "fix the mapping first". */
const MAPPING_CATEGORIES: readonly string[] = ["unmapped_item", "unmapped_store"];

const CAUSE_KEYS: Record<string, MessageKey> = {
  unmapped_item: "postingRepair.cause.unmappedItem",
  unmapped_store: "postingRepair.cause.unmappedStore",
  unmapped_account: "postingRepair.cause.unmappedAccount",
  validation: "postingRepair.cause.validation",
  closed_period: "postingRepair.cause.closedPeriod",
  retry_budget_exhausted: "postingRepair.cause.retryBudgetExhausted",
  reconciliation_required: "postingRepair.cause.reconciliationRequired",
};

const GENERIC_CAUSE: MessageKey = "postingRepair.cause.other";

/**
 * RT-1808 (DESIGN.md §8: never recommend a retry that cannot resolve the state): a deterministic
 * rejection gives the same answer on every send until its cause is fixed, so its first action is
 * the fix, not "send again". `mapping`: a store or item link (Books › Links); `account`: an account
 * missing from the company's chart in ERPNext (the connector's check, not a Retail Tower link);
 * `data`: the sale's data as ERPNext validates it; `period`: a closed accounting period.
 */
export type FixFirst = "mapping" | "account" | "data" | "period";

const FIX_FIRST: Readonly<Record<string, FixFirst>> = {
  unmapped_item: "mapping",
  unmapped_store: "mapping",
  unmapped_account: "account",
  validation: "data",
  closed_period: "period",
};

/** Where a deterministic rejection is fixed; null when sending again can help on its own. */
export function fixFirstOf(category: string | null): FixFirst | null {
  return category !== null && Object.hasOwn(FIX_FIRST, category) ? FIX_FIRST[category] : null;
}

interface SideBase {
  side: PostingSide;
  whatKey: MessageKey;
  /** The ERP section's field label, for the RT-974 state evidence line. */
  fieldKey: MessageKey;
}

export type SideView =
  /** The field is absent (an older server): the RT-974 state-only banner, unchanged. */
  | (SideBase & { kind: "state-only" })
  /** `erpPosting` says failed but the probe found no dead-letter: changed, refresh. */
  | (SideBase & { kind: "changed" })
  | (SideBase & {
      kind: "detail";
      disclosure: Disclosure;
      causeKey: MessageKey;
      /** `{doctype} {name}` of the RT-332 document; only under `full`. */
      document: { doctype: string; name: string } | null;
      deadLetteredAt: string;
      /** The stored ERPNext message; only under `full`. Plain text. */
      reason: string | null;
      /** The repair handle; null when no repair is offered. */
      workItemRef: string | null;
      /** "Fix the mapping first, then send again." */
      mappingHint: boolean;
      /** RT-1808: a deterministic cause, fixed before any send again; null when a retry can help. */
      fixFirst: FixFirst | null;
    });

function causeKey(category: string | null, document: unknown): MessageKey {
  if (category === RECONCILIATION_REQUIRED) {
    return document
      ? "postingRepair.cause.reconciliationRequiredWithDocument"
      : "postingRepair.cause.reconciliationRequired";
  }
  return category !== null && Object.hasOwn(CAUSE_KEYS, category)
    ? CAUSE_KEYS[category]
    : GENERIC_CAUSE;
}

/**
 * The repair is offered only when the server sent a handle under `full`, and
 * never for `reconciliation_required` (RT-332), whatever the handle says.
 */
export function repairHandleOf(
  disclosure: Disclosure,
  failure: PostingFailureDetail,
): string | null {
  if (disclosure !== "full") return null;
  if (failure.rejectionCategory === RECONCILIATION_REQUIRED) return null;
  return failure.repair?.workItemRef ?? null;
}

function detailView(
  base: SideBase,
  disclosure: Disclosure,
  failure: PostingFailureDetail,
): SideView {
  const full = disclosure === "full";
  const category = failure.rejectionCategory;
  const document = full ? failure.reconciliationDocumentRef : null;
  const workItemRef = repairHandleOf(disclosure, failure);
  return {
    ...base,
    kind: "detail",
    disclosure,
    causeKey: causeKey(category, document),
    document,
    deadLetteredAt: failure.deadLetteredAt,
    reason: full ? failure.reason : null,
    workItemRef,
    mappingHint: workItemRef !== null && MAPPING_CATEGORIES.includes(category ?? ""),
    fixFirst: fixFirstOf(category),
  };
}

/**
 * One view per failed posting, the sale's first. `erpPostingFailure` is
 * `required` in the generated type, but a server before RT-977 omits it, so
 * `undefined` is guarded explicitly (RT-977 §7).
 */
export function failureViews(detail: SaleDetail): SideView[] {
  const failure: PostingFailure | null | undefined = detail.erpPostingFailure;
  return SIDES.filter((side) => detail.erpPosting[side] === "failed").map((side) => {
    const base: SideBase = { side, whatKey: WHAT_KEYS[side], fieldKey: FIELD_KEYS[side] };
    if (failure === undefined) return { ...base, kind: "state-only" };
    const sideFailure = failure?.[side];
    if (!failure || !sideFailure) return { ...base, kind: "changed" };
    return detailView(base, failure.disclosure, sideFailure);
  });
}

// --- Repair outcome --------------------------------------------------------------
// Shared with a refused purchase document (RTV-79), so it lives in `lib`.

export {
  classifyPostingRepair,
  keepsPostingKey,
  type PostingRepairOutcome,
} from "@/lib/postingRepairOutcome";
