import { useT } from "@/i18n";
import {
  type ReviewQueueItem,
  identifierTypeKey,
  resolutionStatusKey,
} from "@/lib/unknown-items-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import {
  type UnknownItemPagesState,
  useUnknownItemPages,
  useUnknownItemReopen,
} from "@/lib/useUnknownItemQueries";
import { Fragment, useCallback, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { FilterChip, ScopeChip } from "../filters";
import { ScrollRegion } from "../table";
import { shortRef } from "../today/format";
import { Panel } from "../today/parts";
import type { ScopeStores } from "../types";
import { Segmented } from "../ui";
import { LoadMoreButton, LoadingPanel } from "../workspace";
import { SavedToast, type ToastNote } from "./Toast";
import { UnmatchedBulk } from "./UnmatchedBulk";
import { UnmatchedInspector } from "./UnmatchedInspector";
import { Message } from "./parts";
import type { UnmatchedCopy } from "./unmatchedCopy";
import {
  ITEM_PARAM,
  UNMATCHED_SORTS,
  UNMATCHED_STATUSES,
  type UnmatchedFilters,
  ageOf,
  canCreateFromUnmatched,
  groupValue,
  isDefaultUnmatched,
  readableItemId,
  unmatchedFromSearch,
  unmatchedParams,
  unmatchedToSearch,
} from "./unmatchedLogic";
import { SourceValue, UnmatchedNotice } from "./unmatchedParts";

/**
 * RT-1742 (S4) the Unmatched barcodes view (RT-1734 D1, D8): the existing unknown-items queue in
 * the Products workspace. One cursor walk of `GET …/unknown-items` with the classic screen's params
 * (the active store as `store_id`); Load more follows `next_cursor` and the footer never infers a
 * total. Rows name the store from the store list (the projection serves only its id). Pending rows
 * can be selected for one keyed bulk dismiss; the selection belongs to the scope and filters it was
 * made under. The inspector reads one item and holds the per-item actions.
 */
interface UnmatchedScope {
  tenantId: string | null;
  activeStoreId: string | null;
  role: string | null;
}

interface Props {
  c: UnmatchedCopy;
  scope: UnmatchedScope;
  scopeName: string;
  stores: ScopeStores;
  allowed: ReadonlySet<string>;
}

type SetFilters = (next: UnmatchedFilters | null, item?: string | null) => void;

/** A store's name from the store list, else a short id (a store outside the list is still shown). */
function useStoreName(stores: ScopeStores, c: UnmatchedCopy): (storeId: string) => string {
  return useCallback(
    (storeId: string) => {
      const row = stores.rows.find((r) => r.id.toLowerCase() === storeId.toLowerCase());
      if (row?.name) return row.name;
      return stores.state === "ready"
        ? `${c.unknownStore} (${shortRef(storeId)})`
        : shortRef(storeId);
    },
    [stores, c.unknownStore],
  );
}

function SourceForm({
  c,
  filters,
  set,
}: Readonly<{ c: UnmatchedCopy; filters: UnmatchedFilters; set: SetFilters }>) {
  return (
    <form
      className="d-prod-search"
      onSubmit={(e) => {
        e.preventDefault();
        const v = new FormData(e.currentTarget).get("source");
        set({ ...filters, source: typeof v === "string" ? v : "" });
      }}
    >
      <label className="d-input d-input--search">
        <span className="d-sr">{c.source}</span>
        <input
          key={filters.source}
          name="source"
          type="search"
          defaultValue={filters.source}
          placeholder={c.source}
          dir="ltr"
        />
      </label>
      <button type="submit" className="d-btn d-btn--sm">
        {c.sourceGo}
      </button>
      {filters.source !== "" ? (
        <button
          type="button"
          className="d-btn d-btn--text d-btn--sm"
          onClick={() => set({ ...filters, source: "" })}
        >
          {c.sourceClear}
        </button>
      ) : null}
    </form>
  );
}

function Filters({
  c,
  scopeName,
  filters,
  set,
}: Readonly<{ c: UnmatchedCopy; scopeName: string; filters: UnmatchedFilters; set: SetFilters }>) {
  return (
    <section className="d-panel d-prod-filters" aria-label={c.filters}>
      <SourceForm c={c} filters={filters} set={set} />
      <div className="d-prod-chips">
        <ScopeChip label={c.store}>{scopeName}</ScopeChip>
        <Segmented
          label={c.status}
          value={filters.status}
          options={UNMATCHED_STATUSES.map((s) => ({ value: s, label: c.statusLabel[s] }))}
          onChange={(status) => set({ ...filters, status })}
        />
        <Segmented
          label={c.sort}
          value={filters.sort}
          options={UNMATCHED_SORTS.map((s) => ({ value: s, label: c.sortLabel[s] }))}
          onChange={(sort) => set({ ...filters, sort })}
        />
        <FilterChip
          label={c.group}
          options={[
            { value: "store", label: c.groupStore },
            { value: "source_system", label: c.groupSource },
          ]}
          value={filters.group || null}
          clearLabel={c.clear}
          onChange={(v) => set({ ...filters, group: (v ?? "") as UnmatchedFilters["group"] })}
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
  c: UnmatchedCopy;
  item: ReviewQueueItem;
  storeName: (id: string) => string;
  selectable: boolean;
  checked: boolean;
  onCheck: (id: string, on: boolean) => void;
  selected: boolean;
  params: URLSearchParams;
  nowMs: number;
}

function Row(p: Readonly<RowProps>) {
  const t = useT();
  const { c, item } = p;
  const next = new URLSearchParams(p.params);
  next.set(ITEM_PARAM, item.id);
  const typeKey = identifierTypeKey(item.identifier_type);
  const statusKey = resolutionStatusKey(item.resolution_status);
  return (
    <tr data-sel={p.selected ? "" : undefined}>
      {p.selectable ? (
        <td className="d-unm-check">
          <label className="d-unm-hit">
            <input
              type="checkbox"
              checked={p.checked}
              aria-label={c.select(item.identifier_value)}
              onChange={(e) => p.onCheck(item.id, e.target.checked)}
            />
          </label>
        </td>
      ) : null}
      <td className="em">
        <Link
          className="d-prod-rowlink"
          data-unm-row={item.id}
          to={{ search: `?${next.toString()}` }}
          replace
          aria-current={p.selected ? "true" : undefined}
        >
          <bdi dir="ltr" className="d-mono">
            {item.identifier_value}
          </bdi>
        </Link>
      </td>
      <td className="d-hide-sm d-prod-hide-split">{typeKey ? t(typeKey) : item.identifier_type}</td>
      <td>
        <bdi>{p.storeName(item.store_id)}</bdi>
      </td>
      <td className="d-hide-sm d-prod-hide-md d-prod-hide-split">
        <SourceValue c={c} value={item.source_system} />
      </td>
      <td className="d-prod-nowrap">
        <span className="d-num">{c.age_(ageOf(item.encountered_at, p.nowMs))}</span>
      </td>
      <td className="d-hide-sm">{statusKey ? t(statusKey) : item.resolution_status}</td>
    </tr>
  );
}

function Foot({ c, list }: Readonly<{ c: UnmatchedCopy; list: UnknownItemPagesState }>) {
  return (
    <div className="d-tfoot d-prod-foot">
      <span className="d-muted">
        <span className="d-num">{c.loaded(list.rows.length)}</span>
        {" · "}
        {list.hasMore ? c.moreExist : c.endOfList}
      </span>
      {list.nextError ? (
        <span className="d-prod-inline" role="alert">
          <span>{c.nextFailed}</span>
          <button type="button" className="d-btn d-btn--sm" onClick={list.retry}>
            {c.retry}
          </button>
        </span>
      ) : null}
      {list.hasMore && !list.nextError ? (
        <LoadMoreButton
          busy={list.isFetchingNextPage}
          onLoad={list.loadMore}
          label={c.loadMore}
          busyLabel={c.loadingMore}
        />
      ) : null}
    </div>
  );
}

interface TableProps {
  c: UnmatchedCopy;
  list: UnknownItemPagesState;
  filters: UnmatchedFilters;
  storeName: (id: string) => string;
  selection: Selection;
  sel: string | null;
  params: URLSearchParams;
}

function groupLabel(c: UnmatchedCopy, value: string, p: Readonly<TableProps>): string {
  if (p.filters.group === "store") return p.storeName(value);
  return value || c.noSource;
}

function Table(p: Readonly<TableProps>) {
  const { c, list, selection } = p;
  const selectable = p.filters.status === "pending";
  const nowMs = Date.now();
  const cols = selectable ? 7 : 6;
  const allOn = list.rows.length > 0 && list.rows.every((r) => selection.ids.has(r.id));
  return (
    <Panel id="d-unm-h" title={c.title}>
      <ScrollRegion caption={c.title}>
        <table className="d-table d-prod-table d-unm-table">
          <caption className="d-sr">{c.title}</caption>
          <thead>
            <tr>
              {selectable ? (
                <th className="d-unm-check">
                  <label className="d-unm-hit">
                    <input
                      type="checkbox"
                      ref={(el) => {
                        if (el) el.indeterminate = !allOn && selection.ids.size > 0;
                      }}
                      checked={allOn}
                      aria-label={c.selectAll}
                      onChange={(e) => selection.setAll(list.rows, e.target.checked)}
                    />
                  </label>
                </th>
              ) : null}
              <th>{c.identifier}</th>
              <th className="d-hide-sm d-prod-hide-split">{c.type}</th>
              <th>{c.store}</th>
              <th className="d-hide-sm d-prod-hide-md d-prod-hide-split">{c.sourceSystem}</th>
              <th>{c.age}</th>
              <th className="d-hide-sm">{c.status}</th>
            </tr>
          </thead>
          <tbody>
            {list.rows.map((item, i) => {
              const g = groupValue(item, p.filters.group);
              const prev =
                i > 0
                  ? groupValue(list.rows[i - 1] as ReviewQueueItem, p.filters.group)
                  : undefined;
              return (
                <Fragment key={item.id}>
                  {g !== null && g !== prev ? (
                    <tr className="d-unm-group">
                      <th colSpan={cols} scope="rowgroup">
                        <bdi>{c.groupHead(groupLabel(c, g, p))}</bdi>
                      </th>
                    </tr>
                  ) : null}
                  <Row
                    c={c}
                    item={item}
                    storeName={p.storeName}
                    selectable={selectable}
                    checked={selection.ids.has(item.id)}
                    onCheck={selection.toggle}
                    selected={p.sel === item.id}
                    params={p.params}
                    nowMs={nowMs}
                  />
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
      <Foot c={c} list={list} />
    </Panel>
  );
}

interface Selection {
  ids: ReadonlySet<string>;
  toggle: (id: string, on: boolean) => void;
  setAll: (rows: readonly ReviewQueueItem[], on: boolean) => void;
  clear: () => void;
}

/**
 * The selection belongs to the scope and filters it was made under: a change to tenant, store,
 * status, source, sort or grouping empties it. Only rows still listed count.
 */
function useSelection(scopeKey: string, rows: readonly ReviewQueueItem[]): Selection {
  const [held, setHeld] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: scopeKey,
    ids: new Set(),
  });
  const listed = new Set(rows.map((r) => r.id));
  const ids = new Set(held.key === scopeKey ? [...held.ids].filter((id) => listed.has(id)) : []);
  const put = (next: Set<string>) => setHeld({ key: scopeKey, ids: next });
  return {
    ids,
    toggle: (id, on) => {
      const next = new Set(ids);
      if (on) next.add(id);
      else next.delete(id);
      put(next);
    },
    setAll: (all, on) => put(on ? new Set(all.map((r) => r.id)) : new Set()),
    clear: () => put(new Set()),
  };
}

function Body(
  p: Readonly<Omit<TableProps, "selection"> & { selection: Selection; set: SetFilters }>,
) {
  const { c, list } = p;
  if (list.isLoading) return <LoadingPanel label={c.listLoading} height={320} />;
  if (list.error) {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <h3>{c.failedTitle}</h3>
          <UnmatchedNotice render={list.error} />
          <button type="button" className="d-btn d-btn--sm" onClick={list.retry}>
            {c.retry}
          </button>
        </div>
      </section>
    );
  }
  if (list.rows.length === 0 && !list.hasMore) {
    return isDefaultUnmatched(p.filters) ? (
      <Message title={c.emptyTitle} body={c.emptyBody} />
    ) : (
      <Message title={c.filteredEmptyTitle} body={c.filteredEmptyBody}>
        <button type="button" className="d-btn d-btn--sm" onClick={() => p.set(null)}>
          {c.clearFilters}
        </button>
      </Message>
    );
  }
  return <Table {...p} />;
}

export function Unmatched({ c, scope, scopeName, stores, allowed }: Readonly<Props>) {
  const [params, setParams] = useSearchParams();
  const filters = unmatchedFromSearch(params);
  const listParams = unmatchedParams(filters, scope.activeStoreId);
  const list = useUnknownItemPages(scope.tenantId, listParams);
  const selectionKey = JSON.stringify([scope.tenantId, listParams]);
  const selection = useSelection(selectionKey, list.rows);
  const storeName = useStoreName(stores, c);
  const reopen = useUnknownItemReopen(scope.tenantId);
  const waiting = useRateLimit().active;
  const [toast, setToast] = useState<ToastNote | null>(null);
  const done = useCallback(
    (text: string) => setToast((prev) => ({ text, seq: (prev?.seq ?? 0) + 1 })),
    [],
  );
  const clearToast = useCallback(() => setToast(null), []);
  const item = readableItemId(params.get(ITEM_PARAM));
  const rawItem = params.get(ITEM_PARAM);

  const set: SetFilters = (next, keep = null) => {
    setParams(unmatchedToSearch(next ?? unmatchedFromSearch(new URLSearchParams()), keep), {
      replace: true,
    });
  };
  const createHref =
    canCreateFromUnmatched(scope.role) && allowed.has("/unknown-items") ? "/unknown-items" : null;

  return (
    <div className="d-stack">
      <p className="d-muted d-prod-note">{c.lead}</p>
      <Filters c={c} scopeName={scopeName} filters={filters} set={set} />
      <UnmatchedBulk
        key={selectionKey}
        c={c}
        tenantId={scope.tenantId}
        selectedIds={[...selection.ids]}
        waiting={waiting}
        onClear={selection.clear}
        show={filters.status === "pending"}
      />
      <div className={rawItem ? "d-split d-prod-split" : undefined}>
        <div className="d-stack">
          <Body
            c={c}
            list={list}
            filters={filters}
            storeName={storeName}
            selection={selection}
            sel={item}
            params={params}
            set={set}
          />
        </div>
        {rawItem ? (
          <UnmatchedInspector
            key={rawItem}
            c={c}
            itemId={item}
            tenantId={scope.tenantId}
            storeInScope={scope.activeStoreId !== null}
            storeName={storeName}
            createHref={createHref}
            onClose={() => set(filters, null)}
            onFollow={(id) =>
              // The filters as they are when the answer lands, not when Reopen was pressed.
              setParams(
                (now) => {
                  const next = new URLSearchParams(now);
                  next.set(ITEM_PARAM, id);
                  return next;
                },
                { replace: true },
              )
            }
            onDone={done}
            reopen={reopen}
          />
        ) : null}
      </div>
      <SavedToast note={toast} onDone={clearToast} />
    </div>
  );
}
