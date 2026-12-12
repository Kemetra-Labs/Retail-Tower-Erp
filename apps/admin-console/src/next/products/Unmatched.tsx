import type { CatalogScope } from "@/catalog-core/useCatalog";
import { useLocale, useT } from "@/i18n";
import type { ReviewQueueItem } from "@/lib/unknown-items-queries";
import {
  type UnknownItemPagesState,
  useUnknownItemBulkDismiss,
  useUnknownItemPages,
} from "@/lib/useUnknownItemQueries";
import { useCallback, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { FilterChip, ScopeChip } from "../filters";
import { SavedToast, type ToastNote } from "../panel/Toast";
import { ScrollRegion } from "../table";
import { dateTimeLabel } from "../today/format";
import { Panel } from "../today/parts";
import { Segmented } from "../ui";
import { LoadMoreButton } from "../workspace";
import { BulkBar, Outcomes } from "./UnmatchedBulk";
import { UnmatchedInspector } from "./UnmatchedInspector";
import type { ProductsCopy } from "./copy";
import { Loading, Message } from "./parts";
import {
  type BulkCounts,
  DEFAULT_UNMATCHED,
  GROUPS,
  SORTS,
  STATUSES,
  type UnmatchedFilters,
  groupOf,
  isDefaultUnmatched,
  unmatchedFromSearch,
  unmatchedParams,
  unmatchedToSearch,
} from "./unmatchedLogic";
import { EntryStatus, FailureLine, Identifier, typeLabel, useStoreName } from "./unmatchedParts";

/**
 * RT-1742 (S4) the Unmatched barcodes view (RT-1734 D1, D8): the existing review queue
 * (`GET /catalog/unknown-items`) as a keyset walk, pending by default, with the status, source
 * system, sort and grouping the contract serves. No total, no first or last seen, no sale context
 * and no candidate (the projection has none). A row opens the contextual inspector (`?sel=`), which
 * reads the entry and offers its actions by state. Pending rows can be selected for a bulk dismiss.
 * Reads happen on view load, filter change, Load more and Refresh: never on a timer.
 */
interface Props {
  c: ProductsCopy;
  scope: CatalogScope;
  scopeName: string;
}

type SetFilters = (next: UnmatchedFilters | null, sel?: string | null) => void;

function SourceForm({
  c,
  filters,
  set,
}: Readonly<{ c: ProductsCopy; filters: UnmatchedFilters; set: SetFilters }>) {
  const t = useT();
  return (
    <form
      className="d-prod-search"
      // A filter writes the URL; it is not unsaved work for the shell's leave guard (RT-1809).
      data-dirty-guard="off"
      onSubmit={(e) => {
        e.preventDefault();
        const v = new FormData(e.currentTarget).get("source");
        // Sent verbatim: a source system is a code the POS sends.
        set({ ...filters, source: typeof v === "string" ? v : "" });
      }}
    >
      <label className="d-input">
        <span className="d-sr">{t("unknownItems.filters.source")}</span>
        <input
          key={filters.source}
          name="source"
          type="text"
          dir="ltr"
          autoComplete="off"
          defaultValue={filters.source}
          placeholder={t("unknownItems.filters.sourcePlaceholder")}
        />
      </label>
      <button type="submit" className="d-btn d-btn--sm">
        {c.uSourceGo}
      </button>
      {filters.source !== "" ? (
        <button
          type="button"
          className="d-btn d-btn--text d-btn--sm"
          onClick={() => set({ ...filters, source: "" })}
        >
          {c.searchClear}
        </button>
      ) : null}
    </form>
  );
}

const SORT_KEY = {
  age_desc: "unknownItems.sort.newest",
  age_asc: "unknownItems.sort.oldest",
  store: "unknownItems.sort.store",
} as const;
const GROUP_KEY = {
  store: "unknownItems.group.store",
  source_system: "unknownItems.group.source",
} as const;
const STATUS_KEY = {
  pending: "unknownItems.status.pending",
  dismissed: "unknownItems.status.dismissed",
  resolved: "unknownItems.status.resolved",
} as const;

function Filters({
  c,
  scopeName,
  filters,
  set,
}: Readonly<{ c: ProductsCopy; scopeName: string; filters: UnmatchedFilters; set: SetFilters }>) {
  const t = useT();
  return (
    <section className="d-panel d-prod-filters" aria-label={c.uFilters}>
      <SourceForm c={c} filters={filters} set={set} />
      <div className="d-prod-chips">
        <ScopeChip label={c.scope}>{scopeName}</ScopeChip>
        <Segmented
          label={t("unknownItems.filters.status")}
          value={filters.status}
          options={STATUSES.map((s) => ({ value: s, label: t(STATUS_KEY[s]) }))}
          onChange={(status) => set({ ...filters, status })}
        />
        <FilterChip
          label={t("unknownItems.filters.sort")}
          options={SORTS.map((s) => ({ value: s, label: t(SORT_KEY[s]) }))}
          value={filters.sort === DEFAULT_UNMATCHED.sort ? null : filters.sort}
          clearLabel={c.clear}
          onChange={(v) =>
            set({ ...filters, sort: (v as UnmatchedFilters["sort"] | null) ?? "age_desc" })
          }
        />
        <FilterChip
          label={t("unknownItems.filters.groupBy")}
          options={GROUPS.filter((g) => g !== "").map((g) => ({
            value: g,
            label: t(GROUP_KEY[g as keyof typeof GROUP_KEY]),
          }))}
          value={filters.group === "" ? null : filters.group}
          clearLabel={c.clear}
          onChange={(v) =>
            set({ ...filters, group: (v as UnmatchedFilters["group"] | null) ?? "" })
          }
        />
        {isDefaultUnmatched(filters) ? null : (
          <button type="button" className="d-btn d-btn--text d-btn--sm" onClick={() => set(null)}>
            {c.clearFilters}
          </button>
        )}
      </div>
    </section>
  );
}

interface RowProps {
  c: ProductsCopy;
  row: ReviewQueueItem;
  selectable: boolean;
  checked: boolean;
  onCheck: (id: string, on: boolean) => void;
  current: boolean;
  params: URLSearchParams;
  storeName: (id: string) => string;
}

function Row({
  c,
  row,
  selectable,
  checked,
  onCheck,
  current,
  params,
  storeName,
}: Readonly<RowProps>) {
  const t = useT();
  const locale = useLocale();
  const next = new URLSearchParams(params);
  next.set("sel", row.id);
  return (
    <tr data-sel={current ? "" : undefined}>
      {selectable ? (
        <td className="d-prod-check">
          <label className="d-prod-hit">
            <input
              type="checkbox"
              checked={checked}
              aria-label={c.uSelectRow(row.identifier_value)}
              onChange={(e) => onCheck(row.id, e.target.checked)}
            />
          </label>
        </td>
      ) : null}
      <td className="em d-prod-name">
        <Link
          className="d-prod-rowlink"
          data-prod-row={row.id}
          to={{ search: `?${next.toString()}` }}
          replace
          aria-current={current ? "true" : undefined}
        >
          <Identifier value={row.identifier_value} />
        </Link>
      </td>
      <td className="d-hide-sm d-prod-hide-split d-prod-type">
        {typeLabel(t, row.identifier_type)}
      </td>
      <td className="d-prod-ustore">
        <bdi>{storeName(row.store_id)}</bdi>
      </td>
      <td className="d-hide-sm d-prod-hide-md d-prod-hide-split">
        {row.source_system ? (
          <Identifier value={row.source_system} />
        ) : (
          <span className="d-muted">{c.uNoSource}</span>
        )}
      </td>
      <td className="d-hide-sm">
        <span className="d-tnum">{dateTimeLabel(row.encountered_at, locale)}</span>
      </td>
      <td className="d-prod-hide-split d-prod-ustatus">
        <EntryStatus status={row.resolution_status} />
      </td>
    </tr>
  );
}

function GroupRow({
  c,
  label,
  kind,
  span,
}: Readonly<{ c: ProductsCopy; label: string; kind: UnmatchedFilters["group"]; span: number }>) {
  const text = kind === "store" ? c.uGroupStore(label) : c.uGroupSource(label || c.uNoSource);
  return (
    <tr className="d-prod-group">
      <th colSpan={span} scope="colgroup">
        <bdi>{text}</bdi>
      </th>
    </tr>
  );
}

interface Selection {
  ids: ReadonlySet<string>;
  toggle: (id: string, on: boolean) => void;
  setAll: (on: boolean) => void;
  clear: () => void;
}

interface TableProps {
  c: ProductsCopy;
  list: UnknownItemPagesState;
  filters: UnmatchedFilters;
  sel: string | null;
  params: URLSearchParams;
  selection: Selection | null;
  onLoadMore: () => void;
}

function Rows({
  c,
  list,
  filters,
  sel,
  params,
  selection,
}: Readonly<Omit<TableProps, "onLoadMore">>) {
  const storeName = useStoreName(c);
  const span = selection ? 7 : 6;
  const out: React.ReactNode[] = [];
  let last: string | null = null;
  for (const row of list.rows) {
    const g = groupOf(row, filters.group);
    if (g !== null && g !== last) {
      const label = filters.group === "store" ? storeName(row.store_id) : g;
      out.push(<GroupRow key={`g-${g}`} c={c} label={label} kind={filters.group} span={span} />);
      last = g;
    }
    out.push(
      <Row
        key={row.id}
        c={c}
        row={row}
        selectable={selection !== null}
        checked={selection?.ids.has(row.id) ?? false}
        onCheck={(id, on) => selection?.toggle(id, on)}
        current={sel === row.id}
        params={params}
        storeName={storeName}
      />,
    );
  }
  return <tbody>{out}</tbody>;
}

function footNote(c: ProductsCopy, list: UnknownItemPagesState): string {
  if (list.hasMore) return c.moreExist;
  return list.capped ? c.uCapped(list.rows.length) : c.endOfList;
}

function Foot({
  c,
  list,
  onLoadMore,
}: Readonly<{ c: ProductsCopy; list: UnknownItemPagesState; onLoadMore: () => void }>) {
  return (
    <div className="d-tfoot d-prod-foot">
      <span className="d-muted">
        <span className="d-tnum">{c.loaded(list.rows.length)}</span>
        {" · "}
        {footNote(c, list)}
      </span>
      {list.nextError ? (
        <FailureLine render={list.nextError}>
          <button type="button" className="d-btn d-btn--sm" onClick={list.retry}>
            {c.retry}
          </button>
        </FailureLine>
      ) : null}
      {list.hasMore && !list.nextError ? (
        <LoadMoreButton
          busy={list.isFetchingNextPage}
          onLoad={onLoadMore}
          label={c.loadMore}
          busyLabel={c.loadingMore}
        />
      ) : null}
    </div>
  );
}

function Table(p: Readonly<TableProps>) {
  const { c, selection, list } = p;
  const t = useT();
  const all =
    selection !== null && list.rows.length > 0 && list.rows.every((r) => selection.ids.has(r.id));
  return (
    <Panel id="d-prod-unm-h" title={c.tUnmatched}>
      <ScrollRegion caption={c.tUnmatched}>
        <table className="d-table d-prod-table d-prod-unm">
          <caption className="d-sr">{c.tUnmatched}</caption>
          <thead>
            <tr>
              {selection ? (
                <th className="d-prod-check">
                  <label className="d-prod-hit">
                    <input
                      type="checkbox"
                      checked={all}
                      aria-label={c.uSelectPage}
                      onChange={(e) => selection.setAll(e.target.checked)}
                    />
                  </label>
                </th>
              ) : null}
              <th>{t("unknownItems.col.identifier")}</th>
              <th className="d-hide-sm d-prod-hide-split">{t("unknownItems.col.type")}</th>
              <th>{t("unknownItems.col.store")}</th>
              <th className="d-hide-sm d-prod-hide-md d-prod-hide-split">
                {t("unknownItems.col.source")}
              </th>
              <th className="d-hide-sm">{t("unknownItems.col.encountered")}</th>
              <th className="d-prod-hide-split">{c.status}</th>
            </tr>
          </thead>
          <Rows {...p} />
        </table>
      </ScrollRegion>
      <Foot c={c} list={list} onLoadMore={p.onLoadMore} />
    </Panel>
  );
}

function Body(p: Readonly<TableProps & { set: SetFilters; retry: () => void }>) {
  const { c, list, filters } = p;
  if (list.isLoading) return <Loading c={c} height={320} />;
  if (list.error) {
    // The list's 403: this role may not review the queue here. Anything else says what failed.
    if (list.error.messageKey === "unknownItems.errors.forbidden") {
      return <Message title={c.uNoAccessTitle} body={c.uNoAccessBody} />;
    }
    return (
      <section className="d-panel d-prod-line">
        <FailureLine render={list.error}>
          <button type="button" className="d-btn d-btn--sm" onClick={p.retry}>
            {c.retry}
          </button>
        </FailureLine>
      </section>
    );
  }
  if (list.rows.length === 0) {
    if (isDefaultUnmatched(filters)) return <Message title={c.uEmptyTitle} body={c.uEmptyBody} />;
    return (
      <Message title={c.uEmptyStatusTitle} body={c.uEmptyStatusBody}>
        <button type="button" className="d-btn d-btn--sm" onClick={() => p.set(null)}>
          {c.clearFilters}
        </button>
      </Message>
    );
  }
  return <Table {...p} />;
}

/**
 * The selection: pending rows only, of the loaded page set, under one tenant, store and filter set.
 * Any change of those (or Load more) empties it; a row no longer listed stops counting.
 */
function useSelection(scopeKey: string, rows: readonly ReviewQueueItem[]) {
  const [state, setState] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: scopeKey,
    ids: new Set(),
  });
  // A change of scope or filters empties it, also when the same filters come back later.
  if (state.key !== scopeKey) setState({ key: scopeKey, ids: new Set() });
  const listed = new Set(rows.map((r) => r.id));
  const ids = new Set(state.key === scopeKey ? [...state.ids].filter((id) => listed.has(id)) : []);
  const write = (next: Set<string>) => setState({ key: scopeKey, ids: next });
  const selection: Selection = {
    ids,
    toggle: (id, on) => {
      const next = new Set(ids);
      if (on) next.add(id);
      else next.delete(id);
      write(next);
    },
    setAll: (on) => write(on ? new Set(listed) : new Set()),
    clear: () => write(new Set()),
  };
  return selection;
}

/**
 * The last bulk-dismiss outcome, kept here so it stays on screen when the dismiss empties the list
 * (the bulk bar then unmounts). A change of scope or filters clears it.
 */
function useBulkOutcome(scopeKey: string) {
  const [state, setState] = useState<{ key: string; counts: BulkCounts | null }>({
    key: scopeKey,
    counts: null,
  });
  if (state.key !== scopeKey) setState({ key: scopeKey, counts: null });
  const counts = state.key === scopeKey ? state.counts : null;
  const set = useCallback(
    (next: BulkCounts | null) => setState({ key: scopeKey, counts: next }),
    [scopeKey],
  );
  return [counts, set] as const;
}

export function Unmatched({ c, scope, scopeName }: Readonly<Props>): React.JSX.Element {
  const [params, setParams] = useSearchParams();
  const filters = unmatchedFromSearch(params);
  const request = unmatchedParams(filters, scope.activeStoreId);
  const list = useUnknownItemPages(scope.tenantId, request);
  const sel = params.get("sel");
  const scopeKey = JSON.stringify([scope.tenantId, request]);
  const selection = useSelection(scopeKey, filters.status === "pending" ? list.rows : []);
  const bulk = useUnknownItemBulkDismiss(scope.tenantId);
  const [outcome, setOutcome] = useBulkOutcome(scopeKey);
  const [toast, setToast] = useState<ToastNote | null>(null);
  const say = useCallback(
    (text: string) => setToast((n) => ({ text, seq: (n?.seq ?? 0) + 1 })),
    [],
  );
  const done = useCallback(() => setToast(null), []);

  const set: SetFilters = (next, keepSel = null) => {
    const search = unmatchedToSearch(next ?? DEFAULT_UNMATCHED);
    if (keepSel) search.set("sel", keepSel);
    setParams(search, { replace: true });
  };
  const pendingView = filters.status === "pending" && list.rows.length > 0;
  return (
    <div className="d-stack">
      <Filters c={c} scopeName={scopeName} filters={filters} set={set} />
      {pendingView ? (
        <BulkBar c={c} selection={selection} bulk={bulk} onCounts={setOutcome} />
      ) : null}
      {outcome ? <Outcomes c={c} counts={outcome} /> : null}
      <div className={sel ? "d-split d-prod-split" : undefined}>
        <div className="d-stack">
          <Body
            c={c}
            list={list}
            filters={filters}
            sel={sel}
            params={params}
            selection={pendingView ? selection : null}
            onLoadMore={() => {
              selection.clear();
              list.loadMore();
            }}
            set={set}
            retry={list.retry}
          />
        </div>
        {sel ? (
          <UnmatchedInspector
            key={sel}
            c={c}
            id={sel}
            scope={scope}
            onClose={() => set(filters, null)}
            onOpen={(id) => set(filters, id)}
            say={say}
          />
        ) : null}
      </div>
      <SavedToast note={toast} onDone={done} />
    </div>
  );
}
