import { UUID_PATTERN } from "@/lib/backend-envelope";
import {
  type SaleFilters,
  buildListQuery,
  emptyFilters,
  validateFilters,
} from "@/sales-core/saleFilters";
import { ERP_STATES } from "@/sales-core/saleFilters";
import { erpStateKey } from "@/sales-core/saleLogic";
import { salesInsightOf } from "@/sales-core/salesInsight";
import { type SaleScope, useSaleList } from "@/sales-core/useSales";
import { useId } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { type SetParams, useSetParams } from "../panel/useSetParams";
import { ScrollRegion } from "../table";
import { shortRef, timeLabel } from "../today/format";
import { Panel } from "../today/parts";
import type { ScopeStoreRow, ScopeStores } from "../types";
import { Pill, type PillKind } from "../ui";
import { LoadMoreButton } from "../workspace";
import { RecordPanel } from "./RecordPanel";
import type { SalesCopy } from "./copy";
import { Amt, FailurePanel, Loading } from "./parts";

/**
 * RT-1729 Receipts (RT-1723 section 4): one store at a time, because `consoleListSales` requires a
 * store. With several stores in scope and none chosen, the view asks for one and never shows a
 * tenant-wide list. Paging is keyset: "N shown" and Load more, no total, no page numbers. Posting and
 * sync columns and filters are for system-detail roles only (D10). Reads happen on view load, filter
 * apply, Load more and opening a record: no prefetch and no polling (every read is audited).
 */
interface Props {
  c: SalesCopy;
  scope: SaleScope;
  sys: boolean;
  stores: readonly ScopeStoreRow[];
  /** Where the store directory stands: a `store` in the URL is queried only once it is verified in it. */
  storesState: ScopeStores["state"];
  storesRetry: () => void;
  /** Today's business date to start on (the later of UTC and this device's day). */
  today: string;
  /** Allowed console destinations (existing navigation gates). */
  allowed: ReadonlySet<string>;
}

const ERP_KIND: Record<string, PillKind> = {
  posted: "ok",
  pending: "info",
  failed: "crit",
  before_books_start: "info",
};

function erpLabel(c: SalesCopy, state: string): string {
  switch (erpStateKey({ erpPostingState: state })) {
    case "sales.erp.posted":
      return c.erpPosted;
    case "sales.erp.pending":
      return c.erpPending;
    case "sales.erp.failed":
      return c.erpFailed;
    case "sales.erp.beforeBooksStart":
      return c.erpBeforeStart;
    default:
      return c.erpUnknown;
  }
}

function returnLabel(c: SalesCopy, state: string): string | null {
  if (state === "none") return null;
  return state === "partial" ? c.returnPartial : state === "full" ? c.returnFull : c.syncUnknown;
}

function syncLabel(c: SalesCopy, state: string): string {
  switch (state) {
    case "captured":
      return c.syncCaptured;
    case "synced":
      return c.syncSynced;
    case "failed-retryable":
      return c.syncRetry;
    case "failed-needs-repair":
      return c.syncRepair;
    default:
      return c.syncUnknown;
  }
}

function filtersOf(params: URLSearchParams, storeId: string, today: string): SaleFilters {
  const date = params.get("date") || today;
  const pick = <T extends string>(key: string, ok: readonly T[]): T | "" => {
    const v = params.get(key);
    return ok.includes(v as T) ? (v as T) : "";
  };
  return {
    ...emptyFilters(),
    storeId,
    fromDate: date,
    toDate: date,
    saleNumber: params.get("number") ?? "",
    voided: pick("voided", ["true", "false"] as const),
    returnState: pick("returns", ["none", "partial", "full"] as const),
    syncStatus: pick("sync", [
      "captured",
      "synced",
      "failed-retryable",
      "failed-needs-repair",
    ] as const),
    erpState: pick("erp", ERP_STATES),
    // RT-1838: the cashier exceptions drill-down; anything but a user id is ignored, never sent.
    operatorUserId: operatorOf(params),
  };
}

/** The `operator` in the URL when it is a user id (console-sales 1.5.0-draft `operator_user_id`). */
function operatorOf(params: URLSearchParams): string | undefined {
  const v = params.get("operator");
  return v && UUID_PATTERN.test(v) ? v : undefined;
}

function Select({
  label,
  value,
  onChange,
  options,
}: Readonly<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: ReadonlyArray<readonly [string, string]>;
}>): React.JSX.Element {
  return (
    <label className="d-input d-sales-sel">
      <span className="d-muted">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * The store the view reads: the shell's active store, else the one in the URL, but only once it is
 * verified to be a store of this scope. Until the directory has loaded, and when it does not list the
 * store (an old link, another scope), no store is read: the URL is never trusted on its own.
 */
export function shownStore(
  active: string | null,
  fromUrl: string | null,
  stores: readonly ScopeStoreRow[],
): string {
  if (active) return active;
  if (!fromUrl) return "";
  return stores.some((s) => s.id.toLowerCase() === fromUrl.toLowerCase()) ? fromUrl : "";
}

type ListView = ReturnType<typeof useSaleList>;

function StorePicker({
  c,
  stores,
  set,
}: Readonly<{ c: SalesCopy; stores: readonly ScopeStoreRow[]; set: SetParams }>) {
  return (
    <section className="d-panel" aria-labelledby="d-sales-pick-h">
      <div className="d-empty">
        <h3 id="d-sales-pick-h">{c.pickStoreTitle}</h3>
        <p>{c.pickStoreBody}</p>
        <div className="d-sales-pick">
          {stores.map((s) => (
            <button
              key={s.id}
              type="button"
              className="d-chip"
              onClick={() => set({ store: s.id })}
            >
              <bdi>{s.name ?? shortRef(s.id)}</bdi>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function SystemFilters({
  c,
  filters,
  set,
}: Readonly<{ c: SalesCopy; filters: SaleFilters; set: SetParams }>) {
  return (
    <>
      <Select
        label={c.filterSync}
        value={filters.syncStatus}
        onChange={(v) => set({ sync: v || null })}
        options={[
          ["", c.any],
          ["captured", c.syncCaptured],
          ["synced", c.syncSynced],
          ["failed-retryable", c.syncRetry],
          ["failed-needs-repair", c.syncRepair],
        ]}
      />
      <Select
        label={c.filterPosting}
        value={filters.erpState}
        onChange={(v) => set({ erp: v || null })}
        options={[
          ["", c.any],
          ["posted", c.erpPosted],
          ["pending", c.erpPending],
          ["failed", c.erpFailed],
          ["unknown", c.erpUnknown],
          ["before_books_start", c.erpBeforeStart],
        ]}
      />
    </>
  );
}

/**
 * RT-1838: the list is narrowed to one cashier (the cashier exceptions drill-down). Said in words with
 * a way back to every cashier; the name comes from the receipts themselves, else a neutral short id.
 */
function CashierLine({
  c,
  operator,
  rows,
  set,
}: Readonly<{ c: SalesCopy; operator: string; rows: readonly ReceiptItem[]; set: SetParams }>) {
  const same = (id: string | null) => id?.toLowerCase() === operator.toLowerCase();
  const name = rows.find((r) => same(r.operator.userRef) && r.operator.displayName)?.operator
    .displayName;
  return (
    <output className="d-linebanner d-sales-cashier">
      <Ic name="info" />
      <span>
        {c.cashierOnly}{" "}
        {name ? (
          <bdi>{name}</bdi>
        ) : (
          <>
            {c.cashierUnnamed}{" "}
            <bdi dir="ltr" className="d-mono">
              {shortRef(operator)}
            </bdi>
          </>
        )}
      </span>
      <span className="sp" />
      <button type="button" className="d-btn d-btn--sm" onClick={() => set({ operator: null })}>
        {c.cashierAll}
      </button>
    </output>
  );
}

/** RT-1813: the header's scope is all stores, but this page reads the one chosen here. */
function OneStoreNote({
  c,
  storeId,
  stores,
  active,
}: Readonly<{
  c: SalesCopy;
  storeId: string;
  stores: readonly ScopeStoreRow[];
  /** The header's store; null when it says all stores. Only then, with more than one, is it said. */
  active: string | null;
}>) {
  if (active !== null || stores.length < 2) return null;
  const name = stores.find((s) => s.id === storeId)?.name ?? shortRef(storeId);
  return <p className="d-muted">{c.oneStoreNote(name)}</p>;
}

function FilterBar({
  c,
  sys,
  filters,
  storeId,
  fixedStore,
  stores,
  set,
}: Readonly<{
  c: SalesCopy;
  sys: boolean;
  filters: SaleFilters;
  storeId: string;
  fixedStore: boolean;
  stores: readonly ScopeStoreRow[];
  set: SetParams;
}>) {
  const hintId = useId();
  return (
    <form
      className="d-sales-filters"
      // Filters write the URL; they are not unsaved work for the shell's leave guard (RT-1809).
      data-dirty-guard="off"
      onSubmit={(e) => {
        e.preventDefault();
        const v = new FormData(e.currentTarget).get("number");
        set({ number: typeof v === "string" ? v.trim() || null : null });
      }}
    >
      {fixedStore ? null : (
        <Select
          label={c.store}
          value={storeId}
          onChange={(v) => set({ store: v })}
          options={stores.map((s) => [s.id, s.name ?? shortRef(s.id)] as const)}
        />
      )}
      <label className="d-input d-sales-sel">
        <span className="d-muted">{c.date}</span>
        <input
          type="date"
          value={filters.fromDate}
          onChange={(e) => e.target.value && set({ date: e.target.value })}
        />
      </label>
      <label className="d-input d-input--search d-sales-num">
        <span className="d-sr">{c.searchLabel}</span>
        <input
          key={filters.saleNumber}
          name="number"
          defaultValue={filters.saleNumber}
          placeholder={c.searchLabel}
          maxLength={96}
          dir="ltr"
          aria-describedby={hintId}
        />
      </label>
      <button type="submit" className="d-btn d-btn--sm">
        {c.searchGo}
      </button>
      {filters.saleNumber ? (
        <button
          type="button"
          className="d-btn d-btn--text d-btn--sm"
          onClick={() => set({ number: null })}
        >
          {c.searchClear}
        </button>
      ) : null}
      {/* RT-1813: outside the field and its label: the number search reads the chosen day only. */}
      <span id={hintId} className="d-muted d-sales-hint">
        {c.searchDayHint}
      </span>
      <Select
        label={c.filterVoided}
        value={filters.voided}
        onChange={(v) => set({ voided: v || null })}
        options={[
          ["", c.any],
          ["true", c.yes],
          ["false", c.no],
        ]}
      />
      <Select
        label={c.filterReturns}
        value={filters.returnState}
        onChange={(v) => set({ returns: v || null })}
        options={[
          ["", c.any],
          ["none", c.returnNone],
          ["partial", c.returnPartial],
          ["full", c.returnFull],
        ]}
      />
      {sys ? <SystemFilters c={c} filters={filters} set={set} /> : null}
    </form>
  );
}

type ReceiptItem = ListView["rows"][number];

function StateCell({ c, r, sys }: Readonly<{ c: SalesCopy; r: ReceiptItem; sys: boolean }>) {
  const ret = returnLabel(c, r.returnState);
  const unsynced = sys && r.syncStatus !== "synced";
  return (
    <td>
      {r.voided ? <Pill kind="warn">{c.voidedTag}</Pill> : null}
      {ret ? <Pill kind="info">{ret}</Pill> : null}
      {unsynced ? <Pill kind="unknown">{syncLabel(c, r.syncStatus)}</Pill> : null}
      {/* RT-1813: nothing to flag says so, never an empty cell (not "completed": the sync and
          posting states live in their own columns or are not shown to this role). */}
      {r.voided || ret || unsynced ? null : (
        <>
          <span className="d-muted" aria-hidden="true">
            —
          </span>
          <span className="d-sr">{c.stateNormal}</span>
        </>
      )}
    </td>
  );
}

function ReceiptRow({
  c,
  r,
  sys,
  selected,
  params,
}: Readonly<{
  c: SalesCopy;
  r: ReceiptItem;
  sys: boolean;
  selected: boolean;
  params: URLSearchParams;
}>) {
  const next = new URLSearchParams(params);
  next.set("sel", r.saleRef);
  return (
    <tr data-sel={selected ? "" : undefined}>
      <td className="em">
        <Link
          className="d-sales-reclink"
          to={{ search: `?${next.toString()}` }}
          replace
          aria-current={selected ? "true" : undefined}
        >
          <bdi className="d-mono">{r.saleNumber ?? shortRef(r.saleRef)}</bdi>
        </Link>
      </td>
      <td>
        <span className="d-num">{timeLabel(Date.parse(r.occurredAt))}</span>
      </td>
      <td className="d-hide-sm">{r.device.label ?? "—"}</td>
      <td className="d-hide-sm">{r.operator.displayName ?? c.noName}</td>
      <td className="r em">
        <Amt value={r.posTotal} code={r.currencyCode} />
      </td>
      <StateCell c={c} r={r} sys={sys} />
      {sys ? (
        <td>
          <Pill kind={ERP_KIND[r.erpPostingState] ?? "unknown"}>
            {erpLabel(c, r.erpPostingState)}
          </Pill>
        </td>
      ) : null}
    </tr>
  );
}

function ListFoot({ c, list }: Readonly<{ c: SalesCopy; list: ListView }>) {
  return (
    <div className="d-tfoot d-sales-foot">
      <span className="d-muted">
        <span className="d-tnum">{c.shown(list.rows.length)}</span>
        {list.ended ? ` · ${c.endOfList}` : ""}
      </span>
      {list.inlineError ? (
        <button type="button" className="d-btn d-btn--sm" onClick={list.retry}>
          {c.retry}
        </button>
      ) : null}
      {list.hasMore ? (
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

function ReceiptsTable({
  c,
  sys,
  list,
  sel,
  params,
}: Readonly<{
  c: SalesCopy;
  sys: boolean;
  list: ListView;
  sel: string | null;
  params: URLSearchParams;
}>) {
  return (
    <Panel id="d-sales-rec-h" title={c.tReceipts}>
      <ScrollRegion caption={c.tReceipts} className="d-sales-tablewrap">
        <table className="d-table">
          <caption className="d-sr">{c.tReceipts}</caption>
          <thead>
            <tr>
              <th>{c.receipt}</th>
              <th>{c.time}</th>
              <th className="d-hide-sm">{c.till}</th>
              <th className="d-hide-sm">{c.cashier}</th>
              <th className="r">{c.total}</th>
              <th>{c.state}</th>
              {sys ? <th>{c.posting}</th> : null}
            </tr>
          </thead>
          <tbody>
            {list.rows.map((r) => (
              <ReceiptRow
                key={r.saleRef}
                c={c}
                r={r}
                sys={sys}
                selected={sel === r.saleRef}
                params={params}
              />
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <ListFoot c={c} list={list} />
    </Panel>
  );
}

function ReceiptsBody({
  c,
  sys,
  valid,
  list,
  sel,
  params,
}: Readonly<{
  c: SalesCopy;
  sys: boolean;
  valid: boolean;
  list: ListView;
  sel: string | null;
  params: URLSearchParams;
}>) {
  if (!valid) {
    return (
      <section className="d-panel d-sales-refused" role="alert">
        <p className="d-muted">{c.rangeProblem}</p>
      </section>
    );
  }
  if (list.isLoading) return <Loading c={c} height={240} />;
  if (list.error) {
    return (
      <FailurePanel
        c={c}
        failure={{ kind: list.error.kind, requestId: list.error.requestId }}
        retry={list.retry}
        label={c.tReceipts}
      />
    );
  }
  if (list.rows.length === 0 && list.ended) {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <h3>{c.noReceiptsTitle}</h3>
          <p>{c.noReceiptsBody}</p>
        </div>
      </section>
    );
  }
  return <ReceiptsTable c={c} sys={sys} list={list} sel={sel} params={params} />;
}

function InsightBanner({
  c,
  count,
  filtered,
  set,
}: Readonly<{ c: SalesCopy; count: number; filtered: boolean; set: SetParams }>) {
  return (
    <output className="d-linebanner d-linebanner--warn">
      <Ic name="alert" />
      <span>{c.insight(count)}</span>
      <span className="sp" />
      {/* RT-1808: the failed receipts are these very rows (never Repair, the capture-sync queue):
          narrow the list to them, so each keeps its number and opens its own record panel. */}
      {filtered ? null : (
        <button type="button" className="d-btn d-btn--sm" onClick={() => set({ erp: "failed" })}>
          {c.openQueue}
        </button>
      )}
    </output>
  );
}

export function Receipts({
  c,
  scope,
  sys,
  stores,
  storesState,
  storesRetry,
  today,
  allowed,
}: Readonly<Props>): React.JSX.Element {
  const [params, set] = useSetParams();
  const storeId = shownStore(scope.activeStoreId, params.get("store"), stores);

  const filters = filtersOf(params, storeId, today);
  const errors = validateFilters(filters);
  const valid = storeId !== "" && Object.keys(errors).length === 0;
  const list = useSaleList(scope, valid ? buildListQuery(filters) : null);
  const sel = params.get("sel");
  const insight = sys ? salesInsightOf(list.rows) : null;

  if (storeId === "") {
    // A store in the URL that is not verified yet: wait for the directory, never query it.
    if (params.get("store") && storesState === "loading") return <Loading c={c} height={240} />;
    if (params.get("store") && storesState === "error") {
      return (
        <FailurePanel c={c} failure={{ kind: "server" }} retry={storesRetry} label={c.tReceipts} />
      );
    }
    return <StorePicker c={c} stores={stores} set={set} />;
  }

  return (
    <div className="d-stack">
      <FilterBar
        c={c}
        sys={sys}
        filters={filters}
        storeId={storeId}
        fixedStore={scope.activeStoreId !== null}
        stores={stores}
        set={set}
      />
      <OneStoreNote c={c} storeId={storeId} stores={stores} active={scope.activeStoreId} />
      {filters.operatorUserId ? (
        <CashierLine c={c} operator={filters.operatorUserId} rows={list.rows} set={set} />
      ) : null}
      {insight && insight.kind === "failedPosting" ? (
        <InsightBanner
          c={c}
          count={insight.count}
          filtered={filters.erpState === "failed"}
          set={set}
        />
      ) : null}
      <div className={sel ? "d-sales-split" : undefined}>
        <div className="d-stack">
          <ReceiptsBody c={c} sys={sys} valid={valid} list={list} sel={sel} params={params} />
        </div>
        {sel ? (
          <RecordPanel
            key={sel}
            c={c}
            storeId={storeId}
            scope={scope}
            sys={sys}
            saleRef={sel}
            allowed={allowed}
            onClose={() => set({ sel: null }, true)}
          />
        ) : null}
      </div>
    </div>
  );
}
