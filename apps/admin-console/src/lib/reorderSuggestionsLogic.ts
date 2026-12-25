/**
 * RT-1841 pure rules of the reorder proposals view (VNext Stock › Reorder). No React, no fetch.
 *
 * The view renders the server's figures as returned (`inventory/reorder-suggestions.yaml`): it never
 * computes a velocity, a cover or a quantity, never re-sorts, and never turns a null into 0. What
 * lives here only reads a row to choose words: which target is asked for, which cover state and
 * why it is unknown, and why the velocity may understate demand.
 *
 * The role gate mirrors the contract's roles (owner, tenant_admin, store_manager; any other role is
 * the server's non-disclosing 404). It is a navigation gate, not an authorization decision.
 */
import type { MessageKey } from "@/i18n";
import type { ReorderQuery, ReorderSuggestion } from "@/lib/reorder-suggestions-queries";
import { isTrusted } from "@/lib/stockWhyLogic";

const READ_ROLES = new Set(["owner", "tenant_admin", "store_manager"]);

/** Navigation gate: mirrors the contract's read roles. */
export const canReadReorderSuggestions = (role: string | null | undefined): boolean =>
  READ_ROLES.has(role ?? "");

/** The contract's default and bounds of `target_cover_days`. */
const DEFAULT_COVER_DAYS = 14;
const MIN_COVER_DAYS = 1;
const MAX_COVER_DAYS = 90;

/** The targets the selector offers; any other valid value in the URL is offered too. */
const COVER_PRESETS: readonly number[] = [7, 14, 21, 28, 45, 60, 90];

/** The URL parameter that holds the target. */
const COVER_PARAM = "cover";

/** The target in the URL: a whole number of days within 1..90, else the contract default. */
export function coverFromSearch(search: URLSearchParams): number {
  const raw = search.get(COVER_PARAM);
  if (raw === null || !/^\d{1,2}$/.test(raw)) return DEFAULT_COVER_DAYS;
  const days = Number(raw);
  return days >= MIN_COVER_DAYS && days <= MAX_COVER_DAYS ? days : DEFAULT_COVER_DAYS;
}

/** The URL for a target: the other parameters stay; the default stays out of it. */
export function coverToSearch(search: URLSearchParams, days: number): URLSearchParams {
  const next = new URLSearchParams(search);
  if (days === DEFAULT_COVER_DAYS) next.delete(COVER_PARAM);
  else next.set(COVER_PARAM, String(days));
  return next;
}

/** The selector's options: the presets, plus the current target when it is not one of them. */
export function coverOptions(current: number): number[] {
  return [...new Set([...COVER_PRESETS, current])].sort((a, b) => a - b);
}

/**
 * RTV-86: the person's two assumptions for the read, 0 unless chosen. `lead`: days a delivery
 * takes. `change`: how much more or less they expect to sell, in percent. Both stay in the URL only.
 */
export interface ReorderAssumptions {
  lead: number;
  change: number;
}

const ASSUMPTIONS = {
  lead: { min: 0, max: 60, presets: [0, 1, 2, 3, 5, 7, 14, 21, 30] },
  change: { min: -50, max: 200, presets: [-25, 0, 10, 25, 50, 75, 100] },
} as const;

type Assumption = keyof typeof ASSUMPTIONS;

function assumption(search: URLSearchParams, key: Assumption): number {
  const raw = search.get(key);
  if (raw === null || !/^-?\d{1,3}$/.test(raw)) return 0;
  const n = Number(raw);
  return n >= ASSUMPTIONS[key].min && n <= ASSUMPTIONS[key].max ? n : 0;
}

export const assumptionsFromSearch = (search: URLSearchParams): ReorderAssumptions => ({
  lead: assumption(search, "lead"),
  change: assumption(search, "change"),
});

export function assumptionToSearch(
  search: URLSearchParams,
  key: Assumption,
  value: number,
): URLSearchParams {
  const next = new URLSearchParams(search);
  if (value === 0) next.delete(key);
  else next.set(key, String(value));
  return next;
}

export const assumptionOptions = (key: Assumption, current: number): number[] =>
  [...new Set([...ASSUMPTIONS[key].presets, current])].sort((a, b) => a - b);

/** The query sent: the active store when one is set (no picker for others), else the whole scope. */
export function buildReorderQuery(
  days: number,
  storeId: string | null,
  { lead, change }: ReorderAssumptions = { lead: 0, change: 0 },
): ReorderQuery {
  return {
    ...(days === DEFAULT_COVER_DAYS ? {} : { target_cover_days: days }),
    ...(lead === 0 ? {} : { lead_time_days: lead }),
    ...(change === 0 ? {} : { demand_change_percent: change }),
    ...(storeId ? { store_id: storeId } : {}),
  };
}

// --- Reading a row ---------------------------------------------------------------

const ZERO = /^-?0+(\.0+)?$/;

/** A served exact-decimal string is zero (any number of zero digits, either sign). */
export const isZeroQuantity = (q: string): boolean => ZERO.test(q);

/** A served exact-decimal string is below zero. */
const isNegativeQuantity = (q: string): boolean => q.startsWith("-") && !isZeroQuantity(q);

/** The on-hand as the contract defines it: null is unknown (no movement), never a zero. */
type OnHandState = "unknown" | "negative" | "zero" | "positive";

function onHandStateOf(row: Pick<ReorderSuggestion, "sellableOnHand">): OnHandState {
  const q = row.sellableOnHand;
  if (q === null) return "unknown";
  if (isNegativeQuantity(q)) return "negative";
  return isZeroQuantity(q) ? "zero" : "positive";
}

/** The on-hand explains an unknown cover first: no stock record, or a record below zero. */
function unknownWord(
  row: Pick<ReorderSuggestion, "sellableOnHand">,
  otherwise: MessageKey,
): MessageKey {
  const onHand = onHandStateOf(row);
  if (onHand === "unknown") return "reorder.cover.unknownNoRecord";
  return onHand === "negative" ? "reorder.cover.unknownNegative" : otherwise;
}

/**
 * Why the cover is not a number of days, in words: an unknown on-hand (no stock record), a stock
 * discrepancy (the record is below zero), a stock figure the server does not trust (RTV-61), or no
 * recent sales. Null for an `ok` row. An unknown state the console cannot explain from the row
 * still says Unknown, never 0.
 */
export function coverWordKey(
  row: Pick<ReorderSuggestion, "coverState" | "sellableOnHand" | "coveredDays" | "trust">,
): MessageKey | null {
  if (!isTrusted(row.trust)) return unknownWord(row, "stockWhy.notReliable");
  // No complete day of sales: the server's zero velocity is not a measured pace, so say so in words.
  if (row.coveredDays === 0 && row.coverState !== "unknown") return "reorder.cover.noHistory";
  switch (row.coverState) {
    case "ok":
      return null;
    case "no_recent_sales":
      return "reorder.cover.noRecentSales";
    default:
      return unknownWord(row, "reorder.cover.unknown");
  }
}

/** The reasons the velocity may be lower than the demand, as the contract's flag defines them. */
export type UnderstateReason = "empty-shelf" | "asked";

/**
 * Only when the server raised `velocityMayUnderstate`: the shelf was empty (on-hand zero or
 * below) and/or customers asked for it and were turned away (`askedButUnavailable.events > 0`).
 * A figure the server does not trust proves no empty shelf.
 * The asked count is shown beside the velocity, never added to it.
 */
export function understateReasons(
  row: Pick<
    ReorderSuggestion,
    "velocityMayUnderstate" | "sellableOnHand" | "askedButUnavailable" | "trust"
  >,
): UnderstateReason[] {
  if (!row.velocityMayUnderstate) return [];
  const out: UnderstateReason[] = [];
  const onHand = onHandStateOf(row);
  if (isTrusted(row.trust) && (onHand === "zero" || onHand === "negative")) out.push("empty-shelf");
  if (row.askedButUnavailable.events > 0) out.push("asked");
  return out;
}
