/**
 * RT-1423 activation refusal details: the unmet readiness boundaries of a 409
 * `count_sessions_readiness_unmet`, read defensively (a malformed body shows nothing
 * rather than half a list). Kept apart from `countLogic.ts`, which never touches a store id.
 */
import type { MessageKey } from "@/i18n";
import type { CountSessionsReadinessBoundary } from "@/lib/count-session-queries";

/** The unmet boundaries of a 409 `count_sessions_readiness_unmet`, only when every entry is well formed. */
export function unmetOf(error: unknown): CountSessionsReadinessBoundary[] | undefined {
  const unmet = (error as { error?: { details?: { unmet?: unknown } } } | undefined)?.error?.details
    ?.unmet;
  if (!Array.isArray(unmet)) return undefined;
  const wellFormed = unmet.every(
    (u) =>
      typeof u === "object" &&
      u !== null &&
      typeof u.code === "string" &&
      (u.storeId === null || typeof u.storeId === "string"),
  );
  return wellFormed ? (unmet as CountSessionsReadinessBoundary[]) : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * RT-1440 (A3): the one screen that clears a readiness blocker, from its structured `subject`
 * (RT-1444): the device page (where closing its shift or retiring it is offered) or the ERP
 * warehouse mappings. Read defensively: anything but a well-formed device id or a non-empty
 * warehouse ref is no link.
 */
/** Where an unmapped ERP warehouse is fixed (counts and transfers readiness share it). */
export const WAREHOUSE_MAPPINGS_LINK: Readonly<{ to: string; labelKey: MessageKey }> = {
  to: "/next/books/links",
  labelKey: "counts.activation.link.warehouse",
};

export function subjectLinkOf(subject: unknown): { to: string; labelKey: MessageKey } | null {
  if (typeof subject !== "object" || subject === null) return null;
  const { deviceId, warehouseRef } = subject as { deviceId?: unknown; warehouseRef?: unknown };
  if (typeof deviceId === "string" && UUID.test(deviceId)) {
    return { to: `/next/network/devices/${deviceId}`, labelKey: "counts.activation.link.device" };
  }
  if (typeof warehouseRef === "string" && warehouseRef !== "") {
    return WAREHOUSE_MAPPINGS_LINK;
  }
  return null;
}

/** RTV-44: where a store's time zone is changed. */
export function storeTimezoneLink(storeId: string): string {
  return `/next/network/stores/${encodeURIComponent(storeId)}?panel=store-timezone`;
}

/** The one screen that clears a boundary: by its subject, or the store's own time zone. */
export function boundaryLinkOf(
  b: Pick<CountSessionsReadinessBoundary, "code" | "storeId" | "subject">,
): { to: string; labelKey: MessageKey } | null {
  if (b.code === "store_timezone_mismatch" && b.storeId !== null) {
    return { to: storeTimezoneLink(b.storeId), labelKey: "counts.activation.link.timezone" };
  }
  return subjectLinkOf(b.subject);
}

/** A stable identity of a boundary's subject, so sibling rows for one store keep their own keys. */
export function subjectKey(subject: unknown): string {
  if (typeof subject !== "object" || subject === null) return "";
  const { deviceId, warehouseRef } = subject as { deviceId?: unknown; warehouseRef?: unknown };
  if (typeof deviceId === "string") return `d:${deviceId}`;
  if (typeof warehouseRef === "string") return `w:${warehouseRef}`;
  return "";
}
