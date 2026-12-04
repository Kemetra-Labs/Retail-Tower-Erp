/**
 * RT-1694 pure helpers for the tenant's VAT registration switch. No React, no
 * fetch. Every rule stays in Backend-Core; these helpers mirror the contract's
 * roles so the Console does not offer what the API refuses, and turn the
 * server's answers into the states the screen shows.
 *
 * RT-399: helpers return catalog message keys, never copy.
 */
import type { MessageKey } from "@/i18n";
import { errorCodeStringOf, requestIdStringOf } from "@/lib/backend-envelope";
import type { TenantVatSetting, VatApplyStatus } from "@/lib/vat-setting-queries";

// --- Roles ----------------------------------------------------------------------

/** The read: owner or tenant_admin (anyone else is the non-disclosing 404). */
const READ_ROLES = ["owner", "tenant_admin"] as const;

/** `manage`: the owner, who may change it. `view`: a tenant_admin, read only. */
export type VatSettingView = "manage" | "view";

export function vatSettingViewFor(role: string | null | undefined): VatSettingView | undefined {
  if (role === "owner") return "manage";
  return (READ_ROLES as readonly string[]).includes(role ?? "") ? "view" : undefined;
}

// --- Read ---------------------------------------------------------------------------

export type VatSettingRead =
  | { kind: "ok"; setting: TenantVatSetting }
  | { kind: "unavailable" }
  | { kind: "error"; status: number; requestId?: string };

function isVatSetting(data: unknown): data is TenantVatSetting {
  if (typeof data !== "object" || data === null) return false;
  const d = data as { vatRegistered?: unknown; apply?: { status?: unknown } };
  return typeof d.vatRegistered === "boolean" && typeof d.apply?.status === "string";
}

export function classifyRead(res: {
  status: number;
  data?: unknown;
  error?: unknown;
}): VatSettingRead {
  if (res.status === 404) return { kind: "unavailable" };
  const requestId = requestIdStringOf(res.error);
  if (res.status !== 200) return { kind: "error", status: res.status, requestId };
  // A 200 that is not the contract's shape is a failed read, never "not registered".
  return isVatSetting(res.data)
    ? { kind: "ok", setting: res.data }
    : { kind: "error", status: 0, requestId };
}

const APPLY_KEYS: Record<VatApplyStatus, MessageKey> = {
  not_provisioned: "vatSetting.apply.not_provisioned",
  pending: "vatSetting.apply.pending",
  applied: "vatSetting.apply.applied",
  failed: "vatSetting.apply.failed",
};

/** The apply status's plain-words label; a status outside the contract has none. */
export function applyStatusKey(status: string): MessageKey | undefined {
  return Object.hasOwn(APPLY_KEYS, status) ? APPLY_KEYS[status as VatApplyStatus] : undefined;
}

// --- Write --------------------------------------------------------------------------

export const REASON_MAX = 200;

const CHANGED_CONCURRENTLY = "vat_setting_changed_concurrently";
const UNCHANGED = "vat_setting_unchanged";
const OWNER_REQUIRED = "owner_required";

/**
 * What a publish came back as. `changed` (409) and `unchanged` (422) wrote
 * nothing; the read is fetched again so the screen shows the server's value.
 * `inProgress` (425), `rateLimited` (429) and `failed` (no answer, a 5xx) may
 * be retried with the same key, so the server replays instead of writing twice.
 */
export type PublishOutcome =
  | { kind: "saved"; setting: TenantVatSetting }
  | { kind: "changed"; requestId?: string }
  | { kind: "unchanged"; requestId?: string }
  | { kind: "ownerRequired"; requestId?: string }
  | { kind: "forbidden"; requestId?: string }
  | { kind: "unavailable" }
  | { kind: "sessionExpired" }
  | { kind: "inProgress" }
  | { kind: "rateLimited"; retryAfter?: number }
  | { kind: "rejected"; status: number; code?: string; requestId?: string }
  | { kind: "failed" };

export function classifyPublish(res: {
  status: number;
  data?: unknown;
  error?: unknown;
  retryAfter?: number;
}): PublishOutcome {
  const requestId = requestIdStringOf(res.error);
  const code = errorCodeStringOf(res.error);
  if (res.status === 201 && isVatSetting(res.data)) return { kind: "saved", setting: res.data };
  if (res.status === 409 && code === CHANGED_CONCURRENTLY) return { kind: "changed", requestId };
  if (res.status === 422 && code === UNCHANGED) return { kind: "unchanged", requestId };
  if (res.status === 403 && code === OWNER_REQUIRED) return { kind: "ownerRequired", requestId };
  if (res.status === 403) return { kind: "forbidden", requestId };
  if (res.status === 404) return { kind: "unavailable" };
  if (res.status === 401) return { kind: "sessionExpired" };
  if (res.status === 425) return { kind: "inProgress" };
  if (res.status === 429) return { kind: "rateLimited", retryAfter: res.retryAfter };
  if (res.status >= 400 && res.status < 500) {
    return { kind: "rejected", status: res.status, code, requestId };
  }
  // A 5xx, or a 201 without the contract's shape: the outcome is not known.
  return { kind: "failed" };
}

/** Whether a retry of the same change must reuse the key (the first attempt may have landed). */
export function keepsKey(outcome: PublishOutcome): boolean {
  return (
    outcome.kind === "failed" || outcome.kind === "inProgress" || outcome.kind === "rateLimited"
  );
}

/** A reason the contract accepts: 1 to 200 characters once trimmed. */
export function reasonValid(reason: string): boolean {
  const trimmed = reason.trim();
  return trimmed.length >= 1 && trimmed.length <= REASON_MAX;
}
