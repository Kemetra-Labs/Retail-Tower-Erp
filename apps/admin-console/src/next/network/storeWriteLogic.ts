import type { MessageKey } from "@/i18n";
import type { Rf2ErrorRender } from "@/lib/rf2-queries";
import type { StoreListResult } from "@/lib/useStoreList";
import { STORE_CLEAR_PANEL, STORE_SET_PANEL } from "../offline-prices/logic";
import type { WriteNotice } from "../panel/WriteNotice";

/**
 * RT-1796 (N3) the rules of the store sheets that need no React: the `?panel` values, where a failed
 * save is said (classic `useStoreFormErrors` routes a render to its field or a banner; these say
 * which banner words VNext shows), and what an unanswered create left behind.
 */

export const STORE_NEW = "store-new";
export const STORE_EDIT = "store-edit";
export const STORE_ZONE = "store-timezone";

export const isRosterPanel = (value: string): boolean => value === STORE_NEW;
export const isStorePanel = (value: string): boolean =>
  value === STORE_EDIT || value === STORE_ZONE;

/** The opener of each sheet takes focus back when it closes; the section heading if it is gone. */
export const OPENERS = {
  [STORE_NEW]: { opener: "d-net-new", fallback: "d-net-stores-h" },
  [STORE_EDIT]: { opener: "d-net-edit", fallback: "d-net-s1" },
  [STORE_ZONE]: { opener: "d-net-zone", fallback: "d-net-s2" },
  [STORE_SET_PANEL]: { opener: "d-net-offline", fallback: "d-net-s6-h" },
  [STORE_CLEAR_PANEL]: { opener: "d-net-offline-clear", fallback: "d-net-s6-h" },
} as const;

/** A store write that threw before any HTTP status (offline, aborted): classic `STORE_REQUEST_FAILED`. */
export const REQUEST_FAILED: WriteNotice = {
  kind: "render",
  render: { kind: "banner", messageKey: "errors.generic" },
};

/**
 * The line a failed save shows above the form, as classic `FormBanner` says it: a 403 on an edit is
 * the "you can't edit this store" words, a 404 the uniform not available, a 401 the scope words
 * (never a sign-out, OQ-4). A code conflict and an invalid zone are said on their field: no line.
 */
export function noticeOf(render: Rf2ErrorRender, editing: boolean): WriteNotice | undefined {
  if (render.kind === "conflict" || render.kind === "field-error") return undefined;
  const requestId = "requestId" in render ? render.requestId : undefined;
  const forbidden = render.kind === "banner" && render.messageKey === "errors.forbidden";
  const messageKey: MessageKey =
    editing && forbidden ? "stores.errors.editDeniedBody" : render.messageKey;
  return { kind: "render", render: { kind: "banner", messageKey, requestId } };
}

/** A failed save that leaves nothing more to try in this sheet: the store is gone, or refused. */
export function locksForm(render: Rf2ErrorRender): boolean {
  if (render.kind === "not-found" || render.kind === "scope-required") return true;
  return render.kind === "banner" && render.messageKey === "errors.forbidden";
}

/** The field a render belongs on, if any. */
export function fieldErrorOf(
  render: Rf2ErrorRender,
): { field: "code" | "timezone"; key: MessageKey } | undefined {
  if (render.kind === "conflict" && render.field === "code") {
    return { field: "code", key: render.messageKey };
  }
  if (render.kind === "field-error") return { field: "timezone", key: render.messageKey };
  return undefined;
}

/**
 * Where an unanswered create stands (RT-1747 N3-4). A create is unkeyed: the store code is unique in
 * the tenant, so it is the only duplicate guard. After a create that never answered, the roster is
 * read again and searched for the code before Save is offered again:
 * - `created`: the roster holds the code, so the store was made (open it, never create it twice);
 * - `absent`: the roster read again and does not hold it, so saving again is safe;
 * - `taken`: the roster holds the code on a store that was there before Save: a conflict, not this create;
 * - `other`: a new store holds the code but its name or zone differ from what was sent: it may be
 *   this create or someone else's, so the draft is kept and the operator checks the roster;
 * - `unknown`: the roster could not be read, so nothing is offered but checking again.
 */
export type CreateCheck =
  | { kind: "created"; storeId: string }
  | { kind: "other"; storeId: string }
  | { kind: "taken" }
  | { kind: "absent" }
  | { kind: "unknown" };

/** The roster's store ids (empty when it is not read). */
export function idsOf(roster: StoreListResult | undefined): ReadonlySet<string> {
  return new Set(roster?.kind === "rows" ? roster.rows.map((s) => s.id) : []);
}

/** Codes compare as the server stores them, ignoring case and outer spaces. */
const sameCode = (a: string, b: string): boolean =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** What a create sent: a new store with the code counts as this create only when these match. */
type SentStore = { name: string; timezone: string };

export function checkCreate(
  roster: StoreListResult | undefined,
  code: string,
  before: ReadonlySet<string> = new Set(),
  now?: SentStore,
  unanswered: readonly SentStore[] = [],
): CreateCheck {
  if (roster?.kind !== "rows") return { kind: "unknown" };
  const found = roster.rows.find((s) => sameCode(s.code, code));
  if (!found) return { kind: "absent" };
  if (before.has(found.id)) return { kind: "taken" };
  // A zone the roster does not carry says nothing either way; a name or zone that differs does.
  const matches = (one: SentStore) =>
    found.name.trim() === one.name.trim() &&
    (found.timezone === undefined || found.timezone === one.timezone);
  // The store is this create only when it matches what the form asks for now AND one of the
  // creates that got no answer (any of them may be the one that landed).
  const differs =
    (now !== undefined && !matches(now)) || (unanswered.length > 0 && !unanswered.some(matches));
  return { kind: differs ? "other" : "created", storeId: found.id };
}
