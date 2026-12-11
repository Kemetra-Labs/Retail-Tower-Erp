import { useOverviewSession } from "@/attention/useOverviewPanels";
import type { Locale } from "@/i18n";
import type { NegativeOnHandItem, StockSnapshotStatus } from "@/lib/stock-discrepancy-queries";
import {
  type TriggerOutcome,
  asOfTime,
  canRequestSnapshot,
  formatStaleAfter,
  isPendingOverdue,
  outcomeBannerView,
  refreshBlockReason,
  statusView,
} from "@/stock-core/stockDiscrepancyLogic";
import {
  type StockDiscrepancyError,
  useSnapshotRequest,
  useStoreNegativeOnHand,
} from "@/stock-core/useStockDiscrepancies";
import { Link } from "react-router";
import { fmtQty } from "../quantity";
import { ScrollRegion } from "../table";
import { useTodayCopy } from "../today/copy";
import { dateTimeLabel, fmtInt } from "../today/format";
import { Panel, ReadError } from "../today/parts";
import { Pill } from "../ui";
import { statusPill } from "./Differences";
import { type StockCopy, useStockCopy } from "./copy";
import { Loading, Note } from "./parts";

/**
 * RT-1733 Differences, one store (RT-1724 section 4): the snapshot panel, "Request fresh snapshot"
 * over the existing hook (owner and tenant admin, needs a warehouse mapping, one idempotency key per
 * click) and the items below zero in that snapshot. "No item is below zero" is said only when a
 * snapshot exists. Nothing is recomputed: statuses, counts and quantities are the server's.
 */
function outcomeText(c: StockCopy, o: TriggerOutcome): string | null {
  const v = outcomeBannerView(o);
  if (!v) return null;
  if (o.kind === "not-found") return c.outcomeNotFound;
  if (o.kind === "key-conflict") return c.outcomeKeyConflict;
  return c.outcomeError;
}

function SnapshotPanel({
  c,
  snapshot,
  locale,
}: Readonly<{ c: StockCopy; snapshot: StockSnapshotStatus; locale: Locale }>) {
  const asOf = asOfTime(snapshot);
  const pill = statusPill(c, snapshot.status);
  const pending = snapshot.pendingRequest;
  const view = statusView(snapshot.status);
  return (
    <Panel id="d-stock-snap-h" title={c.snapshot} aside={<Pill kind={pill.kind}>{pill.text}</Pill>}>
      <div className="d-stock-snap">
        <p>
          {asOf ? <span className="d-tnum">{c.asOf(dateTimeLabel(asOf, locale))}</span> : c.unknown}
        </p>
        <dl className="d-stock-meta">
          {snapshot.erpnextWarehouseRef ? (
            <div>
              <dt>{c.warehouse}</dt>
              <dd>
                <bdi dir="ltr" className="d-mono">
                  {snapshot.erpnextWarehouseRef}
                </bdi>
              </dd>
            </div>
          ) : null}
          {snapshot.recordedAt ? (
            <div>
              <dt>{c.recordedAt}</dt>
              <dd className="d-tnum">{dateTimeLabel(snapshot.recordedAt, locale)}</dd>
            </div>
          ) : null}
          {snapshot.reportedEntryCount !== null ? (
            <div>
              <dt>{c.entryCount}</dt>
              <dd className="d-num">{fmtInt(snapshot.reportedEntryCount)}</dd>
            </div>
          ) : null}
        </dl>
        {snapshot.status === "stale" ? (
          <Note tone="warn">
            {c.staleNotice(formatStaleAfter(snapshot.staleAfterSeconds, locale))}
          </Note>
        ) : null}
        {snapshot.status === "no_snapshot" ? <Note>{c.noSnapshotNotice}</Note> : null}
        {snapshot.status === "no_warehouse_mapping" ? <Note>{c.noMappingNotice}</Note> : null}
        {pending ? (
          <div className="d-stock-pending">
            <Pill kind="info">{c.pending}</Pill>{" "}
            <span>{c.requestedAt(dateTimeLabel(pending.requestedAt, locale))}</span>
            {isPendingOverdue(pending, Date.now()) ? (
              <p className="d-muted">{view.hasSnapshot ? c.overdueWithPrevious : c.overdue}</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

function blockText(c: StockCopy, snapshot: StockSnapshotStatus): string | null {
  const reason = refreshBlockReason(snapshot);
  if (reason === null) return null;
  return reason === "stock.refresh.blocked.noMapping" ? c.blockedNoMapping : c.blockedPending;
}

function StoreFailure({
  c,
  error,
  retry,
}: Readonly<{ c: StockCopy; error: StockDiscrepancyError; retry: () => void }>) {
  const today = useTodayCopy();
  if (error.kind === "not-found") {
    return (
      <section className="d-panel">
        <div className="d-empty">
          <h3>{c.storeNotFoundTitle}</h3>
          <p>{c.storeNotFoundBody}</p>
        </div>
      </section>
    );
  }
  return (
    <section className="d-panel" aria-label={c.tDiff}>
      <ReadError c={today} requestId={error.requestId} retry={retry} />
    </section>
  );
}

type StoreData = ReturnType<typeof useStoreNegativeOnHand>;

function Pager({ c, data }: Readonly<{ c: StockCopy; data: StoreData }>) {
  if (!data.inlineError && !data.hasMore) return null;
  return (
    <div className="d-stock-foot">
      {data.inlineError ? (
        <button type="button" className="d-btn d-btn--sm" onClick={data.retryInline}>
          {c.retry}
        </button>
      ) : null}
      {data.hasMore ? (
        <button
          type="button"
          className="d-btn d-btn--sm"
          aria-disabled={data.isFetchingNextPage}
          onClick={() => !data.isFetchingNextPage && data.loadMore()}
        >
          {data.isFetchingNextPage ? c.loadingMore : c.loadMoreItems}
        </button>
      ) : null}
    </div>
  );
}

function ItemRow({ item }: Readonly<{ item: NegativeOnHandItem }>) {
  const c = useStockCopy();
  return (
    <tr>
      <td className="em">
        {item.tenantProduct && item.mappingStatus === "mapped" ? (
          <bdi>{item.tenantProduct.name}</bdi>
        ) : (
          <>
            <Pill kind="warn">{c.notMapped}</Pill>{" "}
            {/* Without a mapping the ERP item is the only name, and the ERP column hides on a phone. */}
            <bdi dir="ltr" className="d-mono">
              {item.erpnextItemRef.name}
            </bdi>
          </>
        )}
      </td>
      <td className="d-hide-sm">
        <bdi dir="ltr" className="d-mono">
          {item.erpnextItemRef.name}
        </bdi>
      </td>
      <td className="d-hide-sm">
        <bdi dir="ltr" className="d-mono">
          {item.erpnextWarehouseRef}
        </bdi>
      </td>
      {/* The exact-decimal string as served, sign included, isolated so the minus stays in front. */}
      <td className="r">
        <bdi dir="ltr" className="d-num">
          {fmtQty(item.quantity)}
        </bdi>
      </td>
      <td>{item.stockUom}</td>
    </tr>
  );
}

function Items({ c, data }: Readonly<{ c: StockCopy; data: StoreData }>) {
  return (
    <Panel id="d-stock-items-h" title={c.itemsTitle}>
      {data.items.length === 0 ? (
        <div className="d-empty">
          <h3>{c.noNegativeItems}</h3>
        </div>
      ) : (
        <ScrollRegion caption={c.itemsTitle}>
          <table className="d-table">
            <caption className="d-sr">{c.itemsTitle}</caption>
            <thead>
              <tr>
                <th>{c.product}</th>
                <th className="d-hide-sm">{c.erpItem}</th>
                <th className="d-hide-sm">{c.warehouse}</th>
                <th className="r">{c.quantity}</th>
                <th>{c.unit}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <ItemRow
                  key={`${item.erpnextWarehouseRef}/${item.erpnextItemRef.name}`}
                  item={item}
                />
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
      <Pager c={c} data={data} />
    </Panel>
  );
}

function RequestBar({
  c,
  snapshot,
  storeId,
}: Readonly<{ c: StockCopy; snapshot: StockSnapshotStatus; storeId: string }>) {
  const refresh = useSnapshotRequest(storeId);
  const block = blockText(c, snapshot);
  const off = refresh.isPending || block !== null;
  const outcome = refresh.outcome ? outcomeText(c, refresh.outcome) : null;
  return (
    <>
      <div className="d-stock-request">
        <button
          type="button"
          className="d-btn d-btn--primary"
          aria-disabled={off}
          onClick={() => !off && void refresh.requestSnapshot()}
        >
          {refresh.isPending ? c.requesting : c.requestFresh}
        </button>
        {block ? <span className="d-muted">{block}</span> : null}
      </div>
      {outcome ? <Note tone="warn">{outcome}</Note> : null}
    </>
  );
}

export function DifferenceStore({
  c,
  storeId,
  locale,
}: Readonly<{ c: StockCopy; storeId: string; locale: Locale }>): React.JSX.Element {
  const session = useOverviewSession();
  const data = useStoreNegativeOnHand(
    { tenantId: session.tenantId, activeStoreId: session.activeStoreId },
    storeId,
  );
  const back = (
    <Link className="d-btn d-btn--text d-btn--sm d-stock-back" to="/next/stock/diff">
      {c.back}
    </Link>
  );
  if (data.isLoading) {
    return (
      <>
        {back}
        <Loading c={c} height={260} />
      </>
    );
  }
  if (data.error) {
    return (
      <>
        {back}
        <StoreFailure c={c} error={data.error} retry={data.retryInline} />
      </>
    );
  }
  if (!data.snapshot) return back;
  const snapshot = data.snapshot;
  const known = statusView(snapshot.status).hasSnapshot;
  return (
    <>
      {back}
      {canRequestSnapshot(session.role) ? (
        <RequestBar c={c} snapshot={snapshot} storeId={storeId} />
      ) : null}
      {data.snapshotChanged ? <Note>{c.snapshotChanged}</Note> : null}
      <SnapshotPanel c={c} snapshot={snapshot} locale={locale} />
      {known || data.items.length > 0 ? <Items c={c} data={data} /> : <Pager c={c} data={data} />}
    </>
  );
}
