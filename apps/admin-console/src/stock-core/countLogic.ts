/**
 * RT-1425 pure helpers for the Count Session screens (RT-1419 contract). No
 * React, no fetch.
 *
 * Truth rules: the server decides every rule (state moves, the approver
 * separation, who may self-approve, which lines can post). The console only
 * hides what the contract already refuses, shows each typed refusal by its
 * machine code, and never invents a field the contract does not serve: ERP
 * status is the session `state` (`posting`, `confirmed`, `needs_attention`),
 * nothing per chunk and nothing from ERPNext.
 *
 * RT-399: helpers return catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import type {
  CountCutBarrierDetails,
  CountObservationInput,
  CountSession,
  CountSessionState,
  CountSessionsReadinessBoundary,
  CountTimezoneDetails,
  CountVarianceFlag,
  CountVarianceLine,
  InventoryStatus,
} from "@/lib/count-session-queries";
import { isZeroQuantity } from "@/lib/reorderSuggestionsLogic";
import { errorCodeOf, errorRequestIdOf } from "@/lib/write-outcome";
import { unmetOf } from "./activationDetails";

function keyOf(map: Record<string, MessageKey>, code: string, fallback: MessageKey): MessageKey {
  return Object.hasOwn(map, code) ? map[code] : fallback;
}

// --- States, flags, refusals ------------------------------------------------

const STATE_KEYS: Record<CountSessionState, MessageKey> = {
  open: "counts.state.open",
  cut_taken: "counts.state.cut_taken",
  submitted: "counts.state.submitted",
  approved: "counts.state.approved",
  posting: "counts.state.posting",
  confirmed: "counts.state.confirmed",
  needs_attention: "counts.state.needs_attention",
  closed: "counts.state.closed",
  cancelled: "counts.state.cancelled",
};

export function countStateKey(state: string): MessageKey {
  return keyOf(STATE_KEYS, state, "counts.value.unknown");
}

/** Badge tone per state: only a state that needs a person is loud (UX-10.29). */
export function countStateTone(state: string): string {
  if (state === "needs_attention") return "badge--danger";
  if (state === "posting" || state === "submitted") return "badge--warning";
  if (state === "confirmed" || state === "approved") return "badge--success";
  return "";
}

/** The states after approval, whose status is the ERP result (server-set only). */
const ERP_STATES: readonly CountSessionState[] = ["posting", "confirmed", "needs_attention"];

export function isErpState(state: string): boolean {
  return (ERP_STATES as readonly string[]).includes(state);
}

/** RTV-70: ERPNext's time zone changed after the approval, so the shop has to count again. */
export function isRefusedForZone(session: Pick<CountSession, "postingRefusal">): boolean {
  return session.postingRefusal?.code === "site_timezone_changed";
}

/** A session list's status filter, in the order a session moves through them. */
export const FILTER_STATES: readonly CountSessionState[] = [
  "open",
  "cut_taken",
  "submitted",
  "approved",
  "posting",
  "confirmed",
  "needs_attention",
  "closed",
  "cancelled",
];

/** Count only after the Count Cut (RTV-37): the server refuses a count saved before it. */
export function canCapture(state: string): boolean {
  return state === "cut_taken";
}

/** Before approval a session can still be cancelled (409 from the server otherwise). */
export function canCancel(state: string): boolean {
  return state === "open" || state === "cut_taken" || state === "submitted";
}

/** Variance lines exist from `submitted` on; before that the server answers 409. */
export function hasReview(state: string): boolean {
  return state !== "open" && state !== "cut_taken" && state !== "cancelled";
}

const FLAG_KEYS: Record<CountVarianceFlag, MessageKey> = {
  divergence: "counts.flag.divergence",
  stale_snapshot: "counts.flag.stale_snapshot",
  pending: "counts.flag.pending",
  unmapped: "counts.flag.unmapped",
  uom_mismatch: "counts.flag.uom_mismatch",
};

export function flagKey(flag: string): MessageKey {
  return keyOf(FLAG_KEYS, flag, "counts.value.unknown");
}

const REFUSAL_KEYS: Record<string, MessageKey> = {
  count_up_without_valuation_history: "counts.refusal.count_up_without_valuation_history",
  count_line_unmapped: "counts.refusal.count_line_unmapped",
  count_line_uom_mismatch: "counts.refusal.count_line_uom_mismatch",
  count_line_movement_unclear: "counts.refusal.count_line_movement_unclear",
};

/** `recountable`: the session is in review, so "count it again" is still possible in it. */
export function refusalKey(code: string, recountable: boolean): MessageKey {
  if (code === "count_line_movement_unclear" && !recountable)
    return "counts.refusal.count_line_movement_unclear.closed";
  return keyOf(REFUSAL_KEYS, code, "counts.value.unknown");
}

export function assessmentKey(code: string): MessageKey {
  return code === "understated" ? "counts.late.understated" : "counts.late.overstated";
}

// --- Approval ---------------------------------------------------------------

/** True when the session was approved under the audited small-merchant exception. */
export function isSelfApproved(session: Pick<CountSession, "approval">): boolean {
  return session.approval?.selfApproved === true;
}

/** The viewer took part in the count (a counter or the submitter): advisory only. */
export function tookPart(
  session: Pick<CountSession, "counterIds" | "submittedBy">,
  userId: string | null | undefined,
): boolean {
  if (!userId) return false;
  return session.submittedBy === userId || session.counterIds.includes(userId);
}

/** A line that needs the reviewer's explicit acknowledgement before approval. */
export function needsAcknowledgement(line: CountVarianceLine): boolean {
  return line.acknowledgementRequired && line.refusal === null;
}

/** A line that cannot post: the rest of the session proceeds without it. */
export function isRefusedLine(line: CountVarianceLine): boolean {
  return line.refusal !== null;
}

/** product id -> the `lineVersion` the reviewer acknowledged. */
export type Acknowledged = Readonly<Record<string, string>>;

/** An acknowledgement counts only for the exact line version it was given for. */
export function isAcknowledged(line: CountVarianceLine, acked: Acknowledged): boolean {
  return acked[line.productId] === line.lineVersion;
}

export function pendingAcknowledgements(
  lines: readonly CountVarianceLine[],
  acked: Acknowledged,
): CountVarianceLine[] {
  return lines.filter((l) => needsAcknowledgement(l) && !isAcknowledged(l, acked));
}

/** Approve is possible once every page is loaded and every flagged line is acknowledged. */
export function canApprove(
  lines: readonly CountVarianceLine[],
  complete: boolean,
  acked: Acknowledged,
): boolean {
  return complete && lines.length > 0 && pendingAcknowledgements(lines, acked).length === 0;
}

/** The strict approve command: one acknowledgement per flagged line, with its version. */
export function buildApproveCommand(lines: readonly CountVarianceLine[], acked: Acknowledged) {
  return {
    acknowledgements: lines
      .filter((l) => needsAcknowledgement(l) && isAcknowledged(l, acked))
      .map((l) => ({ productId: l.productId, lineVersion: l.lineVersion })),
  };
}

// --- Capture validation -------------------------------------------------------

/** Contract `NonNegativeDecimalQuantity`: unsigned, <= 15 integer and <= 4 fraction digits. */
const QUANTITY = /^[0-9]{1,15}(\.[0-9]{1,4})?$/;
const UNIT_MAX = 32;
export const REASON_MAX = 500;

/** The inventory statuses a counter can count in; holds belong to the tracking workflow. */
export const COUNT_STATUSES = [
  "sellable",
  "return_inspection",
  "damaged",
  "expired",
] as const satisfies readonly InventoryStatus[];

export interface ObservationDraft {
  productId: string;
  locationId: string;
  inventoryStatus: string;
  /** Exactly as typed; never parsed as a number. */
  quantity: string;
  unit: string;
}

export type ObservationErrors = Partial<
  Record<"product" | "location" | "quantity" | "unit", MessageKey>
>;

export function validateObservation(draft: ObservationDraft): ObservationErrors {
  const errors: ObservationErrors = {};
  if (!draft.productId) errors.product = "counts.capture.error.product";
  if (!draft.locationId) errors.location = "counts.capture.error.location";
  if (!QUANTITY.test(draft.quantity.trim())) errors.quantity = "counts.capture.error.quantity";
  const unit = draft.unit.trim();
  if (!unit || unit.length > UNIT_MAX) errors.unit = "counts.capture.error.unit";
  return errors;
}

/** The strict observation: store, tenant and actor are server-side and never sent. */
export function buildObservation(draft: ObservationDraft): CountObservationInput {
  return {
    productId: draft.productId,
    locationId: draft.locationId,
    inventoryStatus: draft.inventoryStatus as InventoryStatus,
    countedQuantity: draft.quantity.trim(),
    stockingUnit: draft.unit.trim(),
  };
}

/** One observation as echoed by the server, at one position of a product. */
export interface PositionObservation {
  productId: string;
  locationId: string;
  inventoryStatus: string;
}

const positionOf = (o: PositionObservation) =>
  `${o.productId}|${o.locationId}|${o.inventoryStatus}`;

/**
 * A later observation of a position replaces the earlier one (the contract's rule), so
 * recounting a position never shows a second row: the new entry takes the old one's place.
 */
export function mergeObservations<T extends PositionObservation>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const latest = new Map(incoming.map((o) => [positionOf(o), o]));
  const kept = current.map((o) => latest.get(positionOf(o)) ?? o);
  const known = new Set(current.map(positionOf));
  return [...kept, ...[...latest.values()].filter((o) => !known.has(positionOf(o)))];
}

// --- Write outcome ------------------------------------------------------------

const CONFLICT_KEYS: Record<string, MessageKey> = {
  count_session_not_in_state: "counts.error.notInState",
  count_tracked_product_refused: "counts.error.trackedRefused",
  count_scope_in_use: "counts.error.scopeInUse",
  count_cut_barrier_not_met: "counts.error.cutBlocked",
  count_timezone_not_ready: "counts.error.timezoneNotReady",
  count_approver_conflict: "counts.error.approverConflict",
  count_flagged_line_not_acknowledged: "counts.error.notAcknowledged",
  count_line_version_stale: "counts.error.lineStale",
  idempotency_key_conflict: "counts.error.keyConflict",
  count_self_approval_owner_only: "counts.error.ownerOnly",
  count_sessions_readiness_unmet: "counts.error.readinessUnmet",
  count_sessions_open: "counts.error.sessionsOpen",
  count_sessions_active: "counts.error.legacyBlocked",
};

const BOUNDARY_KEYS: Record<string, MessageKey> = {
  no_live_store: "counts.boundary.no_live_store",
  store_warehouse_unmapped: "counts.boundary.store_warehouse_unmapped",
  store_barrier_unprovable: "counts.boundary.store_barrier_unprovable",
  connector_not_seen: "counts.boundary.connector_not_seen",
  connector_version_unlisted: "counts.boundary.connector_version_unlisted",
  erp_back_dated_role_unverified: "counts.boundary.erp_back_dated_role_unverified",
  erp_timezone_unreported: "counts.boundary.erp_timezone_unreported",
  erp_timezone_unrecognised: "counts.boundary.erp_timezone_unrecognised",
  store_timezone_mismatch: "counts.boundary.store_timezone_mismatch",
};

/** The catalog message of one activation readiness boundary (the server's words are never shown). */
export function boundaryKey(code: string): MessageKey {
  return keyOf(BOUNDARY_KEYS, code, "counts.value.unknown");
}

const DEVICE_REASON_KEYS: Record<string, MessageKey> = {
  no_heartbeat: "counts.cut.device.no_heartbeat",
  stale_heartbeat: "counts.cut.device.stale_heartbeat",
  queue_unknown: "counts.cut.device.queue_unknown",
  queue_pending: "counts.cut.device.queue_pending",
};

export function deviceReasonKey(reason: string): MessageKey {
  return keyOf(DEVICE_REASON_KEYS, reason, "counts.value.unknown");
}

/** A blocking till may have a refused sale open in the sale quarantine (RTV-33 reuses this reason). */
export function mayHoldRefusedSale(devices: readonly { reason: string }[]): boolean {
  return devices.some((d) => d.reason === "queue_pending");
}

/** Who may open, record or close a refused sale: the sale sync-ops roles. */
const REFUSED_SALES_ROLES: readonly string[] = ["owner", "tenant_admin"];

export function canOpenRefusedSales(role: string | null | undefined): boolean {
  return REFUSED_SALES_ROLES.includes(role ?? "");
}

export function warehouseReasonKey(reason: string): MessageKey {
  return reason === "import_not_past_cut"
    ? "counts.cut.warehouse.import_not_past_cut"
    : "counts.value.unknown";
}

/** The submit blockers of a 409 `count_cut_barrier_not_met`, only when they are well formed. */
function barrierDetailsOf(error: unknown): CountCutBarrierDetails | undefined {
  const details = (error as { error?: { details?: Partial<CountCutBarrierDetails> } } | undefined)
    ?.error?.details;
  if (!details || !Array.isArray(details.devices) || !Array.isArray(details.warehouses)) {
    return undefined;
  }
  return { devices: details.devices, warehouses: details.warehouses };
}

/** Why the time zones refuse a cut or an approval (409 `count_timezone_not_ready`), only when well formed. */
function timezoneDetailsOf(error: unknown): CountTimezoneDetails | undefined {
  const details = (error as { error?: { details?: Partial<CountTimezoneDetails> } } | undefined)
    ?.error?.details;
  if (typeof details?.reason !== "string" || typeof details.storeTimezone !== "string") {
    return undefined;
  }
  const { reason, storeTimezone, siteTimezone = null, retryAt = null } = details;
  return { reason, storeTimezone, siteTimezone, retryAt };
}

export type CountOutcome<D = unknown> =
  | { kind: "ok"; data: D | undefined }
  /** The request got no response: whether it was applied is unknown. */
  | { kind: "failed" }
  | {
      kind: "rejected";
      status: number;
      /** The catalog message for the status or typed 409 code. */
      messageKey: MessageKey;
      /** The server's machine code, shown beside the message. */
      code?: string;
      /** The submit blockers (devices and warehouses), when the server named them. */
      blockers?: CountCutBarrierDetails;
      /** Why the time zones refuse it, when the server named the reason (RTV-44). */
      zones?: CountTimezoneDetails;
      /** The activation boundaries that do not hold, when the server named them. */
      unmet?: CountSessionsReadinessBoundary[];
      requestId?: string;
      retryAfter?: number;
    };

const STATUS_KEYS: Record<number, MessageKey> = {
  400: "counts.error.validation",
  401: "counts.error.session",
  403: "counts.error.forbidden",
  404: "counts.error.notFound",
  429: "counts.error.rateLimited",
};

export function classifyCountResult<D>(result: {
  status: number;
  data?: D;
  error?: unknown;
  retryAfter?: number;
}): CountOutcome<D> {
  if (result.status === 200 || result.status === 201) return { kind: "ok", data: result.data };
  const code = errorCodeOf(result.error);
  const typed = (result.status === 409 || result.status === 403) && code;
  const messageKey = typed
    ? keyOf(
        CONFLICT_KEYS,
        code,
        result.status === 409 ? "counts.error.conflict" : "counts.error.forbidden",
      )
    : (STATUS_KEYS[result.status] ?? "counts.error.generic");
  return {
    kind: "rejected",
    status: result.status,
    messageKey,
    code,
    blockers: code === "count_cut_barrier_not_met" ? barrierDetailsOf(result.error) : undefined,
    zones: code === "count_timezone_not_ready" ? timezoneDetailsOf(result.error) : undefined,
    unmet: code === "count_sessions_readiness_unmet" ? unmetOf(result.error) : undefined,
    requestId: errorRequestIdOf(result.error),
    retryAfter: result.retryAfter,
  };
}

/** A line the approval refused as changed since review: the lines must be re-read. */
export function isStaleLine(outcome: CountOutcome): boolean {
  return outcome.kind === "rejected" && outcome.code === "count_line_version_stale";
}

/**
 * The attempt reached a terminal answer, so the next one is a new action with a new
 * key. A lost answer, a 425 (the first request is still being processed), a 429 and a 5xx keep
 * the key so the retry replays the same write.
 */
export function settlesAttempt(outcome: CountOutcome): boolean {
  if (outcome.kind === "ok") return true;
  if (outcome.kind === "failed") return false;
  const { status } = outcome;
  return status >= 400 && status < 500 && status !== 425 && status !== 429;
}

/** RTV-41: what a review line says about ERPNext beside its variance; null when there is nothing to add. */
export type ErpChangeNotice =
  | { kind: "up" | "down"; quantity: string; agrees: boolean }
  | { kind: "unchanged" }
  | { kind: "unknown" }
  | { kind: "no-net-change" };

/**
 * The server's `erpChange`, turned into words to show. A quantity the server cannot know is always said, also when the
 * count only differs from Retail Tower: ERPNext may then move by something else, even the other way. Nothing for a line
 * the variance already tells in full, or from an API that does not send the field. Only the quantity's sign is read.
 */
export function erpChangeNotice(
  line: Pick<CountVarianceLine, "erpChange" | "varianceQuantity">,
): ErpChangeNotice | null {
  const change = line.erpChange;
  if (!change) return null;
  const { quantity, reasons } = change;
  if (quantity === null) return { kind: "unknown" };
  const agrees = isZeroQuantity(line.varianceQuantity);
  if (isZeroQuantity(quantity)) return agrees ? { kind: "no-net-change" } : { kind: "unchanged" };
  // Equal to the variance (both at the server's scale): the variance column already says it.
  if (reasons.every((r) => r === "variance") || quantity === line.varianceQuantity) return null;
  const down = quantity.startsWith("-");
  return { kind: down ? "down" : "up", quantity: down ? quantity.slice(1) : quantity, agrees };
}

/** The lines whose approval changes ERPNext's stock by something other than the variance, or may do. */
export function linesChangingErp(lines: readonly CountVarianceLine[]): number {
  return lines.filter((line) => {
    const kind = erpChangeNotice(line)?.kind;
    return kind === "up" || kind === "down" || kind === "unknown";
  }).length;
}

/** The catalog key of a notice. The `up` and `down` texts take the quantity as `{n}`. */
export function erpChangeKey(notice: ErpChangeNotice): MessageKey {
  switch (notice.kind) {
    case "up":
      return notice.agrees ? "counts.erpChange.agreesUp" : "counts.erpChange.up";
    case "down":
      return notice.agrees ? "counts.erpChange.agreesDown" : "counts.erpChange.down";
    case "unchanged":
      return "counts.erpChange.unchanged";
    case "unknown":
      return "counts.erpChange.unknown";
    case "no-net-change":
      return "counts.erpChange.noNetChange";
  }
}
