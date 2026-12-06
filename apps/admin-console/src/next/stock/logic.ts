import type { CountSessionsReadinessBoundary } from "@/lib/count-session-queries";
import { subjectLinkOf } from "@/stock-core/activationDetails";

/**
 * RT-1733 pure rules of the Stock workspace's Counts view (RT-1724 sections 6 and 7, D4 revised).
 * No React, no fetch, so the tests pin them directly.
 *
 *   - Who sees what is decided by role AND store authority, the same rule Backend-Core now enforces
 *     (RT-1730): full readiness only for an owner or tenant admin whose authority covers every
 *     store (a platform admin inside a tenant reads as owner with all stores); every other reader
 *     gets the on/off value only. The client never narrows a readiness list itself: for the limited
 *     audience it ignores readiness fields even if a response carried them.
 *   - A blocker is worded by its code, never by the server's `message`, and links only to a screen
 *     that can clear it.
 */
export type CountsAudience = "full" | "onoff" | "none";

export function countsAudience(
  role: string | null | undefined,
  access: "all" | "specific" | undefined,
): CountsAudience {
  if (role === "owner" || role === "tenant_admin") return access === "all" ? "full" : "onoff";
  return role === "store_manager" ? "onoff" : "none";
}

export interface CountsSetting {
  enabled: boolean;
  changedAt: string | null;
  /** Every unmet boundary; null for the on/off audience, and when the server withheld it. */
  unmet: CountSessionsReadinessBoundary[] | null;
}

function wellFormed(b: unknown): b is CountSessionsReadinessBoundary {
  if (typeof b !== "object" || b === null) return false;
  const o = b as { code?: unknown; storeId?: unknown };
  return typeof o.code === "string" && (o.storeId === null || typeof o.storeId === "string");
}

/**
 * The server body as the view needs it, or undefined when it is malformed (the view's error state:
 * a malformed list shows nothing rather than half a list).
 */
export function parseCountsSetting(
  data: unknown,
  audience: CountsAudience,
): CountsSetting | undefined {
  const d = data as
    | { enabled?: unknown; changedAt?: unknown; unmetReadiness?: unknown }
    | null
    | undefined;
  if (typeof d?.enabled !== "boolean") return undefined;
  const changedAt = typeof d.changedAt === "string" ? d.changedAt : null;
  if (audience !== "full" || !Array.isArray(d.unmetReadiness)) {
    return { enabled: d.enabled, changedAt, unmet: null };
  }
  if (!d.unmetReadiness.every(wellFormed)) return undefined;
  return { enabled: d.enabled, changedAt, unmet: d.unmetReadiness };
}

type ResolveKind = "device" | "mappings" | "connector" | "none";
export interface Resolve {
  kind: ResolveKind;
  /** Where it clears; absent for `none`. */
  to?: string;
}

const MAPPINGS = "/erp-connection/mappings";
const CONNECTOR_CODES: readonly string[] = [
  "connector_not_seen",
  "connector_version_unlisted",
  "erp_back_dated_role_unverified",
];

/** The one screen that clears a blocker (design 6.1, D3): by `subject` where the server gave one, else by code. */
export function resolveOf(b: Pick<CountSessionsReadinessBoundary, "code" | "subject">): Resolve {
  if (b.code === "store_barrier_unprovable") {
    const link = subjectLinkOf(b.subject);
    if (!link) return { kind: "none" };
    return link.to === MAPPINGS
      ? { kind: "mappings", to: MAPPINGS }
      : { kind: "device", to: link.to };
  }
  if (b.code === "store_warehouse_unmapped") return { kind: "mappings", to: MAPPINGS };
  if (CONNECTOR_CODES.includes(b.code)) return { kind: "connector", to: "/erp-connection" };
  return { kind: "none" };
}

/** What a barrier is about, for its wording and its machine id. */
export function subjectOf(b: Pick<CountSessionsReadinessBoundary, "subject">): {
  kind: "device" | "warehouse" | "none";
  ref: string;
} {
  const s = b.subject as { deviceId?: unknown; warehouseRef?: unknown } | undefined;
  if (typeof s?.deviceId === "string") return { kind: "device", ref: s.deviceId };
  if (typeof s?.warehouseRef === "string" && s.warehouseRef !== "") {
    return { kind: "warehouse", ref: s.warehouseRef };
  }
  return { kind: "none", ref: "" };
}

export interface BlockerGroup {
  /** null: the whole organization. */
  storeId: string | null;
  items: CountSessionsReadinessBoundary[];
}

/** The whole organization first, then each store in the order the server listed it. */
export function groupBlockers(unmet: readonly CountSessionsReadinessBoundary[]): BlockerGroup[] {
  const groups: BlockerGroup[] = [];
  for (const b of unmet) {
    const found = groups.find((g) => g.storeId === b.storeId);
    if (found) found.items.push(b);
    else groups.push({ storeId: b.storeId, items: [b] });
  }
  return groups.sort((a, b) => Number(b.storeId === null) - Number(a.storeId === null));
}

/** A deeper page opens from its nav entry: a device page from Devices, the mappings from ERP connection. */
function rootOf(to: string): string {
  if (to.startsWith("/devices/")) return "/devices";
  if (to.startsWith("/erp-connection/")) return "/erp-connection";
  return to.split("?")[0] ?? to;
}

/** The destination a link may use only when the existing nav model offers it to this person. */
export function allowedLink(to: string | undefined, allowed: ReadonlySet<string>): string | null {
  if (!to) return null;
  const root = rootOf(to);
  return allowed.has(root ?? "") || allowed.has(to) ? to : null;
}
