/**
 * RTV-30 pure rules of the write-off screens: the record form's draft and checks, what a request
 * lets this person do next, and which way out a one-person shop has. No React, no fetch. The server
 * decides who may approve (`callerMayApprove`, `callerRefusal`, `blocks`); nothing here re-derives
 * it, except the advice text of `onePersonWay`.
 */
import { compareCodeUnits } from "@/lib/compare";
import type { InventoryStatus } from "@/lib/inventory-queries";
import { checkQuantity, normalizeDigits } from "@/lib/purchasingLogic";
import { trimQuantity } from "@/lib/quantity";
import type {
  CreateWriteOffRequestCommand,
  CreateWriteOffRequestLine,
  WriteOffRequest,
  WriteOffRequestLine,
  WriteOffRequestState,
} from "@/lib/write-off-queries";

export const WRITE_OFF_PATH = "/next/stock/writeoffs";

export const requestPath = (storeId: string, requestId: string): string =>
  `${WRITE_OFF_PATH}/${storeId}/${requestId}`;

export const NEW_PANEL = "writeoff-new";

/** The list's states, waiting first. */
export const LIST_STATES: readonly WriteOffRequestState[] = [
  "pending",
  "expired",
  "recorded",
  "approved",
  "rejected",
  "cancelled",
];

export const listStateOf = (value: string | null): WriteOffRequestState =>
  (LIST_STATES as readonly string[]).includes(value ?? "")
    ? (value as WriteOffRequestState)
    : "pending";

export const STATUSES: readonly InventoryStatus[] = [
  "sellable",
  "return_inspection",
  "quality_hold",
  "damaged",
  "expired",
  "recall_hold",
];

export const REASON_MAX = 500;
export const MAX_LINES = 100;
const MAX_AGE_DAYS = 365;

/** Roles of the store that may approve; anybody else (platform staff) records and reads. */
export const isApproverRole = (role: string | null | undefined): boolean =>
  role === "owner" || role === "tenant_admin" || role === "store_manager";

export const isOwnerOrAdmin = (role: string | null | undefined): boolean =>
  role === "owner" || role === "tenant_admin";

// --- The record form ----------------------------------------------------------------

export type LineKind = "event" | "counted_shortage";

/** A write-off's own line; a return's and a short close's lines have nothing to edit or copy. */
export const isWriteOffLine = (kind: WriteOffRequestLine["kind"]): kind is LineKind =>
  kind === "event" || kind === "counted_shortage";

export interface WriteOffLineDraft {
  id: number;
  productId: string;
  name: string;
  trackingMode: "none" | "batch";
  identityId: string | null;
  /** The code of a batch the form arrived with; never sent. */
  identityCode?: string;
  quantity: string;
  status: InventoryStatus;
  /** Empty means the store's primary location (the field is left out). */
  locationId: string;
  kind: LineKind;
  /** Null: the form's reason applies. */
  reason: string | null;
  /** `datetime-local` value; null: the form's time applies. */
  at: string | null;
  /** The exact instant of a copied line, kept while `at` still shows it. */
  atIso?: string;
}

export interface WriteOffDraft {
  storeId: string;
  note: string;
  reason: string;
  at: string;
  lines: WriteOffLineDraft[];
  nextId: number;
  /** An expired request this one sends again. */
  replaces: string | null;
}

export const EMPTY_DRAFT: WriteOffDraft = {
  storeId: "",
  note: "",
  reason: "",
  at: "",
  lines: [],
  nextId: 1,
  replaces: null,
};

const pad = (n: number): string => String(n).padStart(2, "0");

/** A line as it is first added: nothing typed yet. */
export function newLine(
  id: number,
  product: Readonly<{ productId: string; name: string }>,
  trackingMode: WriteOffLineDraft["trackingMode"],
): WriteOffLineDraft {
  return {
    id,
    productId: product.productId,
    name: product.name,
    trackingMode,
    identityId: null,
    quantity: "",
    status: "sellable",
    locationId: "",
    kind: "event",
    reason: null,
    at: null,
  };
}

/** An instant as the device's own `datetime-local` value, to the minute. */
export function localInput(date: Date): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The line's time as sent: the copied instant while unchanged, else what was typed. */
function instantOf(line: WriteOffLineDraft, common: string): string | null {
  const local = line.at ?? common;
  if (line.atIso && local === localInput(new Date(line.atIso))) return line.atIso;
  const date = new Date(local);
  return local && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

type FormError = "required" | "tooLong";
type TimeError = "required" | "future" | "tooOld";
type QuantityError = "required" | "invalid";

export interface LineErrors {
  quantity?: QuantityError;
  unit?: boolean;
  identity?: boolean;
  reason?: FormError;
  at?: TimeError;
  duplicate?: boolean;
}

export interface DraftErrors {
  store?: boolean;
  lines?: "none" | "tooMany";
  note?: FormError;
  perLine: Record<number, LineErrors>;
}

export const hasErrors = (e: DraftErrors): boolean =>
  Boolean(e.store || e.lines || e.note || Object.keys(e.perLine).length > 0);

function timeError(iso: string | null, now: number): TimeError | undefined {
  if (!iso) return "required";
  const at = new Date(iso).getTime();
  if (at > now) return "future";
  return now - at > MAX_AGE_DAYS * 86_400_000 ? "tooOld" : undefined;
}

function quantityError(raw: string): QuantityError | undefined {
  const found = checkQuantity(raw);
  if (!found) return undefined;
  return found === "purchasing.errors.required" ? "required" : "invalid";
}

/** Two lines for the same stock are a 400; a different status, place or batch is another stock. */
const stockKey = (l: WriteOffLineDraft): string =>
  [l.productId, l.locationId, l.status, l.identityId ?? ""].join("|");

function lineErrorsOf(
  draft: WriteOffDraft,
  line: WriteOffLineDraft,
  unit: string | undefined,
  now: number,
): LineErrors {
  const reason = (line.reason ?? draft.reason).trim();
  const found: LineErrors = {
    quantity: quantityError(line.quantity),
    unit: unit ? undefined : true,
    identity: line.trackingMode === "batch" && !line.identityId ? true : undefined,
    reason: !reason ? "required" : reason.length > REASON_MAX ? "tooLong" : undefined,
    at: timeError(instantOf(line, draft.at), now),
    duplicate:
      draft.lines.some((l) => l.id !== line.id && stockKey(l) === stockKey(line)) || undefined,
  };
  return Object.fromEntries(Object.entries(found).filter(([, v]) => v !== undefined));
}

export function validateDraft(
  draft: WriteOffDraft,
  storeId: string,
  units: ReadonlyMap<string, string | undefined>,
  now = Date.now(),
): DraftErrors {
  const errors: DraftErrors = { perLine: {} };
  if (!storeId) errors.store = true;
  if (draft.lines.length === 0) errors.lines = "none";
  else if (draft.lines.length > MAX_LINES) errors.lines = "tooMany";
  if (draft.note.trim().length > REASON_MAX) errors.note = "tooLong";
  for (const line of draft.lines) {
    const found = lineErrorsOf(draft, line, units.get(line.productId), now);
    if (Object.keys(found).length > 0) errors.perLine[line.id] = found;
  }
  return errors;
}

function buildLine(
  draft: WriteOffDraft,
  l: WriteOffLineDraft,
  unit: string,
): CreateWriteOffRequestLine {
  return {
    kind: l.kind,
    tenantProductRef: l.productId,
    quantity: normalizeDigits(l.quantity),
    stockingUnit: unit,
    reason: (l.reason ?? draft.reason).trim(),
    occurredAt: instantOf(l, draft.at) ?? "",
    inventoryStatus: l.status,
    ...(l.locationId ? { stockLocationId: l.locationId } : {}),
    ...(l.identityId ? { trackingIdentityId: l.identityId } : {}),
  };
}

/** The command of a draft that passed `validateDraft`. */
export function buildCreate(
  draft: WriteOffDraft,
  units: ReadonlyMap<string, string | undefined>,
): CreateWriteOffRequestCommand {
  const note = draft.note.trim();
  return {
    ...(note ? { note } : {}),
    ...(draft.replaces ? { replacesRequestId: draft.replaces } : {}),
    lines: draft.lines.map((l) => buildLine(draft, l, units.get(l.productId) ?? "")),
  };
}

/** A new form's copy of an old request's lines, with their own times and reasons. */
export function draftFrom(request: WriteOffRequest, replaces: string | null): WriteOffDraft {
  const lines = request.lines
    .filter(
      (l): l is WriteOffRequestLine & { tenantProductRef: string; kind: LineKind } =>
        !!l.tenantProductRef && isWriteOffLine(l.kind),
    )
    .map(
      (l, index): WriteOffLineDraft => ({
        id: index + 1,
        productId: l.tenantProductRef,
        name: l.productName ?? "",
        trackingMode: l.trackingIdentityId ? "batch" : "none",
        identityId: l.trackingIdentityId,
        quantity: trimQuantity(l.quantity),
        status: l.inventoryStatus,
        locationId: l.stockLocationId,
        kind: l.kind,
        reason: l.reason,
        at: localInput(new Date(l.occurredAt)),
        atIso: l.occurredAt,
      }),
    );
  return {
    ...EMPTY_DRAFT,
    storeId: request.storeId,
    note: request.note ?? "",
    lines,
    nextId: lines.length + 1,
    replaces,
  };
}

// --- What a request lets this person do ---------------------------------------------

export interface Caller {
  userId: string;
  /** The raw membership role; null for platform staff who are not members. */
  role: string | null;
}

export interface Actions {
  approve: boolean;
  reject: boolean;
  /** `cancel`: the recorder takes it back. `close`: an expired one is closed. */
  cancel: "cancel" | "close" | null;
  sendAgain: boolean;
  recordAgain: boolean;
}

const NONE: Actions = {
  approve: false,
  reject: false,
  cancel: null,
  sendAgain: false,
  recordAgain: false,
};

/**
 * What the write-off form cannot record: goods with no product, which copying would drop, and
 * (RTV-46) a return or a short close, which starts again from its receipt or its transfer.
 */
export const hasUncopiable = (request: WriteOffRequest): boolean =>
  request.kind !== "write_off" || request.lines.some((l) => !l.tenantProductRef);

/** A deleted store has no stock to take from, but a transfer on its way there can still be closed. */
const deletedStoreStops = (request: WriteOffRequest, storeDeleted: boolean): boolean =>
  storeDeleted && request.kind !== "transfer_short_close";

export function actionsOf(
  request: WriteOffRequest,
  caller: Caller,
  storeDeleted: boolean,
  activeStoreId: string | null = null,
): Actions {
  const canCopy =
    !storeDeleted &&
    !hasUncopiable(request) &&
    (!activeStoreId || activeStoreId === request.storeId);
  const own = request.createdBy === caller.userId;
  if (request.state === "pending") {
    return {
      ...NONE,
      approve:
        request.callerMayApprove &&
        request.blocks.length === 0 &&
        !deletedStoreStops(request, storeDeleted),
      reject: request.callerMayReject,
      cancel: own ? "cancel" : null,
    };
  }
  if (request.state === "expired") {
    return {
      ...NONE,
      cancel: own || isOwnerOrAdmin(caller.role) ? "close" : null,
      sendAgain: own && canCopy,
    };
  }
  const redo = request.state === "rejected" || request.state === "cancelled";
  return { ...NONE, recordAgain: redo && own && canCopy };
}

/** The overlaps that already happened: each needs the approver's own tick. */
export const committedOverlaps = (request: WriteOffRequest) =>
  request.overlaps.filter((o) => o.committed);

/**
 * How a shop with nobody else can get this done: `person` (only another approver helps), `noLimit`
 * (only "No approval needed" helps) or `limit` (a higher amount, or "No approval needed"). Advice
 * text only, decided from the lines as the server's limit rules read them. A new limit never
 * releases this request.
 */
export function onePersonWay(
  request: WriteOffRequest,
  recorderRole: string | null,
): "person" | "noLimit" | "limit" {
  const held =
    !isOwnerOrAdmin(recorderRole) &&
    request.lines.some(
      (l) => l.inventoryStatus === "quality_hold" || l.inventoryStatus === "recall_hold",
    );
  if (request.approvalCause === "held_stock" || held) return "person";
  // Closing short takes an owner or admin on one side, whatever the limit says.
  if (request.kind === "transfer_short_close" && !isOwnerOrAdmin(recorderRole)) return "person";
  return request.lines.some((l) => l.unknownValueCause) ? "noLimit" : "limit";
}

/** Whole days from `from` to `to`, never below zero. */
export const daysBetween = (from: number, to: number): number =>
  Math.max(0, Math.floor((to - from) / 86_400_000));

// --- Approve several ------------------------------------------------------------------

/** Why a row on screen cannot be ticked; null when it can. */
export type NotTickable = "refused" | "blocked" | "deleted" | "partial";

export function notTickable(
  request: WriteOffRequest,
  shownInFull: boolean,
  storeDeleted: boolean,
): NotTickable | null {
  if (!request.callerMayApprove) return "refused";
  if (request.blocks.length > 0) return "blocked";
  if (deletedStoreStops(request, storeDeleted)) return "deleted";
  return shownInFull ? null : "partial";
}

/**
 * Per request, the selected requests before it that may be the same loss (RTV-30 amendment 1).
 * Each needs its own tick: once the earlier one is approved, the server asks for its id.
 */
export function mutualOverlaps(
  selected: readonly WriteOffRequest[],
): ReadonlyMap<string, readonly string[]> {
  const before = new Set<string>();
  const found = new Map<string, readonly string[]>();
  for (const request of selected) {
    const ids = request.overlaps.filter((o) => !o.committed && before.has(o.id)).map((o) => o.id);
    if (ids.length > 0) found.set(request.id, [...new Set(ids)]);
    before.add(request.id);
  }
  return found;
}

/** The overlap ids a request's approval must be ticked for, in one approval of several. */
export function idsToTick(
  request: WriteOffRequest,
  mutual: ReadonlyMap<string, readonly string[]>,
): string[] {
  const committed = committedOverlaps(request).map((o) => o.id);
  return [...new Set([...committed, ...(mutual.get(request.id) ?? [])])].sort(compareCodeUnits);
}

/** The requests' total value, or how many of them have none. Exact: no floating point. */
export function totalOf(requests: readonly WriteOffRequest[]): { value?: string; unknown: number } {
  const unknown = requests.filter((r) => r.totalValue === null).length;
  if (unknown > 0) return { unknown };
  const sum = requests.reduce((a, r) => {
    const [whole = "0", fraction = ""] = (r.totalValue ?? "0").split(".");
    return a + BigInt(`${whole}${fraction.padEnd(4, "0").slice(0, 4)}`);
  }, 0n);
  const digits = String(sum).padStart(5, "0");
  return { value: `${digits.slice(0, -4)}.${digits.slice(-4)}`, unknown: 0 };
}

/** A quantity text (up to 4 decimals) in ten-thousandths, for exact comparison without `Number()`. */
export function scaled(value: string): bigint | null {
  const found = /^(-?)(\d+)(?:\.(\d{1,4})\d*)?$/.exec(value);
  if (!found) return null;
  const n = BigInt(`${found[2]}${(found[3] ?? "").padEnd(4, "0")}`);
  return found[1] ? -n : n;
}

/**
 * RTV-77 the lines, keyed `requestId:lineNo`, of a batch position that these requests together take more out of than the
 * store has recorded. The server sends the recorded figure only for a waiting line that takes stock of a batch.
 */
export function batchShortfalls(requests: readonly WriteOffRequest[]): ReadonlySet<string> {
  const positions = new Map<string, { asked: bigint; recorded: bigint; lines: string[] }>();
  for (const request of requests) {
    for (const line of request.lines) {
      // A saved answer from before this field has none.
      const recorded = scaled(line.recordedBatchQuantity ?? "");
      const asked = scaled(line.quantity);
      if (recorded === null || asked === null) continue;
      const key = [
        request.storeId,
        line.trackingIdentityId,
        line.stockLocationId,
        line.inventoryStatus,
      ].join("|");
      const position = positions.get(key) ?? { asked: 0n, recorded, lines: [] };
      position.asked += asked;
      position.lines.push(`${request.id}:${line.lineNo}`);
      positions.set(key, position);
    }
  }
  return new Set(
    [...positions.values()].filter((p) => p.asked > p.recorded).flatMap((p) => p.lines),
  );
}
