import { formatEvidenceTime, useT } from "@/i18n";
import { auditActionLabelKey } from "@/lib/auditActionLabel";
import { auditQueryKeys } from "@/lib/auditQueryKeys";
import { type AuditError, type AuditRow, useAuditSearch } from "@/lib/useAuditSearch";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useRateLimit } from "@/lib/useRateLimit";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { DateRangeEcho } from "../DateEcho";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { ScrollRegion } from "../table";
import type { ScopeStoreRow } from "../types";
import { useMinutesSince } from "../useMinutesSince";
import { LoadMoreButton, LoadingPanel } from "../workspace";
import { AuditRecord } from "./AuditRecord";
import type { OrgCopy } from "./copy";
import {
  type AuditProblem,
  type AuditUrlFilters,
  EMPTY_AUDIT,
  applyPatch,
  auditFiltersOf,
  auditProblems,
  auditQueryOf,
  clearPatch,
  hasAuditKeys,
  sameAudit,
  shortId,
} from "./orgLogic";

/**
 * RT-1788 the Audit log view (RT-1749 sections 2.2 and 3.1). The one read is the existing
 * `listAuditEvents` through the moved `useAuditSearch`, newest first with a keyset cursor. Nothing
 * is read until Apply or a link with `run=1` (D8). `from`/`to` are UTC wall times sent as explicit
 * UTC instants (D9); "Changes only" sends `kind=change` (D3). Filters live in the URL, so a change
 * is a new query key and a cursor is never reused under other filters. A scope change clears the
 * filters, the results and the open record (classic S6). The record panel shows only a row already
 * loaded: there is no single-event read.
 */
interface Props {
  c: OrgCopy;
  tenantId: string;
  tenantName: string;
  storeId: string | null;
}

type SetParams = (patch: Record<string, string | null>) => void;

const STALE_AFTER_MIN = 10;

/** The URL with `patch` applied: a key set to null or "" is removed. */
function patched(prev: URLSearchParams, patch: Record<string, string | null>): URLSearchParams {
  const out = new URLSearchParams(prev);
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (value === null || value === "") out.delete(key);
    else out.set(key, value);
  }
  return out;
}

/**
 * The history state that marks an Audit URL with the scope it was written under. The shell remounts
 * the view on a scope change (its outlet is keyed by scope) without changing the URL, so the mark is
 * how a remounted view knows the filters belong to another scope. A link from elsewhere carries no
 * mark and is taken as written for the current scope.
 */
interface AuditMark {
  auditScope: string;
}

function markOf(scopeKey: string): AuditMark {
  return { auditScope: scopeKey };
}

function markedScope(state: unknown): string | null {
  const scope = (state as Partial<AuditMark> | null | undefined)?.auditScope;
  return typeof scope === "string" ? scope : null;
}

function useSetParams(scopeKey: string): [URLSearchParams, SetParams] {
  const [params, setParams] = useSearchParams();
  return [
    params,
    (patch) =>
      setParams((prev) => patched(prev, patch), { replace: true, state: markOf(scopeKey) }),
  ];
}

function problemText(c: OrgCopy, p: AuditProblem): string {
  if (p === "actor" || p === "store") return c.badActor;
  if (p === "range") return c.badRange;
  return c.badTime;
}

function TextField({
  id,
  label,
  value,
  hint,
  bad,
  onChange,
  type = "text",
}: Readonly<{
  id: string;
  label: string;
  value: string;
  hint?: string;
  bad?: string;
  onChange: (v: string) => void;
  type?: "text" | "datetime-local";
}>) {
  return (
    <label className="d-input d-org-field" htmlFor={id}>
      <span className="d-muted">{label}</span>
      <input
        id={id}
        type={type}
        value={value}
        dir="ltr"
        placeholder={hint}
        autoComplete="off"
        aria-invalid={bad ? true : undefined}
        aria-describedby={bad ? `${id}-err` : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {bad ? (
        <span id={`${id}-err`} className="d-org-err">
          {bad}
        </span>
      ) : null}
    </label>
  );
}

function Filters({
  c,
  applied,
  stores,
  searched,
  set,
  onRerun,
  busy,
}: Readonly<{
  c: OrgCopy;
  applied: AuditUrlFilters;
  stores: readonly ScopeStoreRow[];
  searched: boolean;
  set: SetParams;
  onRerun: () => void;
  busy: boolean;
}>) {
  const [draft, setDraft] = useState<AuditUrlFilters>(applied);
  // A `run=1` link with a bad filter shows why nothing was searched.
  const [shown, setShown] = useState<AuditProblem[]>(() =>
    searched ? auditProblems(applied) : [],
  );
  const waiting = useRateLimit().active;
  const put = (patch: Partial<AuditUrlFilters>) => setDraft((d) => ({ ...d, ...patch }));
  const bad = (p: AuditProblem) => (shown.includes(p) ? problemText(c, p) : undefined);
  const storeKnown =
    draft.store === "" || stores.some((s) => s.id.toLowerCase() === draft.store.toLowerCase());
  return (
    <form
      className="d-panel d-org-filters"
      aria-label={c.filters}
      noValidate
      // Filters are not unsaved work: Apply and Clear change the URL without a leave prompt.
      data-dirty-guard="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (waiting) return;
        const problems = auditProblems(draft);
        setShown(problems);
        if (problems.length > 0) return;
        // Apply on the search already shown searches again (classic), not a no-op.
        // A read already running is not restarted (as the band's Search again).
        if (!searched || !sameAudit(draft, applied)) set(applyPatch(draft));
        else if (!busy) onRerun();
      }}
    >
      <TextField
        id="d-org-action"
        label={c.action}
        value={draft.action}
        hint={c.actionHint}
        onChange={(v) => put({ action: v })}
      />
      <TextField
        id="d-org-actor"
        label={c.actor}
        value={draft.actor}
        hint={c.actorHint}
        bad={bad("actor")}
        onChange={(v) => put({ actor: v })}
      />
      <label className="d-input d-org-field" htmlFor="d-org-store">
        <span className="d-muted">{c.store}</span>
        <select
          id="d-org-store"
          value={draft.store}
          aria-invalid={shown.includes("store") ? true : undefined}
          onChange={(e) => put({ store: e.target.value })}
        >
          <option value="">{c.allStores}</option>
          {stores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name ?? shortId(s.id)}
            </option>
          ))}
          {storeKnown ? null : <option value={draft.store}>{shortId(draft.store)}</option>}
        </select>
      </label>
      <TextField
        id="d-org-from"
        type="datetime-local"
        label={c.from}
        value={draft.from}
        bad={bad("from") ?? bad("range")}
        onChange={(v) => put({ from: v })}
      />
      <TextField
        id="d-org-to"
        type="datetime-local"
        label={c.to}
        value={draft.to}
        bad={bad("to")}
        onChange={(v) => put({ to: v })}
      />
      <label className="d-check d-org-kind">
        <input
          type="checkbox"
          checked={draft.changesOnly}
          onChange={(e) => put({ changesOnly: e.target.checked })}
        />
        <span>{c.changesOnly}</span>
      </label>
      <DateRangeEcho from={draft.from} to={draft.to} fromLabel={c.from} toLabel={c.to} />
      <div className="d-org-filteracts">
        <button type="submit" className="d-btn d-btn--primary d-btn--sm" aria-disabled={waiting}>
          {c.apply}
        </button>
        {searched ? (
          <button
            type="button"
            className="d-btn d-btn--text d-btn--sm"
            onClick={() => {
              setDraft(EMPTY_AUDIT);
              setShown([]);
              set(clearPatch());
            }}
          >
            {c.clearFilters}
          </button>
        ) : null}
      </div>
    </form>
  );
}

function ErrorLine({
  c,
  error,
  more,
  onRetry,
}: Readonly<{ c: OrgCopy; error: AuditError; more: boolean; onRetry: () => void }>) {
  const forbidden = error.kind === "forbidden";
  const texts = more ? [c.moreFailed, c.moreForbidden] : [c.failed, c.forbidden];
  const text = texts[forbidden ? 1 : 0];
  return (
    <div className="d-today-readerr" role="alert">
      <Ic name="alert" size="sm" />
      <span>
        {text}
        {error.requestId ? (
          <>
            {" "}
            {c.requestId}: <bdi className="d-mono">{error.requestId}</bdi>
          </>
        ) : null}
      </span>
      {forbidden && !more ? null : (
        <button type="button" className="d-btn d-btn--sm" onClick={onRetry}>
          {c.retry}
        </button>
      )}
    </div>
  );
}

function actorOf(c: OrgCopy, row: AuditRow, names: ReadonlyMap<string, string>): string {
  if (row.actor_label) return row.actor_label;
  if (row.actor_user_id)
    return names.get(row.actor_user_id.toLowerCase()) ?? shortId(row.actor_user_id);
  return c.unknownActor;
}

function storeOf(row: AuditRow, stores: readonly ScopeStoreRow[]): string {
  if (!row.store_id) return "—";
  const s = stores.find((x) => x.id.toLowerCase() === row.store_id?.toLowerCase());
  return s?.name ?? shortId(row.store_id);
}

function ActionCell({ row }: Readonly<{ row: AuditRow }>) {
  const t = useT();
  const key = auditActionLabelKey(row);
  return (
    <span className="d-org-action">
      {key ? <span>{t(key)}</span> : null}
      <bdi dir="ltr" className="d-mono">
        {row.action}
      </bdi>
    </span>
  );
}

function Rows({
  c,
  rows,
  sel,
  params,
  names,
  stores,
  scopeKey,
}: Readonly<{
  c: OrgCopy;
  scopeKey: string;
  rows: readonly AuditRow[];
  sel: string | null;
  params: URLSearchParams;
  names: ReadonlyMap<string, string>;
  stores: readonly ScopeStoreRow[];
}>) {
  return (
    <ScrollRegion caption={c.tAudit} className="d-org-tablewrap">
      <table className="d-table d-org-table">
        <caption className="d-sr">{c.tAudit}</caption>
        <thead>
          <tr>
            <th>{c.time}</th>
            <th>{c.actionCol}</th>
            <th>{c.actorCol}</th>
            <th>{c.storeCol}</th>
            <th className="d-org-target">{c.targetCol}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const next = new URLSearchParams(params);
            next.set("sel", r.id);
            const on = sel === r.id;
            return (
              <tr key={r.id} data-sel={on ? "" : undefined}>
                <td>
                  <Link
                    className="d-org-rowlink"
                    to={{ search: `?${next.toString()}` }}
                    state={markOf(scopeKey)}
                    replace
                    aria-current={on ? "true" : undefined}
                  >
                    <bdi dir="ltr" className="d-num">
                      {formatEvidenceTime(r.occurred_at)}
                    </bdi>
                  </Link>
                </td>
                <td>
                  <ActionCell row={r} />
                </td>
                <td>
                  <bdi>{actorOf(c, r, names)}</bdi>
                </td>
                <td>
                  <bdi>{storeOf(r, stores)}</bdi>
                </td>
                <td className="d-org-target">
                  {r.target_type ? (
                    <bdi dir="ltr" className="d-mono">
                      {`${r.target_type} · ${r.target_id ? shortId(r.target_id) : "—"}`}
                    </bdi>
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** When the search ran, with a re-run; stale after ten minutes. Audit is never auto-refreshed. */
function Band({
  c,
  readAt,
  busy,
  onRerun,
}: Readonly<{ c: OrgCopy; readAt: number | null; busy: boolean; onRerun: () => void }>) {
  const waiting = useRateLimit().active;
  const minutes = useMinutesSince(readAt ?? Date.now());
  const blocked = busy || waiting;
  const stale = readAt !== null && minutes >= STALE_AFTER_MIN;
  return (
    <>
      <div className="d-org-band">
        <span className="d-muted">
          <Ic name="info" size="sm" /> {c.utcBand}
        </span>
        {readAt === null ? null : (
          <>
            <span className={stale ? "d-crit" : "d-muted"}>{c.searchedAt(utcClock(readAt))}</span>
            <button
              type="button"
              className="d-btn d-btn--sm"
              aria-disabled={blocked}
              onClick={() => !blocked && onRerun()}
            >
              <Ic name="retry" size="sm" />
              {busy ? c.refreshing : c.refresh}
            </button>
          </>
        )}
      </div>
      {stale ? (
        <output className="d-linebanner d-linebanner--warn">
          <Ic name="info" />
          <span>{c.staleBanner(minutes)}</span>
        </output>
      ) : null}
      {waiting ? (
        <output className="d-linebanner d-linebanner--warn">
          <Ic name="alert" />
          <span>{c.rateLimited}</span>
        </output>
      ) : null}
    </>
  );
}

/** "HH:MM UTC" for the band, which says every time on the page is UTC (D9-A). */
function utcClock(at: number): string {
  return `${new Date(at).toISOString().slice(11, 16)} UTC`;
}

/**
 * Clears the Audit URL keys when the store changes after the view opened (S6). `hold` is true from
 * the render that sees the new scope until the URL changes (the clear, or a later Apply), so the old
 * filters are never searched under the new scope (D8-A: no read without Apply or a `run=1` link).
 */
function useScopeReset(
  scopeKey: string,
  params: URLSearchParams,
  set: SetParams,
): { cleared: boolean; hold: boolean } {
  const location = useLocation();
  const marked = markedScope(location.state);
  // A URL marked under another scope was left by the view before the shell remounted it.
  const first = useRef(marked ?? scopeKey);
  const heldParams = useRef<URLSearchParams | null>(null);
  const [cleared, setCleared] = useState(false);
  const moved = first.current !== scopeKey;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the scope key is the only trigger; `set` and `params` are read as of that change.
  useEffect(() => {
    if (first.current === scopeKey) return;
    first.current = scopeKey;
    if (!hasAuditKeys(params)) return;
    heldParams.current = params;
    set(clearPatch());
    setCleared(true);
  }, [scopeKey]);
  // A link from elsewhere (unmarked) with Audit keys is marked for this scope, so a later switch
  // clears it. Each new location is checked, not only the first one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new location is the only trigger.
  useEffect(() => {
    if (!moved && marked === null && hasAuditKeys(params)) set({});
  }, [location.key]);
  return { cleared, hold: moved || params === heldParams.current };
}

/** The search's last successful read time, or null before any (the band hides its time then). */
function useReadAt(key: readonly unknown[], searched: boolean): number | null {
  const at = useQueryClient().getQueryState(key)?.dataUpdatedAt ?? 0;
  return searched && at > 0 ? at : null;
}

function ResultsPanel({
  c,
  count,
  children,
}: Readonly<{ c: OrgCopy; count: number; children: React.ReactNode }>) {
  return (
    <section className="d-panel d-org-results" aria-labelledby="d-org-audit-h">
      <div className="d-panel__h">
        <h2 id="d-org-audit-h" tabIndex={-1}>
          {c.tAudit}
        </h2>
        {count > 0 ? <span className="m d-tnum">{c.loaded(count)}</span> : null}
      </div>
      {children}
    </section>
  );
}

export function Audit({ c, tenantId, tenantName, storeId }: Readonly<Props>) {
  const qc = useQueryClient();
  // The store picker lists the stores of this scope (the same directory as the scope switcher).
  const stores = useShell().adapter.useStores().rows;
  const scopeKey = `${tenantId}:${storeId ?? ""}`;
  const [params, set] = useSetParams(scopeKey);
  const applied = auditFiltersOf(params);
  const run = params.get("run") === "1";
  const { cleared, hold } = useScopeReset(scopeKey, params, set);
  const filters = auditQueryOf(applied);
  const searched = run && !hold && auditProblems(applied).length === 0;
  const search = useAuditSearch(tenantId, storeId, filters, searched);
  const key = auditQueryKeys.search(tenantId, storeId, filters);
  const readAt = useReadAt(key, searched);
  const names = usePeopleNames(
    search.rows.filter((r) => !r.actor_label).map((r) => r.actor_user_id),
  );
  const sel = params.get("sel");
  const selRow = search.rows.find((r) => r.id === sel) ?? null;
  const rerun = () => void qc.resetQueries({ queryKey: key, exact: true });
  const filterKey = ["action", "kind", "actor", "store", "from", "to"]
    .map((k) => params.get(k) ?? "")
    .join("|");

  return (
    <div className="d-stack">
      {cleared && !run ? (
        <output className="d-linebanner">
          <Ic name="info" />
          <span>{c.scopeCleared}</span>
        </output>
      ) : null}
      <Filters
        key={filterKey}
        c={c}
        applied={applied}
        stores={stores}
        searched={run}
        set={set}
        onRerun={rerun}
        busy={search.isLoading}
      />
      <Band c={c} readAt={readAt} busy={search.isLoading} onRerun={rerun} />
      <div className={sel ? "d-split" : undefined}>
        <ResultsPanel c={c} count={searched ? search.rows.length : 0}>
          <Results
            c={c}
            search={search}
            searched={searched}
            tenantName={tenantName}
            sel={sel}
            params={params}
            names={names}
            stores={stores}
            scopeKey={scopeKey}
            onRetry={rerun}
            onClear={() => set(clearPatch())}
          />
        </ResultsPanel>
        {sel ? (
          <AuditRecord
            key={sel}
            c={c}
            row={selRow}
            actor={selRow ? actorOf(c, selRow, names) : ""}
            store={selRow ? storeOf(selRow, stores) : ""}
            onClose={() => set({ sel: null })}
          />
        ) : null}
      </div>
    </div>
  );
}

function Results({
  c,
  search,
  searched,
  tenantName,
  sel,
  params,
  names,
  stores,
  scopeKey,
  onRetry,
  onClear,
}: Readonly<{
  c: OrgCopy;
  scopeKey: string;
  search: ReturnType<typeof useAuditSearch>;
  searched: boolean;
  tenantName: string;
  sel: string | null;
  params: URLSearchParams;
  names: ReadonlyMap<string, string>;
  stores: readonly ScopeStoreRow[];
  onRetry: () => void;
  onClear: () => void;
}>) {
  if (!searched) {
    return <p className="d-org-prequery">{c.prequery(tenantName)}</p>;
  }
  if (search.isLoading) return <LoadingPanel label={c.loading} height={200} />;
  if (search.error) return <ErrorLine c={c} error={search.error} more={false} onRetry={onRetry} />;
  if (search.rows.length === 0) {
    return (
      <div className="d-empty">
        <h3>{c.empty}</h3>
        <button type="button" className="d-btn d-btn--sm" onClick={onClear}>
          {c.clearFilters}
        </button>
      </div>
    );
  }
  return (
    <>
      <Rows
        c={c}
        scopeKey={scopeKey}
        rows={search.rows}
        sel={sel}
        params={params}
        names={names}
        stores={stores}
      />
      <div className="d-tfoot d-org-foot">
        <span className="d-muted d-tnum">{c.loaded(search.rows.length)}</span>
        {search.continuationError ? (
          <ErrorLine
            c={c}
            error={search.continuationError}
            more
            onRetry={search.retryContinuation}
          />
        ) : null}
        {search.hasMore && !search.continuationError ? (
          <LoadMoreButton
            busy={search.isFetchingNextPage}
            onLoad={search.loadMore}
            label={c.loadMore}
            busyLabel={c.loadingMore}
          />
        ) : null}
      </div>
    </>
  );
}
