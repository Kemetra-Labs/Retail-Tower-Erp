/**
 * RT-1704 pure helpers for the tenant's books cutover. No React, no fetch.
 * Every rule stays in Backend-Core; these helpers mirror the contract's roles
 * so the Console does not offer what the API refuses, and turn the server's
 * answers into the states the screen shows.
 *
 * RT-399: helpers return catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import { errorCodeStringOf, requestIdStringOf } from "@/lib/backend-envelope";
import type {
  BooksCutover,
  BooksCutoverStatus,
  OpeningPostedPartDetails,
  OpeningPreconditionDetails,
} from "@/lib/books-cutover-queries";
import { readBytes } from "@/lib/read-file";
import { type CommonWriteAnswer, commonWriteAnswer, keepsWriteKey } from "@/lib/write-answer";
import { postedPartDetailsOf } from "./openingRecovery";
import { preconditionDetailsOf } from "./openingWait";

// --- Roles ----------------------------------------------------------------------

const READ_ROLES = ["owner", "tenant_admin"] as const;

/** `manage`: the owner, who submits. `view`: a tenant_admin, read only. */
export type BooksCutoverView = "manage" | "view";

export function booksCutoverViewFor(role: string | null | undefined): BooksCutoverView | undefined {
  if (role === "owner") return "manage";
  return (READ_ROLES as readonly string[]).includes(role ?? "") ? "view" : undefined;
}

/** The nav gate: the same two roles (the server still decides, lab tenants only). */
export function canReadBooksCutover(role: string | null | undefined): boolean {
  return booksCutoverViewFor(role) !== undefined;
}

// --- Read ---------------------------------------------------------------------------

export type BooksCutoverRead =
  | { kind: "ok"; cutover: BooksCutover }
  | { kind: "unavailable" }
  | { kind: "error"; status: number; requestId?: string };

function isCutover(data: unknown): data is BooksCutover {
  if (typeof data !== "object" || data === null) return false;
  const d = data as { status?: unknown; stores?: unknown; preCutoverSalesCount?: unknown };
  return (
    typeof d.status === "string" &&
    Array.isArray(d.stores) &&
    typeof d.preCutoverSalesCount === "number"
  );
}

export function classifyRead(res: {
  status: number;
  data?: unknown;
  error?: unknown;
}): BooksCutoverRead {
  if (res.status === 200 && isCutover(res.data)) return { kind: "ok", cutover: res.data };
  // The 404 is also every tenant outside the deployment's lab allowlist.
  if (res.status === 404) return { kind: "unavailable" };
  // A 200 that is not the contract's shape is a failed read (status 0), never "not started".
  const status = res.status === 200 ? 0 : res.status;
  return { kind: "error", status, requestId: requestIdStringOf(res.error) };
}

const STATUS_KEYS: Record<BooksCutoverStatus, MessageKey> = {
  not_started: "booksCutover.status.not_started",
  submitted: "booksCutover.status.submitted",
  posting: "booksCutover.status.posting",
  posted: "booksCutover.status.posted",
  failed: "booksCutover.status.failed",
};

/** The status's plain-words label; a status outside the contract has none. */
export function statusKey(status: string): MessageKey | undefined {
  return Object.hasOwn(STATUS_KEYS, status) ? STATUS_KEYS[status as BooksCutoverStatus] : undefined;
}

const STORE_KEYS: Record<string, MessageKey> = {
  waiting: "booksCutover.store.waiting",
  posting: "booksCutover.store.posting",
  posted: "booksCutover.store.posted",
  failed: "booksCutover.store.failed",
};

export function storeStatusKey(status: string): MessageKey | undefined {
  return Object.hasOwn(STORE_KEYS, status) ? STORE_KEYS[status] : undefined;
}

/**
 * Whether the owner's form is open: no batch yet, or the latest one failed (a
 * failed batch is replaced by naming it, once `recovery.blockedBy` is null).
 * Submitted, posting and posted batches are corrected by the accountant in
 * ERPNext, never by a second batch.
 */
export function canSubmit(cutover: BooksCutover): boolean {
  return cutover.status === "not_started" || cutover.status === "failed";
}

// --- Write --------------------------------------------------------------------------

const UNPROCESSABLE_KEYS: Record<string, MessageKey> = {
  opening_batch_unbalanced: "booksCutover.submit.unbalanced",
  opening_product_unmapped: "booksCutover.submit.productUnmapped",
  opening_store_unmapped: "booksCutover.submit.storeUnmapped",
  opening_connector_not_ready: "booksCutover.submit.connectorNotReady",
  opening_item_repeated: "booksCutover.submit.itemRepeated",
};

/**
 * What a submit came back as. `changed`, `alreadyPosted`, `notYet` and
 * `postedPartChanged` and `preconditionsUnmet` (409) and `unprocessable` (422) wrote nothing; the read is fetched again.
 * `inProgress` (425), `rateLimited` (429) and `failed` (no answer, a 5xx) may
 * be retried with the same key, so the server replays instead of writing twice.
 */
export type SubmitOutcome =
  | { kind: "saved"; cutover: BooksCutover }
  | { kind: "changed"; requestId?: string }
  | { kind: "alreadyPosted"; requestId?: string }
  | { kind: "notYet"; key: MessageKey; requestId?: string }
  | { kind: "postedPartChanged"; details?: OpeningPostedPartDetails; requestId?: string }
  | { kind: "preconditionsUnmet"; details?: OpeningPreconditionDetails; requestId?: string }
  | { kind: "unprocessable"; key: MessageKey; requestId?: string }
  | { kind: "ownerRequired"; requestId?: string }
  | { kind: "forbidden"; requestId?: string }
  | CommonWriteAnswer;

/** An outcome, and whether an earlier send for the same batch may have been recorded all the same. */
export type SettledSubmit = SubmitOutcome & { earlierUnknown?: boolean };

const NOT_YET_KEYS: Record<string, MessageKey> = {
  opening_look_needed: "booksCutover.submit.lookNeeded",
  opening_documents_unsettled: "booksCutover.submit.documentsUnsettled",
  books_start_mismatch: "booksCutover.submit.startMismatch",
};

function classifyRefusal(
  status: number,
  code: string | undefined,
  requestId: string | undefined,
  error: unknown,
) {
  if (status === 409 && code === "books_cutover_changed_concurrently") {
    return { kind: "changed", requestId } as const;
  }
  if (status === 409 && code === "books_cutover_already_posted") {
    return { kind: "alreadyPosted", requestId } as const;
  }
  if (status === 409 && code === "opening_posted_part_changed") {
    return { kind: "postedPartChanged", details: postedPartDetailsOf(error), requestId } as const;
  }
  if (status === 409 && code === "opening_preconditions_unmet") {
    return {
      kind: "preconditionsUnmet",
      details: preconditionDetailsOf(error),
      requestId,
    } as const;
  }
  if (status === 409 && code !== undefined && Object.hasOwn(NOT_YET_KEYS, code)) {
    return { kind: "notYet", key: NOT_YET_KEYS[code] as MessageKey, requestId } as const;
  }
  if (status === 422 && code !== undefined && Object.hasOwn(UNPROCESSABLE_KEYS, code)) {
    return {
      kind: "unprocessable",
      key: UNPROCESSABLE_KEYS[code] as MessageKey,
      requestId,
    } as const;
  }
  if (status === 403 && code === "owner_required")
    return { kind: "ownerRequired", requestId } as const;
  if (status === 403) return { kind: "forbidden", requestId } as const;
  return undefined;
}

export function classifySubmit(res: {
  status: number;
  data?: unknown;
  error?: unknown;
  retryAfter?: number;
}): SubmitOutcome {
  const requestId = requestIdStringOf(res.error);
  const code = errorCodeStringOf(res.error);
  if (res.status === 201 && isCutover(res.data)) return { kind: "saved", cutover: res.data };
  return (
    classifyRefusal(res.status, code, requestId, res.error) ??
    commonWriteAnswer(res, code, requestId)
  );
}

/** Whether a retry of the same batch must reuse the key (the first attempt may have landed). */
export const keepsKey: (outcome: SubmitOutcome) => boolean = keepsWriteKey;

// --- Accountant sign-off --------------------------------------------------------------

export const NAME_MAX = 140;

/** The SHA-256 of the signed file, as the contract's 64 lower-case hex characters. */
export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await readBytes(file));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Today in the tenant's local calendar as `YYYY-MM-DD` (the server refuses a future cutover). */
export function todayIso(now: Date = new Date()): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}
