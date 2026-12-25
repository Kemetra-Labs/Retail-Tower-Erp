import type { AuditFilters } from "@/lib/auditQueryKeys";

/**
 * RT-1788 (RT-1749 section 3.1): the Organization views, who may open each, and the Audit log URL
 * state. Pure functions only. VNext decides no access of its own: a view is listed from the console
 * destinations the role may already open (`allowedPaths`), and the server still answers every read.
 */
const ORG_VIEWS = [
  "overview",
  "setup",
  "cash-policy",
  "write-offs",
  "offline-prices",
  "tax",
  "features",
  "brand",
  "audit",
] as const;
export type OrgView = (typeof ORG_VIEWS)[number];

/**
 * Overview is the page itself. Audit needs `/audit` (owner and tenant_admin with all-store access).
 * RT-1790: the settings views need `/settings` (owner and tenant_admin, store-limited included),
 * as each classic section does; the server still answers every read.
 */
export function orgViewAllowed(view: OrgView, allowed: ReadonlySet<string>): boolean {
  if (view === "overview") return true;
  return allowed.has(view === "audit" ? "/audit" : "/settings");
}

/** The views the role may open, in tab order. */
export function orgViewsFor(allowed: ReadonlySet<string>): OrgView[] {
  return ORG_VIEWS.filter((v) => orgViewAllowed(v, allowed));
}

/** The view in the URL; none is Overview; an unknown name is `null` (a stale link). */
export function orgViewOf(urlView: string | undefined): OrgView | null {
  if (urlView === undefined) return "overview";
  return (ORG_VIEWS as readonly string[]).includes(urlView) ? (urlView as OrgView) : null;
}

/* ---------- Audit log URL state (D3, D8, D9) ---------- */

/** What the person typed or chose, as it sits in the URL. `from`/`to` are UTC wall times. */
export interface AuditUrlFilters {
  action: string;
  changesOnly: boolean;
  actor: string;
  store: string;
  from: string;
  to: string;
}

/** Every URL key the Audit log owns; a scope change or Clear removes them all. */
const AUDIT_KEYS = ["action", "kind", "actor", "store", "from", "to", "run", "sel"] as const;

/** Whether the URL holds any key the Audit log owns. */
export function hasAuditKeys(params: URLSearchParams): boolean {
  return AUDIT_KEYS.some((k) => params.has(k));
}

export const EMPTY_AUDIT: AuditUrlFilters = {
  action: "",
  changesOnly: false,
  actor: "",
  store: "",
  from: "",
  to: "",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WALL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

export function auditFiltersOf(params: URLSearchParams): AuditUrlFilters {
  const get = (k: string) => (params.get(k) ?? "").trim();
  return {
    action: get("action"),
    changesOnly: params.get("kind") === "change",
    actor: get("actor"),
    store: get("store"),
    from: get("from"),
    to: get("to"),
  };
}

/**
 * D9-A: a UTC wall time ("2026-12-11T09:30") as an explicit UTC instant ("2026-12-11T09:30:00Z").
 * Anything else, including a date that does not exist, is `null`. With `end`, the instant is the
 * last millisecond of the minute (or second) entered, because the server's `to` is inclusive
 * (`occurred_at <= to`): "To 09:30" then keeps events at 09:30:40. (An event in the last
 * sub-millisecond of that minute is the one case left out: JS times carry milliseconds only.)
 */
export function utcInstant(wall: string, end = false): string | null {
  const m = WALL.exec(wall);
  if (!m) return null;
  const [, y, mo, d, h, mi, given] = m;
  const s = given ?? (end ? "59" : "00");
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== Number(y) ||
    back.getUTCMonth() !== Number(mo) - 1 ||
    back.getUTCDate() !== Number(d) ||
    back.getUTCHours() !== Number(h) ||
    back.getUTCMinutes() !== Number(mi)
  ) {
    return null;
  }
  return `${y}-${mo}-${d}T${h}:${mi}:${s}${end ? ".999" : ""}Z`;
}

export type AuditProblem = "actor" | "store" | "from" | "to" | "range";

/** What stops a search; an empty list means the filters can be sent. */
export function auditProblems(f: AuditUrlFilters): AuditProblem[] {
  const out: AuditProblem[] = [];
  if (f.actor !== "" && !UUID.test(f.actor)) out.push("actor");
  if (f.store !== "" && !UUID.test(f.store)) out.push("store");
  const from = f.from === "" ? "" : utcInstant(f.from);
  const to = f.to === "" ? "" : utcInstant(f.to, true);
  if (from === null) out.push("from");
  if (to === null) out.push("to");
  if (from && to && Date.parse(from) > Date.parse(to)) out.push("range");
  return out;
}

/** The request filters: exactly the contract's names, only what is set (call after `auditProblems`). */
export function auditQueryOf(f: AuditUrlFilters): AuditFilters {
  const q: AuditFilters = {};
  if (f.action !== "") q.action = f.action;
  if (f.changesOnly) q.kind = "change";
  if (f.actor !== "") q.actor_user_id = f.actor;
  if (f.store !== "") q.store_id = f.store;
  const from = f.from === "" ? null : utcInstant(f.from);
  const to = f.to === "" ? null : utcInstant(f.to, true);
  if (from) q.from = from;
  if (to) q.to = to;
  return q;
}

/** The URL patch for Apply: the filters, `run=1`, and no open record (its row may not match). */
export function applyPatch(f: AuditUrlFilters): Record<string, string | null> {
  return {
    action: f.action || null,
    kind: f.changesOnly ? "change" : null,
    actor: f.actor || null,
    store: f.store || null,
    from: f.from || null,
    to: f.to || null,
    run: "1",
    sel: null,
  };
}

/** The URL patch that clears every Audit key: back to the pre-query state (classic Clear, S6). */
export function clearPatch(): Record<string, null> {
  return Object.fromEntries(AUDIT_KEYS.map((k) => [k, null]));
}

/** A short, stable form of an id for a cell (the full value is in the record panel). */
export function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

/** Whether a draft asks for the search already in the URL (Apply then searches again, as classic). */
export function sameAudit(a: AuditUrlFilters, b: AuditUrlFilters): boolean {
  return (Object.keys(a) as (keyof AuditUrlFilters)[]).every(
    (k) => String(a[k]).trim() === String(b[k]).trim(),
  );
}
