import { storeCounts } from "@/lib/storeCounts";
import { type Store, useStoreList } from "@/lib/useStoreList";
import { Link, useSearchParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { usePanelDraft } from "../panel/draft";
import { useOpenCreated } from "../panel/useOpenCreated";
import { usePanel } from "../panel/usePanel";
import { InspectorFrame } from "../products/InspectorFrame";
import { Message } from "../products/parts";
import { Mono } from "../sales/writeParts";
import { ScrollRegion } from "../table";
import { Panel } from "../today/parts";
import { Button, Num, Segmented } from "../ui";
import { CreateStoreSheet } from "./StoreSheets";
import type { NetworkCopy } from "./copy";
import {
  type StoreFilters,
  type StoreState,
  canWriteStores,
  devicesOf,
  filterStores,
  isDefaultStoreFilters,
  storeFiltersOf,
  storePath,
  storeSearch,
} from "./logic";
import { Loading, type NetworkScope, StoreReadFailure, StoreStatePill, ZoneLabel } from "./parts";
import { OPENERS, STORE_NEW, isRosterPanel } from "./storeWriteLogic";
import "../products/products.css";
import "./network.css";

/**
 * RT-1779 (N1) the Stores view (RT-1747 section 3.1): the active tenant's whole roster (`GET
 * /stores`, unpaged, every member), filtered here by a search on name or code and a status, both in
 * the URL. The band counts the whole roster and shows only after a successful read; a failed read is
 * never "no stores". A row opens the inspector at `?sel=` (no request: it reads the loaded row);
 * its action is the Store page. RT-1796 (N3): owner and organization admin add a store in the side
 * sheet (`?panel=store-new`); the new store's page opens once it is created.
 */

const STATES: readonly StoreState[] = ["all", "active", "suspended"];

type SetFilters = (next: StoreFilters, sel?: string | null) => void;

function Filters({
  c,
  filters,
  set,
  onNew,
}: Readonly<{
  c: NetworkCopy;
  filters: StoreFilters;
  set: SetFilters;
  onNew: (() => void) | null;
}>) {
  return (
    <section className="d-panel d-prod-filters" aria-label={c.filters}>
      <form
        className="d-prod-search"
        // A filter is not unsaved work: the shell's dirty guard must not hold navigation for it.
        data-dirty-guard="off"
        // The search box filters as you type; Enter only must not reload the page.
        onSubmit={(e) => e.preventDefault()}
      >
        <label className="d-input d-input--search">
          <span className="d-sr">{c.search}</span>
          <input
            name="q"
            type="search"
            value={filters.q}
            placeholder={c.search}
            dir="auto"
            onChange={(e) => set({ ...filters, q: e.target.value })}
          />
        </label>
      </form>
      <div className="d-prod-chips">
        <Segmented
          label={c.stateLabel}
          value={filters.state}
          options={STATES.map((s) => ({
            value: s,
            label: s === "all" ? c.stateAll : s === "active" ? c.stateActive : c.stateSuspended,
          }))}
          onChange={(state) => set({ ...filters, state })}
        />
        {isDefaultStoreFilters(filters) ? null : (
          <button
            type="button"
            className="d-btn d-btn--text d-btn--sm"
            onClick={() => set({ q: "", state: "all" })}
          >
            {c.clearFilters}
          </button>
        )}
      </div>
      {onNew ? (
        <Button id="d-net-new" variant="primary" className="d-net-newbtn" onClick={onNew}>
          {c.newStore}
        </Button>
      ) : null}
    </section>
  );
}

/** Whole-roster figures, read only after the roster arrived (classic `storeCounts`). */
function Band({ c, rows }: Readonly<{ c: NetworkCopy; rows: readonly Store[] }>) {
  const shell = useCopy();
  const n = storeCounts(rows);
  return (
    <p className="d-net-band" aria-label={c.storesSummary}>
      <Num>{shell.storesCount(n.total)}</Num>
      <span aria-hidden="true">·</span>
      <Num>{c.activeCount(n.active)}</Num>
      <span aria-hidden="true">·</span>
      <Num>{c.suspendedCount(n.suspended)}</Num>
    </p>
  );
}

function Row({
  c,
  store,
  selected,
  filters,
}: Readonly<{ c: NetworkCopy; store: Store; selected: boolean; filters: StoreFilters }>) {
  const search = storeSearch(filters, store.id).toString();
  return (
    <tr data-sel={selected ? "" : undefined}>
      <td className="em d-net-name">
        <Link
          className="d-prod-rowlink"
          data-prod-row={store.id}
          to={{ search: `?${search}` }}
          replace
          aria-current={selected ? "true" : undefined}
        >
          <bdi dir="auto">{store.name}</bdi>
        </Link>
      </td>
      <td className="d-prod-hide-split">
        <Mono value={store.code} />
      </td>
      <td className="d-hide-sm d-prod-hide-split">
        <ZoneLabel c={c} zone={store.timezone} />
      </td>
      <td>
        <StoreStatePill c={c} store={store} />
      </td>
    </tr>
  );
}

function Table({
  c,
  rows,
  sel,
  filters,
}: Readonly<{
  c: NetworkCopy;
  rows: readonly Store[];
  sel: string | null;
  filters: StoreFilters;
}>) {
  return (
    <ScrollRegion caption={c.tStores}>
      <table className="d-table d-net-table">
        <caption className="d-sr">{c.tStores}</caption>
        <thead>
          <tr>
            <th scope="col">{c.colStore}</th>
            <th scope="col" className="d-prod-hide-split">
              {c.colCode}
            </th>
            <th scope="col" className="d-hide-sm d-prod-hide-split">
              {c.colZone}
            </th>
            <th scope="col">{c.stateLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <Row key={s.id} c={c} store={s} selected={sel === s.id} filters={filters} />
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function StoreInspector({
  c,
  store,
  onClose,
}: Readonly<{ c: NetworkCopy; store: Store; onClose: () => void }>) {
  const { adapter } = useShell();
  const devices = // The Devices view follows the nav gate of the device registry (`canReadDevices`).
    adapter.allowedPaths.has("/devices") ? devicesOf(store.id) : null;
  return (
    <InspectorFrame
      rowId={store.id}
      heading={
        <>
          <span className="d-sr">{c.inspectorStore}: </span>
          <bdi dir="auto">{store.name}</bdi>
        </>
      }
      closeLabel={c.close}
      onClose={onClose}
      footer={
        <>
          <Link className="d-btn d-btn--primary" to={storePath(store.id)}>
            {c.openStorePage}
          </Link>
          {devices ? (
            <Link className="d-btn" to={devices}>
              {c.devicesOfStore}
            </Link>
          ) : null}
        </>
      }
    >
      <dl className="d-kv">
        <dt>{c.stateLabel}</dt>
        <dd>
          <StoreStatePill c={c} store={store} />
        </dd>
        <dt>{c.colCode}</dt>
        <dd>
          <Mono value={store.code} />
        </dd>
        <dt>{c.colZone}</dt>
        <dd>
          <ZoneLabel c={c} zone={store.timezone} />
        </dd>
        <dt>{c.storeId}</dt>
        <dd>
          <Mono value={store.id} />
        </dd>
      </dl>
    </InspectorFrame>
  );
}

function Body({
  c,
  rows,
  filters,
  sel,
  set,
  role,
}: Readonly<{
  c: NetworkCopy;
  role: string | null;
  rows: readonly Store[];
  filters: StoreFilters;
  sel: string | null;
  set: SetFilters;
}>) {
  if (rows.length === 0) {
    const body = canWriteStores(role) ? c.storesEmptyBody : c.storesEmptyReadBody;
    return <Message title={c.storesEmptyTitle} body={body} />;
  }
  const shown = filterStores(rows, filters);
  const selected = sel ? rows.find((s) => s.id === sel) : undefined;
  return (
    <>
      <Band c={c} rows={rows} />
      <div className={selected ? "d-split d-prod-split" : undefined}>
        <Panel id="d-net-stores-h" title={c.tStores}>
          {shown.length === 0 ? (
            <div className="d-empty">
              <h3>{c.filteredEmptyTitle}</h3>
              <p>{c.filteredEmptyBody}</p>
              <button
                type="button"
                className="d-btn d-btn--sm"
                onClick={() => set({ q: "", state: "all" })}
              >
                {c.clearFilters}
              </button>
            </div>
          ) : (
            <Table c={c} rows={shown} sel={selected ? sel : null} filters={filters} />
          )}
        </Panel>
        {selected ? (
          <StoreInspector c={c} store={selected} onClose={() => set(filters, null)} />
        ) : null}
      </div>
    </>
  );
}

export function Stores({
  c,
  scope,
  note,
}: Readonly<{ c: NetworkCopy; scope: NetworkScope; note: (text: string) => void }>) {
  const [params, setParams] = useSearchParams();
  const filters = storeFiltersOf(params);
  const sel = params.get("sel");
  const list = useStoreList(scope.tenantId);
  const set: SetFilters = (next, keepSel = null) => {
    const search = storeSearch(next, keepSel);
    // An open sheet stays open whatever the filters do.
    const open = params.get("panel");
    if (open) search.set("panel", open);
    setParams(search, { replace: true });
  };
  const writer = canWriteStores(scope.role) && scope.tenantId !== null;
  const shows = (v: string) => writer && isRosterPanel(v);
  const panel = usePanel(OPENERS, shows);
  const draft = usePanelDraft(panel, shows);
  const openCreated = useOpenCreated(STORE_NEW);
  const { adapter } = useShell();

  let body: React.ReactNode;
  if (list.isLoading) body = <Loading label={c.loadingStores} height={320} />;
  else if (list.result?.kind === "rows") {
    body = (
      <Body c={c} role={scope.role} rows={list.result.rows} filters={filters} sel={sel} set={set} />
    );
  } else if (list.result?.kind === "error" || list.isError) {
    body = (
      <StoreReadFailure
        c={c}
        render={list.result?.kind === "error" ? list.result.render : null}
        retry={list.refetch}
        notAvailable={c.storesNotAvailable}
      />
    );
  } else body = null;

  return (
    <div className="d-stack">
      <Filters
        c={c}
        filters={filters}
        set={(next) => set(next, sel)}
        onNew={writer ? () => panel.open(STORE_NEW) : null}
      />
      {body}
      {writer && scope.tenantId && panel.panel === STORE_NEW ? (
        <CreateStoreSheet
          c={c}
          tenantId={scope.tenantId}
          tenantName={adapter.tenantName}
          draft={draft}
          onClose={panel.close}
          onCreated={(id, name) => {
            note(c.storeCreated(name));
            openCreated(storePath(id));
          }}
        />
      ) : null}
    </div>
  );
}
