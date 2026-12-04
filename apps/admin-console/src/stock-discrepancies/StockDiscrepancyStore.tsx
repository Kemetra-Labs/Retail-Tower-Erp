import { BackArrow } from "@/components/BackArrow";
import { Banner } from "@/components/Banner";
import { TableScrollRegion } from "@/components/DataTableScroll";
import { DetailPanel } from "@/components/DetailPanel";
import { GatedButton } from "@/components/GatedButton";
import { ListHeaderBand } from "@/components/ListHeaderBand";
import { ListState } from "@/components/ListState";
import { PageHeader } from "@/components/PageHeader";
import { SystemDetailNoAccess } from "@/components/SystemDetailNoAccess";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type MessageKey, useT } from "@/i18n";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import type { NegativeOnHandItem, StockSnapshotStatus } from "@/lib/stock-discrepancy-queries";
import { ScopeMismatchBanner } from "@/shell/ScopeMismatchBanner";
/**
 * RT-178 — one store's ERPNext negative on-hand items. Header: the API's
 * snapshot block ("ERPNext snapshot as of {readAt}", stale / no_snapshot /
 * no_warehouse_mapping / pending states). Table: product name or a "Not mapped"
 * badge, ERPNext Item ref, warehouse, the signed `quantity` string EXACTLY as
 * the API sent it (never parsed or float-formatted), and stock UOM. Static
 * ERPNext Desk guidance; no acknowledge, no re_sync / re_map, no ERPNext call.
 * "Request fresh snapshot" (owner / tenant_admin only) calls the existing
 * `triggerReconciliationRun`. A 404 renders as not-found.
 * RT-399: the quantity stays the exact API string, LTR-isolated and tabular.
 *
 * RT-1017 (v4.0): the page opens with the Ink band (group, the page title, one
 * scope line, and "Request fresh snapshot" as its one primary). The band shows
 * no store name and no facts: the page response serves neither (the snapshot's
 * own facts stay in the snapshot panel below). Notices and the snapshot panel
 * sit under the band; the negative items are one panel, shown when a snapshot
 * exists or rows were served; the Desk steps are a guide card.
 */
import { useState } from "react";
import { Link, useParams } from "react-router";
import { SnapshotStatusPanel } from "./SnapshotStatusPanel";
import { InlineLoadError, LoadMoreButton, TenantScopePrompt, useDiscrepancyScope } from "./shared";
import {
  type TriggerOutcome,
  canRequestSnapshot,
  outcomeBannerView,
  refreshBlockReason,
  statusView,
} from "./stockDiscrepancyLogic";
import {
  type StockDiscrepancyError,
  useRequestSnapshot,
  useStoreNegativeOnHand,
} from "./useStockDiscrepancies";
import "../shell/surface.css";
import "./stock-discrepancies.css";

type StoreData = ReturnType<typeof useStoreNegativeOnHand>;

function BackLink(): React.JSX.Element {
  const t = useT();
  return (
    <Link to="/stock-discrepancies" className="surface__back">
      <BackArrow /> {t("stock.store.back")}
    </Link>
  );
}

function DeskGuidance(): React.JSX.Element {
  const t = useT();
  return (
    <aside className="desk-guidance" aria-label={t("stock.desk.label")}>
      <h2 className="desk-guidance__title">{t("stock.desk.title")}</h2>
      <ul>
        <li>{t("stock.desk.receipt")}</li>
        <li>{t("stock.desk.count")}</li>
        <li>{t("stock.desk.noBlindEntry")}</li>
      </ul>
      <p>{t("stock.desk.note")}</p>
    </aside>
  );
}

/**
 * Refresh state: one `triggerReconciliationRun` per click, with its outcome
 * kept for the banner. The Idempotency-Key is minted here, once per click, and
 * passed to the mutation. A thrown request maps to the generic error outcome.
 */
function useSnapshotRequest(storeId: string | undefined) {
  const request = useRequestSnapshot(storeId);
  const [outcome, setOutcome] = useState<TriggerOutcome | null>(null);

  async function requestSnapshot(): Promise<void> {
    setOutcome(null);
    try {
      setOutcome(await request.mutateAsync(newIdempotencyKey()));
    } catch {
      setOutcome({ kind: "error" });
    }
  }

  return { isPending: request.isPending, outcome, requestSnapshot };
}

interface RefreshButtonProps {
  isPending: boolean;
  /** Why the button is disabled (no mapping / request pending), or null. */
  blockReason: MessageKey | null;
  onRequest: () => void;
}

/** "Request fresh snapshot" (owner / tenant_admin only). */
function RefreshButton({
  isPending,
  blockReason,
  onRequest,
}: Readonly<RefreshButtonProps>): React.JSX.Element {
  const t = useT();
  return (
    <div className="refresh-action">
      <GatedButton
        type="button"
        className="btn-primary"
        onClick={onRequest}
        disabled={isPending || blockReason !== null}
      >
        {isPending ? t("stock.refresh.requesting") : t("stock.refresh.action")}
      </GatedButton>
      {blockReason ? <small className="muted">{t(blockReason)}</small> : null}
    </div>
  );
}

/** Shown after a later page came from a newer snapshot and the list reloaded. */
function SnapshotChangedNotice({ show }: Readonly<{ show: boolean }>): React.JSX.Element | null {
  const t = useT();
  if (!show) return null;
  return <Banner variant="info" message={t("stock.store.snapshotChanged")} />;
}

function OutcomeBanner({
  outcome,
}: Readonly<{ outcome: TriggerOutcome | null }>): React.JSX.Element | null {
  const t = useT();
  const view = outcome ? outcomeBannerView(outcome) : null;
  if (!outcome || !view) return null;
  const requestId = "requestId" in outcome ? outcome.requestId : undefined;
  return <Banner variant={view.variant} message={t(view.messageKey)} requestId={requestId} />;
}

function ProductCell({ item }: Readonly<{ item: NegativeOnHandItem }>): React.JSX.Element {
  const t = useT();
  if (item.tenantProduct && item.mappingStatus === "mapped") {
    return <td>{item.tenantProduct.name}</td>;
  }
  return (
    <td>
      <span className="badge badge--warning" title={t("stock.items.notMappedTitle")}>
        {t("stock.items.notMapped")}
      </span>
    </td>
  );
}

function ItemRow({ item }: Readonly<{ item: NegativeOnHandItem }>): React.JSX.Element {
  return (
    <tr className="data-table__row">
      <ProductCell item={item} />
      <td>
        <code className="mono" dir="ltr">
          {item.erpnextItemRef.name}
        </code>
      </td>
      <td className="mono">
        <bdi dir="ltr">{item.erpnextWarehouseRef}</bdi>
      </td>
      {/* Exact-decimal string from the API — rendered verbatim, sign included,
          LTR-isolated so the minus sign stays in front in an RTL table. */}
      <td className="num mono" data-testid="negative-quantity">
        <bdi dir="ltr">{item.quantity}</bdi>
      </td>
      <td>{item.stockUom}</td>
    </tr>
  );
}

function ItemsTable({
  items,
}: Readonly<{ items: NegativeOnHandItem[] }>): React.JSX.Element | null {
  const t = useT();
  if (items.length === 0) return null;
  return (
    <TableScrollRegion>
      {(captionId) => (
        <table className="data-table stock-table">
          <caption id={captionId} className="data-table__caption">
            {t("stock.items.caption")}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t("stock.items.col.product")}</th>
              <th scope="col">{t("stock.items.col.erpnextItem")}</th>
              <th scope="col">{t("stock.items.col.warehouse")}</th>
              <th scope="col" className="num">
                {t("stock.items.col.quantity")}
              </th>
              <th scope="col">{t("stock.items.col.uom")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <ItemRow
                key={`${item.erpnextWarehouseRef}/${item.erpnextItemRef.name}`}
                item={item}
              />
            ))}
          </tbody>
        </table>
      )}
    </TableScrollRegion>
  );
}

/** "No items below zero" only when a snapshot exists — never for no-snapshot states (AC2). */
function NoNegativeItems({
  snapshot,
  itemCount,
}: Readonly<{ snapshot: StockSnapshotStatus; itemCount: number }>): React.JSX.Element | null {
  const t = useT();
  if (!statusView(snapshot.status).hasSnapshot || itemCount > 0) return null;
  return <ListState state="empty" emptyMessage={t("stock.items.empty")} />;
}

function StoreErrorView({ error }: Readonly<{ error: StockDiscrepancyError }>): React.JSX.Element {
  const t = useT();
  return (
    <div className="surface pl-scope pl-ops">
      <BackLink />
      {error.kind === "not-found" ? (
        <>
          <PageHeader title={t("stock.store.notFoundTitle")} />
          <Banner
            variant="danger"
            message={t("stock.store.notFound")}
            requestId={error.requestId}
          />
        </>
      ) : (
        <Banner variant="danger" message={t("stock.loadFailed")} requestId={error.requestId} />
      )}
    </div>
  );
}

function LoadingView(): React.JSX.Element {
  const t = useT();
  return (
    <div className="surface pl-scope pl-ops">
      <ListState state="loading" label={t("stock.store.loadingNoun")} />
    </div>
  );
}

interface StoreViewProps {
  storeId: string | undefined;
  snapshot: StockSnapshotStatus;
  data: StoreData;
  showRefresh: boolean;
}

/** A failed re-read or "Load more" under the rows, and the pager. */
function ItemsFoot({ data }: Readonly<{ data: StoreData }>): React.JSX.Element {
  const t = useT();
  return (
    <div className="stock-results__foot">
      <InlineLoadError error={data.inlineError} onRetry={data.retryInline} />
      <LoadMoreButton
        hasMore={data.hasMore}
        isFetching={data.isFetchingNextPage}
        label={t("stock.store.loadMore")}
        onLoadMore={data.loadMore}
      />
    </div>
  );
}

/**
 * The negative items as one panel, when a snapshot exists or rows were served:
 * with neither, the state notice above says the stock is unknown and no panel
 * claims otherwise (AC2).
 */
function ItemsSection({
  snapshot,
  data,
}: Readonly<{ snapshot: StockSnapshotStatus; data: StoreData }>): React.JSX.Element {
  const t = useT();
  // Rows the API served are always shown, whatever the status says.
  if (!statusView(snapshot.status).hasSnapshot && data.items.length === 0) {
    return <ItemsFoot data={data} />;
  }
  return (
    <DetailPanel title={t("stock.items.caption")} className="stock-results">
      <NoNegativeItems snapshot={snapshot} itemCount={data.items.length} />
      <ItemsTable items={data.items} />
      <ItemsFoot data={data} />
    </DetailPanel>
  );
}

function StoreView({
  storeId,
  snapshot,
  data,
  showRefresh,
}: Readonly<StoreViewProps>): React.JSX.Element {
  const t = useT();
  const refresh = useSnapshotRequest(storeId);
  return (
    <div className="surface surface--v4 pl-scope pl-ops">
      <BackLink />
      <ListHeaderBand
        group={t("shell.nav.section.stock")}
        title={t("shell.nav.stockDiscrepancies")}
        subtitle={t("stock.store.sub")}
        actions={
          showRefresh ? (
            <RefreshButton
              isPending={refresh.isPending}
              blockReason={refreshBlockReason(snapshot)}
              onRequest={() => void refresh.requestSnapshot()}
            />
          ) : null
        }
      />
      <OutcomeBanner outcome={refresh.outcome} />
      <SnapshotChangedNotice show={data.snapshotChanged} />
      <SnapshotStatusPanel snapshot={snapshot} />
      <div className="stock-store-grid">
        <ItemsSection snapshot={snapshot} data={data} />
        <DeskGuidance />
      </div>
    </div>
  );
}

export function StockDiscrepancyStore(): React.JSX.Element {
  const { storeId } = useParams();
  const { scope, role } = useDiscrepancyScope();
  if (!scope.tenantId) return <TenantScopePrompt />;
  if (!canSeeSystemDetail(role)) {
    return (
      <div className="pl-scope pl-ops">
        <SystemDetailNoAccess />
      </div>
    );
  }
  return (
    <>
      {/* A deep link to another store's view never switches scope (RT-268). */}
      <ScopeMismatchBanner storeId={storeId} />
      <StoreBody storeId={storeId} scope={scope} role={role} />
    </>
  );
}

function StoreBody({
  storeId,
  scope,
  role,
}: Readonly<{
  storeId: string | undefined;
  scope: ReturnType<typeof useDiscrepancyScope>["scope"];
  role: string | null;
}>): React.JSX.Element {
  const data = useStoreNegativeOnHand(scope, storeId);

  if (!scope.tenantId) return <TenantScopePrompt />;
  if (data.isLoading) return <LoadingView />;
  if (data.error) return <StoreErrorView error={data.error} />;
  if (!data.snapshot) return <div className="surface pl-scope pl-ops" />;
  return (
    <StoreView
      storeId={storeId}
      snapshot={data.snapshot}
      data={data}
      showRefresh={canRequestSnapshot(role)}
    />
  );
}
