import { useT } from "@/i18n";
import type {
  ErpnextItemMapping,
  ErpnextTransitWarehouseMapping,
  ErpnextWarehouseMapping,
} from "@/lib/erp-mapping-queries";
import { parseStateFilter, purposeKey, sourceKey, stateView } from "@/lib/erpMappingLogic";
import {
  type ListView,
  type TransitView,
  useItemMappings,
  useTransitWarehouseMapping,
  useWarehouseMappings,
} from "@/lib/useErpMappings";
import type { SetParams } from "../panel/useSetParams";
import { FilterSelect } from "../sales/writeParts";
import type { ScopeStoreRow } from "../types";
import { type CursorList, QueueBody } from "./Queue";
import type { BooksCopy } from "./copy";
import { BooksPanel, FailureBlock, Loading, Mono, StatusPill, StoreName, When } from "./parts";

/**
 * RT-1787 (Books B2) the Links view (RT-1746 plan 2.2, 3.1): the tenant's ERPNext item links
 * (`?state=suggested|confirmed`), store warehouses and the transit warehouse, on the classic reads
 * (`lib/useErpMappings`). Read only: the writes (suggest, confirm, retire, set) come in W2 and stay
 * in the current console until then. Ids and references are shown as received, direction-isolated;
 * a warehouse link for a store outside the caller's list reads "unknown store" with its id.
 */
interface Props {
  c: BooksCopy;
  tenantId: string | null;
  stores: readonly ScopeStoreRow[];
  params: URLSearchParams;
  set: SetParams;
}

/** A mapping list in the shape the Books list parts take. */
function cursorOf<T>(view: ListView<T>): CursorList<T> {
  return {
    rows: view.rows,
    isLoading: view.isLoading,
    error: view.failure,
    inlineError: view.moreFailure ?? view.staleFailure,
    hasMore: view.hasMore,
    isFetchingNextPage: view.loadingMore,
    loadMore: view.loadMore,
    // A failed page is read again; any other failure re-reads the list.
    retry: view.moreFailure ? view.loadMore : view.retry,
  };
}

function ItemRow({ row }: Readonly<{ row: ErpnextItemMapping }>) {
  const t = useT();
  const source = sourceKey(row.suggestion_source);
  return (
    <tr>
      <td className="em">
        <Mono value={row.tenant_product_id} />
      </td>
      <td>
        <Mono value={row.erpnext_item_ref} />
      </td>
      <td>
        <StatusPill view={stateView(row.state)} />
      </td>
      <td className="d-hide-sm">{source ? t(source) : <Mono value={row.suggestion_source} />}</td>
      <td className="d-hide-sm">
        <When none="erp.map.notYet" at={row.suggested_at} />
      </td>
      <td>
        <When none="erp.map.notYet" at={row.confirmed_at} />
      </td>
    </tr>
  );
}

function Items({ c, tenantId, params, set }: Readonly<Omit<Props, "stores">>): React.JSX.Element {
  const t = useT();
  const state = parseStateFilter(params.get("state"));
  const list = useItemMappings(tenantId, state, true);
  return (
    <BooksPanel
      id="d-books-items-h"
      title={t("erp.map.items.title")}
      note={t("erp.map.items.note")}
    >
      <FilterSelect
        className="d-books-sel"
        label={t("erp.map.items.filter")}
        value={state}
        onChange={(v) => set({ state: v || null })}
        options={[
          ["", t("erp.map.items.filter.all")],
          ["suggested", t("erp.map.items.filter.suggested")],
          ["confirmed", t("erp.map.items.filter.confirmed")],
        ]}
      />
      <QueueBody
        c={c}
        list={cursorOf(list)}
        caption={t("erp.map.items.title")}
        empty={
          <div className="d-empty">
            <h3>{state ? c.filteredEmpty : c.itemsEmpty}</h3>
            {state ? (
              <button
                type="button"
                className="d-btn d-btn--sm"
                onClick={() => set({ state: null })}
              >
                {c.clearFilters}
              </button>
            ) : null}
          </div>
        }
        head={[
          t("erp.map.items.col.product"),
          t("erp.map.items.col.item"),
          t("erp.map.items.col.state"),
          [t("erp.map.items.col.source"), "d-hide-sm"],
          [t("erp.map.items.col.suggestedAt"), "d-hide-sm"],
          t("erp.map.items.col.confirmedAt"),
        ]}
        row={(row) => <ItemRow key={row.id} row={row} />}
      />
    </BooksPanel>
  );
}

function WarehouseRow({
  c,
  row,
  stores,
}: Readonly<{ c: BooksCopy; row: ErpnextWarehouseMapping; stores: readonly ScopeStoreRow[] }>) {
  const t = useT();
  const purpose = purposeKey(row.purpose);
  return (
    <tr>
      <td className="em">
        <StoreName c={c} stores={stores} id={row.store_id} />
      </td>
      <td>{purpose ? t(purpose) : <Mono value={row.purpose} />}</td>
      <td>
        <Mono value={row.erpnext_warehouse_ref} />
      </td>
      <td className="d-hide-sm">
        <When none="erp.map.notYet" at={row.set_at} />
      </td>
    </tr>
  );
}

function Warehouses({
  c,
  tenantId,
  stores,
}: Readonly<Pick<Props, "c" | "tenantId" | "stores">>): React.JSX.Element {
  const t = useT();
  const list = useWarehouseMappings(tenantId, true);
  return (
    <BooksPanel id="d-books-wh-h" title={t("erp.map.wh.title")} note={t("erp.map.wh.note")}>
      <QueueBody
        c={c}
        list={cursorOf(list)}
        caption={t("erp.map.wh.title")}
        empty={<p className="d-muted">{t("erp.map.wh.empty")}</p>}
        head={[
          t("erp.map.wh.col.store"),
          t("erp.map.wh.col.purpose"),
          t("erp.map.wh.col.warehouse"),
          [t("erp.map.wh.col.setAt"), "d-hide-sm"],
        ]}
        row={(row) => <WarehouseRow key={row.id} c={c} row={row} stores={stores} />}
      />
    </BooksPanel>
  );
}

function ActiveTransit({ mapping }: Readonly<{ mapping: ErpnextTransitWarehouseMapping }>) {
  const t = useT();
  return (
    <dl className="d-kv">
      <dt>{t("erp.map.wh.col.warehouse")}</dt>
      <dd>
        <Mono value={mapping.erpnext_warehouse_ref} />
      </dd>
      <dt>{t("erp.map.wh.col.setAt")}</dt>
      <dd>
        <When none="erp.map.notYet" at={mapping.set_at} />
      </dd>
    </dl>
  );
}

function TransitBody({ c, view }: Readonly<{ c: BooksCopy; view: TransitView }>) {
  if (view.isLoading) return <Loading c={c} />;
  if (view.failure) return <FailureBlock c={c} failure={view.failure} retry={view.retry} />;
  if (view.mapping === undefined) return null;
  return (
    <>
      {view.mapping ? (
        <ActiveTransit mapping={view.mapping} />
      ) : (
        <p className="d-muted">{c.transitNone}</p>
      )}
      {/* A failed re-read keeps the earlier answer on screen and says so. */}
      {view.staleFailure ? (
        <FailureBlock c={c} failure={view.staleFailure} retry={view.retry} />
      ) : null}
    </>
  );
}

function Transit({ c, tenantId }: Readonly<Pick<Props, "c" | "tenantId">>): React.JSX.Element {
  const t = useT();
  const view = useTransitWarehouseMapping(tenantId);
  return (
    <BooksPanel
      id="d-books-transit-h"
      title={t("erp.map.transit.title")}
      note={t("erp.map.transit.note")}
    >
      <TransitBody c={c} view={view} />
    </BooksPanel>
  );
}

export function Links({ c, tenantId, stores, params, set }: Readonly<Props>): React.JSX.Element {
  return (
    <div className="d-stack">
      <p className="d-muted d-books-lead">
        {c.tenantWide} {c.changesClassic}
      </p>
      <Items c={c} tenantId={tenantId} params={params} set={set} />
      <Warehouses c={c} tenantId={tenantId} stores={stores} />
      <Transit c={c} tenantId={tenantId} />
    </div>
  );
}
