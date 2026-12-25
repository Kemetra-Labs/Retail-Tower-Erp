/**
 * RTV-91 pure helpers for a failed opening batch (`BooksCutover.recovery`,
 * `console-books-cutover.openapi.yaml` 1.4.0-draft). No React, no fetch.
 *
 * Backend-Core decides whether the batch may be replaced (`blockedBy`); these
 * helpers only turn its answers into catalog message keys. A server older than
 * 1.4.0-draft sends no `recovery`: then nothing is claimed and the send stays
 * open, as before.
 */
import type { MessageKey } from "@/i18n";
import { errorBodyOf, errorCodeStringOf, requestIdStringOf } from "@/lib/backend-envelope";
import type {
  BooksCutover,
  BooksCutoverRecovery,
  OpeningPostedPartDetails,
  OpeningUnmetCode,
  UnsettledOpeningDocument,
} from "@/lib/books-cutover-queries";
import { type CommonWriteAnswer, commonWriteAnswer, leavesDoubt } from "@/lib/write-answer";
import { waitOf } from "./openingWait";

type RecoveryBlock = NonNullable<BooksCutoverRecovery["blockedBy"]>;

/** `recovery` is required in the generated type, but an older server omits it. */
export function recoveryOf(cutover: BooksCutover): BooksCutoverRecovery | null {
  const recovery: BooksCutoverRecovery | null | undefined = cutover.recovery;
  return recovery ?? null;
}

const NEXT_KEYS: Record<RecoveryBlock, MessageKey> = {
  parts_waiting: "booksCutover.recovery.next.partsWaiting",
  connector_not_single: "booksCutover.recovery.next.connectorNotSingle",
  look_needed: "booksCutover.recovery.next.lookNeeded",
  documents_unsettled: "booksCutover.recovery.next.documentsUnsettled",
};

const BLOCK_KEYS: Record<RecoveryBlock, MessageKey> = {
  parts_waiting: "booksCutover.recovery.block.partsWaiting",
  connector_not_single: "booksCutover.recovery.block.connectorNotSingle",
  look_needed: "booksCutover.recovery.block.lookNeeded",
  documents_unsettled: "booksCutover.recovery.block.documentsUnsettled",
};

/** The next step in plain words. A reason this Console does not know still blocks. */
export function nextStepKey(recovery: BooksCutoverRecovery): MessageKey {
  if (recovery.blockedBy === null) return "booksCutover.recovery.next.ready";
  return Object.hasOwn(NEXT_KEYS, recovery.blockedBy)
    ? NEXT_KEYS[recovery.blockedBy]
    : "booksCutover.recovery.next.unknown";
}

/** Why the opening cannot be sent yet; undefined when the server allows it. */
export function sendBlockKey(cutover: BooksCutover): MessageKey | undefined {
  const recovery = recoveryOf(cutover);
  if (!recovery || recovery.blockedBy === null) {
    return unmetOf(cutover).length > 0 ? "booksCutover.wait.block" : undefined;
  }
  return Object.hasOwn(BLOCK_KEYS, recovery.blockedBy)
    ? BLOCK_KEYS[recovery.blockedBy]
    : "booksCutover.recovery.next.unknown";
}

function unmetOf(cutover: BooksCutover): readonly OpeningUnmetCode[] {
  return waitOf(cutover)?.unmet ?? [];
}

/**
 * While these hold, only time, the Connector or work on another page moves the
 * batch, so the page reads it again by itself.
 */
export function waitsOnServer(cutover: BooksCutover): boolean {
  if (cutover.status === "submitted" || cutover.status === "posting") return true;
  if (unmetOf(cutover).length > 0) return true;
  const blockedBy = recoveryOf(cutover)?.blockedBy;
  return blockedBy === "parts_waiting" || blockedBy === "connector_not_single";
}

/** A look answers nothing while a part still waits, or while it is unclear which site would answer. */
function canLook(recovery: BooksCutoverRecovery): boolean {
  return recovery.blockedBy !== "parts_waiting" && recovery.blockedBy !== "connector_not_single";
}

// --- Failed parts ---------------------------------------------------------------------

const REASON_KEYS: Record<string, MessageKey> = {
  account_not_allowed: "booksCutover.reason.accountNotAllowed",
  books_not_empty: "booksCutover.reason.booksNotEmpty",
  bill_number_repeated: "booksCutover.reason.billNumberRepeated",
  closed_period: "booksCutover.reason.closedPeriod",
  control_account_in_journal: "booksCutover.reason.controlAccount",
  cost_precision: "booksCutover.reason.costPrecision",
  currency_mismatch: "booksCutover.reason.currencyMismatch",
  invalid_shape: "booksCutover.reason.invalidShape",
  not_a_stock_item: "booksCutover.reason.notAStockItem",
  not_submitted: "booksCutover.reason.notSubmitted",
  opening_stock_not_first: "booksCutover.reason.stockNotFirst",
  party_conflict: "booksCutover.reason.partyConflict",
  party_not_allowed: "booksCutover.reason.partyNotAllowed",
  quantity_precision: "booksCutover.reason.quantityPrecision",
  reconciliation_required: "booksCutover.reason.reconciliationRequired",
  retry_budget_exhausted: "booksCutover.reason.retryBudgetExhausted",
  stock_part_cancelled: "booksCutover.reason.stockPartCancelled",
  stock_value_rounding: "booksCutover.reason.stockValueRounding",
  temporary_opening_not_zero: "booksCutover.reason.temporaryOpeningNotZero",
  too_many_rows: "booksCutover.reason.tooManyRows",
  tracked_item_unsupported: "booksCutover.reason.trackedItem",
  unmapped_account: "booksCutover.reason.unmappedAccount",
  unmapped_bucket: "booksCutover.reason.unmappedWarehouse",
  unmapped_item: "booksCutover.reason.unmappedItem",
  uom_mismatch: "booksCutover.reason.uomMismatch",
};

/** The refusal in plain words; the code itself is always shown beside it. */
export function reasonKey(code: string | null): MessageKey {
  return code !== null && Object.hasOwn(REASON_KEYS, code)
    ? (REASON_KEYS[code] as MessageKey)
    : "booksCutover.reason.other";
}

/**
 * A cancelled document is never posted again under its reference, so only a
 * replacement helps: also for the ledger, once a stock part it needs is gone.
 */
export function canSendAgain(
  part: Pick<BooksCutoverRecovery["failedParts"][number], "failureCode" | "storeId">,
  recovery: BooksCutoverRecovery,
): boolean {
  if (part.failureCode === "stock_part_cancelled") return false;
  return part.storeId !== null || recovery.gonePartCount === 0;
}

// --- Documents to deal with -------------------------------------------------------------

const DOCUMENT_STATE_KEYS: Record<string, MessageKey> = {
  submitted: "booksCutover.document.submitted",
  draft: "booksCutover.document.draft",
  in_progress: "booksCutover.document.inProgress",
};

export function documentStateKey(state: string): MessageKey | undefined {
  return Object.hasOwn(DOCUMENT_STATE_KEYS, state) ? DOCUMENT_STATE_KEYS[state] : undefined;
}

/**
 * What a person does with one document. Offering the part again is advised only
 * when that part is among the failed ones: a leftover of an earlier batch, or a
 * second document of a part that did not fail, can only be removed. The same
 * holds for the ledger once posted stock is gone: it is refused until the whole
 * opening is replaced, so its documents must go first.
 */
export function documentAdviceKey(
  document: UnsettledOpeningDocument,
  recovery: BooksCutoverRecovery,
): MessageKey {
  if (document.state === "in_progress") return "booksCutover.document.advice.wait";
  // The read lists at most 50 failed parts, so past that a part's absence proves nothing.
  const allListed = recovery.failedParts.length >= recovery.failedPartCount;
  const part = recovery.failedParts.find((p) => p.workItemRef === document.workItemRef);
  const isLedger = document.doctype !== "Stock Reconciliation";
  const offerable =
    document.workItemRef !== null &&
    (part ? canSendAgain(part, recovery) : !allListed) &&
    !(isLedger && recovery.gonePartCount > 0);
  const draft = document.state === "draft";
  if (!offerable) {
    return draft
      ? "booksCutover.document.advice.draftLeftover"
      : "booksCutover.document.advice.submittedLeftover";
  }
  // The ledger is one part of many documents: it is finished whole or cancelled whole.
  if (isLedger) {
    return draft
      ? "booksCutover.document.advice.draftLedger"
      : "booksCutover.document.advice.submittedLedger";
  }
  return draft ? "booksCutover.document.advice.draft" : "booksCutover.document.advice.submitted";
}

// --- The look ---------------------------------------------------------------------------

/** Whether a check asked for at `requestedAt` is older than the last change, so its answer will not count. */
export function askedTooEarly(requestedAt: string, recovery: BooksCutoverRecovery): boolean {
  return Date.parse(requestedAt) <= Date.parse(recovery.lastChangedAt);
}

/** Whether the check asked for at `requestedAt` ended without an answer that counts. */
function lookMissed(requestedAt: string, recovery: BooksCutoverRecovery): boolean {
  return recovery.lookedAt === null || Date.parse(recovery.lookedAt) < Date.parse(requestedAt);
}

/** Whether a check of ERPNext can move this cutover now. */
export function lookHelps(cutover: BooksCutover): boolean {
  const recovery = recoveryOf(cutover);
  if (recovery) return canLook(recovery);
  // A first opening: also with nothing unmet, for a fiscal year only an old invoice needs.
  return waitOf(cutover) !== null && !unmetOf(cutover).includes("connector_not_single");
}

/** Whether the check asked for at `requestedAt` left open what it was asked for. */
export function lookUnanswered(requestedAt: string, cutover: BooksCutover): boolean {
  const recovery = recoveryOf(cutover);
  if (recovery) return lookMissed(requestedAt, recovery);
  return unmetOf(cutover).some(
    (code) => code === "erp_history_unknown" || code === "fiscal_year_unknown",
  );
}

export type LookRequest = { kind: "asked" } | CommonWriteAnswer;

export function classifyLookRequest(res: {
  status: number;
  error?: unknown;
  retryAfter?: number;
}): LookRequest {
  if (res.status === 200 || res.status === 202) return { kind: "asked" };
  return commonWriteAnswer(res, errorCodeStringOf(res.error), requestIdStringOf(res.error));
}

const LOOK_FAILURE_KEYS: Partial<Record<LookRequest["kind"], MessageKey>> = {
  sessionExpired: "booksCutover.sessionExpired",
  rateLimited: "booksCutover.look.rateLimited",
  inProgress: "booksCutover.look.unknown",
  failed: "booksCutover.look.unknown",
};

/** What to say when asking failed; undefined when the request is open. */
export function lookFailureKey(request: LookRequest): MessageKey | undefined {
  if (request.kind === "asked") return undefined;
  return LOOK_FAILURE_KEYS[request.kind] ?? "booksCutover.look.failed";
}

// --- Sending one part again ---------------------------------------------------------------

export type PartAnswer =
  | { kind: "queued" }
  | { kind: "unchanged" }
  | { kind: "stillFailing" }
  | CommonWriteAnswer;

const RECORDED: Record<string, PartAnswer["kind"]> = {
  eligible_again: "queued",
  no_op_echo: "unchanged",
  still_failing: "stillFailing",
};

/** Keyed on the recorded outcome, never on 200 vs 201: a replay returns the first answer's status. */
export function classifyPartAnswer(res: {
  status: number;
  data?: { outcome: string };
  error?: unknown;
  retryAfter?: number;
}): PartAnswer {
  if (res.status === 200 || res.status === 201) {
    const outcome = res.data?.outcome;
    const kind =
      outcome !== undefined && Object.hasOwn(RECORDED, outcome) ? RECORDED[outcome] : undefined;
    return { kind: kind ?? "failed" } as PartAnswer;
  }
  return commonWriteAnswer(res, errorCodeStringOf(res.error), requestIdStringOf(res.error));
}

/** Every refused part at once: the answer is the updated cutover, a replay included. */
export function classifyOfferAll(res: {
  status: number;
  data?: BooksCutover;
  error?: unknown;
  retryAfter?: number;
}): PartAnswer {
  if (res.status === 200 && res.data) {
    const offered =
      res.data.status !== "failed" || recoveryOf(res.data)?.blockedBy === "parts_waiting";
    return { kind: offered ? "queued" : "unchanged" };
  }
  const code = errorCodeStringOf(res.error);
  if (res.status === 409 && code === "books_cutover_changed_concurrently") {
    return { kind: "stillFailing" };
  }
  return commonWriteAnswer(res, code, requestIdStringOf(res.error));
}

/** The answer to one press: for which part (null: all), and the state of the batch it was pressed on. */
export interface PartSent {
  workItemRef: string | null;
  batchId: string | null;
  lastChangedAt: string;
  answer: PartAnswer;
  /** An earlier press for the same part, unchanged since, got no clear answer. */
  earlierUnknown?: boolean;
}

/** Answers that say the part waits, or may wait. */
const MAY_WAIT: ReadonlySet<PartAnswer["kind"]> = new Set(["queued", "inProgress", "failed"]);

/**
 * Whether the answer to a press no longer says anything true: everything posted,
 * the batch was replaced (which "this opening was replaced" itself outlives,
 * until the new batch needs a recovery of its own), or a later change ended the wait.
 */
export function isOver(sent: PartSent, cutover: BooksCutover): boolean {
  if (cutover.status === "posted") return true;
  const replaced = sent.batchId !== cutover.latestBatchId;
  if (sent.answer.kind === "stillFailing") return replaced && recoveryOf(cutover) !== null;
  if (replaced) return true;
  if (!MAY_WAIT.has(sent.answer.kind) && !sent.earlierUnknown) return false;
  const recovery = recoveryOf(cutover);
  return (
    recovery !== null &&
    recovery.lastChangedAt !== sent.lastChangedAt &&
    (recovery.blockedBy !== "parts_waiting" ||
      recovery.failedParts.some((p) => p.workItemRef === sent.workItemRef))
  );
}

const PART_NOTICES: Record<
  PartAnswer["kind"],
  { variant: "success" | "info" | "warning" | "danger"; key: MessageKey }
> = {
  queued: { variant: "info", key: "booksCutover.part.queued" },
  unchanged: { variant: "info", key: "booksCutover.part.unchanged" },
  stillFailing: { variant: "warning", key: "booksCutover.part.stillFailing" },
  unavailable: { variant: "warning", key: "booksCutover.part.unavailable" },
  sessionExpired: { variant: "danger", key: "booksCutover.sessionExpired" },
  inProgress: { variant: "warning", key: "booksCutover.part.unknown" },
  rateLimited: { variant: "warning", key: "booksCutover.part.rateLimited" },
  rejected: { variant: "danger", key: "booksCutover.part.rejected" },
  failed: { variant: "warning", key: "booksCutover.part.unknown" },
};

const ALL_KEYS: Partial<Record<PartAnswer["kind"], MessageKey>> = {
  queued: "booksCutover.parts.queued",
  unchanged: "booksCutover.parts.unchanged",
  stillFailing: "booksCutover.parts.stillFailing",
  unavailable: "booksCutover.parts.unavailable",
  inProgress: "booksCutover.parts.unknown",
  rateLimited: "booksCutover.parts.rateLimited",
  rejected: "booksCutover.parts.rejected",
  failed: "booksCutover.parts.unknown",
};

export function partNotice({ answer, workItemRef }: Pick<PartSent, "answer" | "workItemRef">) {
  const notice = PART_NOTICES[answer.kind];
  if (workItemRef !== null) return notice;
  return { variant: notice.variant, key: ALL_KEYS[answer.kind] ?? notice.key };
}

/** Whether to add that an earlier send may have worked: not beside an answer that says so itself. */
export function showsEarlierDoubt(answer: { kind: string }, earlierUnknown?: boolean): boolean {
  return earlierUnknown === true && !leavesDoubt(answer);
}

// --- The lines a replacement may not change ------------------------------------------------

/** `error.details` of `opening_posted_part_changed`; undefined when it is not the contract's shape. */
export function postedPartDetailsOf(error: unknown): OpeningPostedPartDetails | undefined {
  const details = (errorBodyOf(error) as { details?: unknown } | undefined)?.details;
  if (typeof details !== "object" || details === null) return undefined;
  const d = details as Partial<OpeningPostedPartDetails>;
  return typeof d.cutoverDate === "string" && Array.isArray(d.changedLines)
    ? (d as OpeningPostedPartDetails)
    : undefined;
}
