import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import type { ShipmentTransfer } from "@/lib/inventory-queries";
import { isUuid } from "@/stock-core/inventoryReadLogic";
import { timelineOf, transferErrorOf } from "@/stock-core/transferLogic";
import { useProductNames } from "@/stock-core/useCounts";
import { useShipmentTransfer } from "@/stock-core/useTransfers";
import { Link } from "react-router";
import { Ic } from "../icons";
import { fmtQty } from "../quantity";
import { ScrollRegion } from "../table";
import { dateTimeYearLabel, fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import { TransferActions } from "./TransferActions";
import { TransferStatePill, useStoreNames } from "./Transfers";
import type { StockCopy } from "./copy";
import { CountReadError, Mono, NameOrRef } from "./countParts";
import { Loading } from "./parts";
import { transfersPath } from "./transfersLogic";

/**
 * RT-1755 (W3a) one shipment Transfer in VNext (`/next/stock/transfers/:transferId`), read from the
 * server (`getShipmentTransfer`): its route, state, lifecycle times, reason and lines (ordered,
 * dispatched, received, short-closed and in transit, as the server sent them, never summed here).
 * RT-1756 (W3b) adds its lifecycle actions (`TransferActions`). A malformed id is never sent and reads as not found, as classic.
 */

const NAME_LOOKUP_LIMIT = 100;

function Facts({
  transfer,
  names,
  locale,
}: Readonly<{ transfer: ShipmentTransfer; names: ReadonlyMap<string, string>; locale: Locale }>) {
  const t = useT();
  return (
    <Panel
      id="d-transfer-status-h"
      title={t("transfers.detail.title")}
      aside={<TransferStatePill state={transfer.state} />}
    >
      <dl className="d-stock-meta d-count-facts">
        <div>
          <dt>{t("transfers.detail.route")}</dt>
          <dd>
            {t.rich("transfers.route", {
              source: (
                <NameOrRef id={transfer.sourceStoreId} name={names.get(transfer.sourceStoreId)} />
              ),
              destination: (
                <NameOrRef
                  id={transfer.destinationStoreId}
                  name={names.get(transfer.destinationStoreId)}
                />
              ),
            })}
          </dd>
        </div>
        {timelineOf(transfer).map((e) => (
          <div key={e.key}>
            <dt>{t(e.key)}</dt>
            <dd className="d-tnum">{dateTimeYearLabel(e.at, locale)}</dd>
          </div>
        ))}
        {transfer.reason ? (
          <div>
            <dt>{t("transfers.detail.reason")}</dt>
            <dd>
              <bdi dir="auto">{transfer.reason}</bdi>
            </dd>
          </div>
        ) : null}
        <div>
          <dt>{t("transfers.list.col.receipts")}</dt>
          <dd className="d-num">{fmtInt(transfer.receiptCount)}</dd>
        </div>
        <div>
          <dt>{t("transfers.detail.id")}</dt>
          <dd>
            <Mono value={transfer.id} />
          </dd>
        </div>
      </dl>
    </Panel>
  );
}

function Lines({
  transfer,
  names,
}: Readonly<{ transfer: ShipmentTransfer; names: ReadonlyMap<string, string> }>) {
  const t = useT();
  return (
    <Panel id="d-transfer-lines-h" title={t("transfers.lines.title")}>
      <ScrollRegion caption={t("transfers.lines.caption")}>
        <table className="d-table">
          <caption className="d-sr">{t("transfers.lines.caption")}</caption>
          <thead>
            <tr>
              <th>{t("transfers.lines.col.product")}</th>
              <th className="r">{t("transfers.lines.col.ordered")}</th>
              <th className="r">{t("transfers.lines.col.dispatched")}</th>
              <th className="r">{t("transfers.lines.col.received")}</th>
              <th className="r">{t("transfers.lines.col.shortClosed")}</th>
              <th className="r">{t("transfers.lines.col.inTransit")}</th>
            </tr>
          </thead>
          <tbody>
            {transfer.lines.map((l) => (
              <tr key={l.id} data-testid="transfer-line">
                <th scope="row">
                  <NameOrRef id={l.tenantProductRef} name={names.get(l.tenantProductRef)} />
                  {l.trackingIdentityId ? (
                    <div className="d-count-positions">
                      {t("transfers.lines.col.tracking")}: <Mono value={l.trackingIdentityId} />
                    </div>
                  ) : null}
                </th>
                <td className="r">
                  <Mono value={`${fmtQty(l.quantity)} ${l.stockingUnit}`} />
                </td>
                <td className="r">
                  <Mono value={fmtQty(l.dispatchedQuantity)} />
                </td>
                <td className="r">
                  <Mono value={fmtQty(l.receivedQuantity)} />
                </td>
                <td className="r">
                  <Mono value={fmtQty(l.shortClosedQuantity)} />
                </td>
                <td className="r">
                  <Mono value={fmtQty(l.inTransitQuantity)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
    </Panel>
  );
}

function Body({
  s,
  transferId,
  locale,
}: Readonly<{ s: StockCopy; transferId: string; locale: Locale }>) {
  const scope = useOverviewSession();
  const read = useShipmentTransfer(scope, transferId);
  const names = useStoreNames(scope.tenantId);
  const productIds = (read.data?.lines ?? [])
    .map((l) => l.tenantProductRef)
    .slice(0, NAME_LOOKUP_LIMIT);
  const products = useProductNames(scope, productIds);
  if (read.isLoading) return <Loading c={s} height={200} />;
  if (read.error || !read.data) {
    const error = read.error ? transferErrorOf(read.error) : undefined;
    return (
      <section className="d-panel d-stock-pad">
        {error ? (
          <CountReadError
            error={error}
            keys={{ failed: "transfers.detail.loadFailed", notFound: "transfers.notFound" }}
            retry={read.retry}
            retryLabel={s.retry}
          />
        ) : null}
      </section>
    );
  }
  return (
    <>
      {read.inlineError ? (
        <div className="d-stock-pad">
          <CountReadError
            error={read.inlineError}
            keys={{ failed: "transfers.detail.loadFailed", notFound: "transfers.notFound" }}
            retry={read.retry}
            retryLabel={s.retry}
          />
        </div>
      ) : null}
      <Facts transfer={read.data} names={names} locale={locale} />
      <Lines transfer={read.data} names={products} />
      <TransferActions
        s={s}
        transfer={read.data}
        names={{
          source: names.get(read.data.sourceStoreId) ?? read.data.sourceStoreId,
          destination: names.get(read.data.destinationStoreId) ?? read.data.destinationStoreId,
          product: (id) => products.get(id) ?? id,
        }}
      />
    </>
  );
}

export function TransferView({
  s,
  transferId,
  locale,
}: Readonly<{ s: StockCopy; transferId: string; locale: Locale }>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <div className="d-count-head">
        <Link className="d-btn d-btn--text d-btn--sm" to={transfersPath()}>
          <Ic name="arrow" size="sm" className="d-count-backic" />
          {s.backToTransfers}
        </Link>
        <h2 className="d-count-title">{t("transfers.title")}</h2>
      </div>
      {isUuid(transferId) ? (
        <Body s={s} transferId={transferId} locale={locale} />
      ) : (
        <section className="d-panel">
          <div className="d-empty">
            <h3>{t("transfers.notFound")}</h3>
          </div>
        </section>
      )}
    </>
  );
}
