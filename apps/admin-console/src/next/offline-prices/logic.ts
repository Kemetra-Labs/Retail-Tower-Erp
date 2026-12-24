import { errorBodyOf, errorCodeStringOf, requestIdStringOf } from "@/lib/backend-envelope";
import { normalizeLevel } from "@/lib/levelInput";
import type { OfflineValue } from "@/lib/pricing-offline-settings-queries";

/**
 * RTV-20 B6: the rules of the offline price screens that need no React: who sees them, the fields
 * and their bounds (the contract's; the server decides), and what a publish answer means.
 */

export const ORG_PANEL = "offline-set";
export const STORE_SET_PANEL = "store-offline-set";
export const STORE_CLEAR_PANEL = "store-offline-clear";

export const isOfflineStorePanel = (value: string): boolean =>
  value === STORE_SET_PANEL || value === STORE_CLEAR_PANEL;

export const canEditOrgOffline = (role: string | null): boolean =>
  role === "owner" || role === "tenant_admin";
export const canReadStoreOffline = (role: string | null): boolean =>
  canEditOrgOffline(role) || role === "store_manager";
export const canSetStoreOverride = (role: string | null): boolean => role === "owner";

export type Mode = OfflineValue["offlineMode"];
export const MODES: readonly Mode[] = ["allow_cached", "deny_if_stale", "online_only"];

export type NumberKey = Exclude<keyof OfflineValue, "offlineMode">;
interface NumberField {
  key: NumberKey;
  /** Seconds in the unit the person types: hours or minutes. */
  unit: 3600 | 60;
  min: number;
  max: number;
}
export const NUMBER_FIELDS: readonly NumberField[] = [
  { key: "maxStalenessSeconds", unit: 3600, min: 1, max: 259_200 },
  { key: "warnAfterSeconds", unit: 3600, min: 1, max: 259_200 },
  { key: "onlineWindowSeconds", unit: 60, min: 120, max: 259_200 },
  { key: "pollIntervalSeconds", unit: 60, min: 60, max: 3600 },
];

/** Stored seconds in the field's unit, as shown and as the field starts. */
export const inUnit = (seconds: number, unit: number): string =>
  String(Number((seconds / unit).toFixed(4)));

/**
 * What the person changed, and nothing else: an untouched field keeps the exact stored seconds, also
 * after the value under the sheet is read again.
 */
export type Draft = { reason: string; offlineMode?: Mode } & Partial<Record<NumberKey, string>>;

export const EMPTY_DRAFT: Draft = { reason: "" };

export const isDirty = (draft: Draft): boolean =>
  draft.reason !== "" || Object.keys(draft).some((k) => k !== "reason");

/** One field edited: put back to what the base shows, it is untouched again. */
export function edit<K extends keyof Draft>(
  draft: Draft,
  base: OfflineValue,
  key: K,
  value: Draft[K],
): Draft {
  const next: Draft = { ...draft, [key]: value };
  if (key === "reason") return next;
  const shown =
    key === "offlineMode"
      ? base.offlineMode
      : inUnit(base[key as NumberKey], NUMBER_FIELDS.find((f) => f.key === key)?.unit ?? 1);
  if (value === shown) delete next[key];
  return next;
}

export type FieldProblem = "range" | "warnAfterStale" | "windowUnderPoll";
export type ReasonProblem = "empty" | "long";
export interface Problems {
  fields: Partial<Record<NumberKey, FieldProblem>>;
  reason?: ReasonProblem;
}

export const hasProblems = (p: Problems): boolean =>
  p.reason !== undefined || Object.keys(p.fields).length > 0;

const NUMBER = /^\d{1,5}(\.\d{1,4})?$/;

function secondsOf(text: string, field: NumberField): number | null {
  const v = normalizeLevel(text);
  if (!NUMBER.test(v)) return null;
  const seconds = Math.round(Number(v) * field.unit);
  return seconds >= field.min && seconds <= field.max ? seconds : null;
}

/** The whole value to send: the base with the edits over it, and what stops it. */
export function mergeValue(
  base: OfflineValue,
  draft: Draft,
): { value: OfflineValue; fields: Problems["fields"] } {
  const value: OfflineValue = { ...base, offlineMode: draft.offlineMode ?? base.offlineMode };
  const fields: Problems["fields"] = {};
  for (const field of NUMBER_FIELDS) {
    const text = draft[field.key];
    if (text === undefined) continue;
    const seconds = secondsOf(text, field);
    if (seconds === null) fields[field.key] = "range";
    else value[field.key] = seconds;
  }
  // The two rules that span fields, only between values that parsed.
  if (!fields.warnAfterSeconds && !fields.maxStalenessSeconds) {
    if (value.warnAfterSeconds > value.maxStalenessSeconds) {
      fields.warnAfterSeconds = "warnAfterStale";
    }
  }
  if (!fields.onlineWindowSeconds && !fields.pollIntervalSeconds) {
    if (value.onlineWindowSeconds < value.pollIntervalSeconds + 60) {
      fields.onlineWindowSeconds = "windowUnderPoll";
    }
  }
  return { value, fields };
}

/** The contract counts code points, not UTF-16 units; the server does not trim, so we do. */
export function reasonProblem(reason: string): ReasonProblem | undefined {
  const length = [...reason.trim()].length;
  if (length === 0) return "empty";
  return length > 200 ? "long" : undefined;
}

export type Answer =
  | { kind: "saved" }
  /** Someone else published since this value was read. */
  | { kind: "stale"; requestId?: string }
  /** A 425, a 5xx, no answer: the change may or may not have applied. Read again and compare. */
  | { kind: "unknown"; requestId?: string }
  /** A tenant value stricter than some stores' own settings. */
  | { kind: "looserStores"; storeIds: string[]; requestId?: string }
  | { kind: "looser"; requestId?: string }
  | { kind: "notActive"; requestId?: string }
  | { kind: "invalid" | "session" | "forbidden" | "unavailable" | "limited"; requestId?: string };

const BY_STATUS: Partial<Record<number, "invalid" | "session" | "forbidden" | "unavailable">> = {
  400: "invalid",
  401: "session",
  403: "forbidden",
  404: "unavailable",
};

function storeIdsOf(error: unknown): string[] {
  const body = errorBodyOf(error) as { details?: { storeIds?: unknown } } | undefined;
  const ids = body?.details?.storeIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

function refusedOf(error: unknown, requestId: string | undefined): Answer {
  const code = errorCodeStringOf(error);
  if (code === "store_overrides_looser_than_tenant") {
    return { kind: "looserStores", storeIds: storeIdsOf(error), requestId };
  }
  if (code === "override_looser_than_tenant") return { kind: "looser", requestId };
  if (code === "override_not_active") return { kind: "notActive", requestId };
  return { kind: "invalid", requestId };
}

export function answerOf(status: number, error: unknown): Answer {
  if (status === 201) return { kind: "saved" };
  const requestId = requestIdStringOf(error);
  if (status === 409) {
    return errorCodeStringOf(error) === "pricing_offline_settings_changed_concurrently"
      ? { kind: "stale", requestId }
      : { kind: "unknown", requestId };
  }
  if (status === 422) return refusedOf(error, requestId);
  if (status === 429) return { kind: "limited", requestId };
  const kind = BY_STATUS[status];
  return kind ? { kind, requestId } : { kind: "unknown", requestId };
}

/** The answers after which the value under the sheet must be read again. */
export const needsReread = (answer: Answer): boolean =>
  ["stale", "unknown", "looserStores", "looser", "notActive"].includes(answer.kind);
