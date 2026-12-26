/**
 * What the operator sees after `repairPosting` (RT-1072, RT-977 §5, §7). Shared by the sale
 * detail's banner and a refused purchase document (RTV-79).
 */
import type { MessageKey } from "@/i18n";
import { errorBodyOf } from "@/lib/backend-envelope";
import type { PostingRepairResult, RecordedRepair } from "@/lib/erp-posting-repair-queries";

// --- Repair outcome --------------------------------------------------------------

type PostingRepairOutcomeKind =
  | "eligible-again"
  | "still-failing"
  | "already-posted"
  | "already-sent"
  | "not-found"
  | "key-conflict"
  | "origin-rejected"
  | "forbidden"
  | "session"
  | "rejected"
  | "rate-limited"
  | "in-progress"
  | "unconfirmed";

export interface PostingRepairOutcome {
  kind: PostingRepairOutcomeKind;
  messageKey: MessageKey;
  variant: "success" | "info" | "warning" | "danger";
  /** `resolvedDocumentRef` of an already-posted row. */
  documentRef?: string;
  requestId?: string;
  retryAfter?: number;
}

type Refusal = Pick<PostingRepairOutcome, "kind" | "messageKey" | "variant">;

const REFUSALS: Record<string, Refusal> = {
  "400": { kind: "rejected", messageKey: "postingRepair.outcome.rejected", variant: "danger" },
  "401": { kind: "session", messageKey: "postingRepair.outcome.session", variant: "danger" },
  "403": { kind: "forbidden", messageKey: "postingRepair.outcome.forbidden", variant: "danger" },
  "403:origin_rejected": {
    kind: "origin-rejected",
    messageKey: "postingRepair.outcome.originRejected",
    variant: "danger",
  },
  "404": { kind: "not-found", messageKey: "postingRepair.outcome.notFound", variant: "danger" },
  "409": {
    kind: "key-conflict",
    messageKey: "postingRepair.outcome.keyConflict",
    variant: "warning",
  },
  "425": {
    kind: "in-progress",
    messageKey: "postingRepair.outcome.unconfirmed",
    variant: "warning",
  },
};

/** Anything unlisted (a 5xx, no response) may have been applied: never "failed". */
const UNCONFIRMED: Refusal = {
  kind: "unconfirmed",
  messageKey: "postingRepair.outcome.unconfirmed",
  variant: "warning",
};

/**
 * The server's recorded outcome, keyed on `RecordedRepair.outcome` (and
 * `resolvedDocumentRef`), never on 200 vs 201: a replay returns the original
 * status (RT-977 §5).
 */
function recordedOutcome(repair: RecordedRepair): PostingRepairOutcome | null {
  switch (repair.outcome) {
    case "eligible_again":
      return {
        kind: "eligible-again",
        messageKey: "postingRepair.outcome.eligibleAgain",
        variant: "success",
      };
    case "still_failing":
      return {
        kind: "still-failing",
        messageKey: "postingRepair.outcome.stillFailing",
        variant: "warning",
      };
    case "no_op_echo":
      return repair.resolvedDocumentRef
        ? {
            kind: "already-posted",
            messageKey: "postingRepair.outcome.alreadyPosted",
            variant: "info",
            documentRef: repair.resolvedDocumentRef,
          }
        : {
            kind: "already-sent",
            messageKey: "postingRepair.outcome.alreadySent",
            variant: "info",
          };
    default:
      return null;
  }
}

/** Maps the server's answer to what the operator sees. Nothing here retries. */
export function classifyPostingRepair(result: PostingRepairResult): PostingRepairOutcome {
  if ((result.status === 200 || result.status === 201) && result.data) {
    const recorded = recordedOutcome(result.data);
    if (recorded) return recorded;
    return UNCONFIRMED;
  }
  const { code, request_id: requestId } = errorBodyOf(result.error) ?? {};
  if (result.status === 429) {
    return {
      kind: "rate-limited",
      messageKey: "postingRepair.outcome.rateLimited",
      variant: "warning",
      requestId,
      retryAfter: result.retryAfter,
    };
  }
  const refusal =
    REFUSALS[`${result.status}:${code}`] ?? REFUSALS[String(result.status)] ?? UNCONFIRMED;
  return { ...refusal, requestId, retryAfter: result.retryAfter };
}

/**
 * Whether the next send may reuse the same Idempotency-Key: only to retry the
 * same confirmation after a transport failure, a 5xx, a 429 or a 425, so a
 * replay returns the stored outcome instead of asking twice. Any answered
 * outcome ends the key; a new confirmation mints a new one (RT-977 §5).
 */
export function keepsPostingKey(outcome: PostingRepairOutcome): boolean {
  return (
    outcome.kind === "unconfirmed" ||
    outcome.kind === "rate-limited" ||
    outcome.kind === "in-progress"
  );
}
