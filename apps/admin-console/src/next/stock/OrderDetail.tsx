import { type MessageKey, useT } from "@/i18n";
import {
  type PurchaseOrder,
  cancelPurchaseOrder,
  closePurchaseOrder,
} from "@/lib/purchase-order-queries";
import { expectsGoods } from "@/lib/purchaseOrderLogic";
import { type ReadError, usePurchasingWrite } from "@/lib/usePurchasing";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useShell } from "../frame/context";
import { Sheet } from "../panel/Sheet";
import { Button, ConfirmDialog, Note } from "../ui";
import { ExpectedDate, OrderQuantities, OrderStatus } from "./Orders";
import { WriteBanner } from "./PurchasingForm";
import { MoneyText } from "./PurchasingParts";
import type { StockCopy } from "./copy";
import { useCountsCopy } from "./countsCopy";

/**
 * RTV-59 one purchase order in the side sheet: what was ordered, received and is still on the way,
 * with Receive, "Nothing more expected" (close) and, while nothing was received, Cancel. Close and
 * cancel ask first and cannot be undone; each is keyed, so a resend after no answer replays it.
 */

type Ending = "close" | "cancel";

const ENDINGS: Record<
  Ending,
  { send: typeof closePurchaseOrder; title: MessageKey; body: MessageKey; done: MessageKey }
> = {
  close: {
    send: closePurchaseOrder,
    title: "purchaseOrders.close.title",
    body: "purchaseOrders.close.body",
    done: "purchaseOrders.close.done",
  },
  cancel: {
    send: cancelPurchaseOrder,
    title: "purchaseOrders.cancel.title",
    body: "purchaseOrders.cancel.body",
    done: "purchaseOrders.cancel.done",
  },
};

function useEnding(tenantId: string, orderId: string, ending: Ending) {
  // Per person: an unclear answer is never shown to whoever signs in next on this tab.
  const userId = useShell().adapter.userId ?? "";
  return usePurchasingWrite<PurchaseOrder>(
    tenantId,
    (_body, key) => ENDINGS[ending].send(orderId, key),
    `order-${ending}:${userId}:${orderId}`,
  );
}

function Facts({ order, storeName }: Readonly<{ order: PurchaseOrder; storeName: string }>) {
  const t = useT();
  const sent: MessageKey =
    order.erpPosting === "not_sent" ? "purchaseOrders.erp.notSent" : "purchaseOrders.erp.unknown";
  const rows: [MessageKey, React.ReactNode][] = [
    ["purchasing.field.store", <bdi key="s">{storeName}</bdi>],
    [
      "purchaseOrders.field.orderDate",
      <span key="o" className="d-num">
        {order.orderDate}
      </span>,
    ],
    ["purchaseOrders.field.expectedDate", <ExpectedDate key="e" order={order} />],
    ["purchasing.col.status", <OrderStatus key="t" order={order} />],
    ["purchaseOrders.erp", t(sent)],
    [
      "purchaseOrders.expectedTotal",
      <MoneyText key="m" amount={order.totalCost} currency={order.currencyCode} />,
    ],
  ];
  return (
    <dl className="d-purchase-facts">
      {rows.map(([key, value]) => (
        <div key={key}>
          <dt className="d-muted">{t(key)}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Prices({ order }: Readonly<{ order: PurchaseOrder }>) {
  return (
    <ul className="d-purchase-prices">
      {order.lines.map((l) => (
        <li key={l.lineRef}>
          <bdi dir="auto">{l.productName}</bdi>
          {": "}
          <MoneyText amount={l.unitCost} currency={order.currencyCode} /> ·{" "}
          <MoneyText amount={l.lineCost} currency={order.currencyCode} />
        </li>
      ))}
    </ul>
  );
}

export function OrderDetail({
  s,
  tenantId,
  storeName,
  order,
  stale,
  onRetry,
  onClose,
  onReceive,
  onDone,
}: Readonly<{
  s: StockCopy;
  tenantId: string;
  storeName: string;
  order: PurchaseOrder;
  /** The last read failed: what is shown may be old, so nothing is offered on it. */
  stale: ReadError | undefined;
  onRetry: () => void;
  onClose: () => void;
  onReceive: () => void;
  onDone: (note: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const qc = useQueryClient();
  const writes = {
    close: useEnding(tenantId, order.orderId, "close"),
    cancel: useEnding(tenantId, order.orderId, "cancel"),
  };
  const [asking, setAsking] = useState<Ending | null>(null);
  const busy = writes.close.pending || writes.cancel.pending;
  const open = expectsGoods(order.status);
  const locked = busy || Boolean(stale);
  if (asking && stale && !busy) setAsking(null);

  async function end(ending: Ending): Promise<void> {
    const saved = await writes[ending].submit({});
    setAsking(null);
    if (saved) onDone(t(ENDINGS[ending].done));
    // Refused: the order may have changed meanwhile.
    else void qc.invalidateQueries({ queryKey: ["purchasing", tenantId] });
  }

  return (
    <>
      <Sheet
        title={t("purchaseOrders.detailTitle")}
        productName={order.supplierName}
        closeLabel={c.close}
        onClose={() => {
          if (!busy && !asking) onClose();
        }}
        footer={
          open ? (
            <>
              {order.status === "open" ? (
                <Button variant="text" disabled={locked} onClick={() => setAsking("cancel")}>
                  {t("purchaseOrders.cancel.action")}
                </Button>
              ) : null}
              <Button disabled={locked} onClick={() => setAsking("close")}>
                {t("purchaseOrders.close.action")}
              </Button>
              <Button id="d-order-receive" variant="primary" disabled={locked} onClick={onReceive}>
                {t("purchaseOrders.receive.action")}
              </Button>
            </>
          ) : null
        }
      >
        {stale ? (
          <div className="d-today-readerr" data-testid="order-stale" role="alert">
            <span>{t(UNREAD[stale.kind])}</span>
            <Button size="sm" onClick={onRetry}>
              {s.retry}
            </Button>
          </div>
        ) : null}
        <WriteBanner write={writes.close} />
        <WriteBanner write={writes.cancel} />
        <Facts order={order} storeName={storeName} />
        <OrderQuantities order={order} />
        <h3>{t("purchaseOrders.prices")}</h3>
        <Prices order={order} />
        <Note>{t("purchaseOrders.plain.notSent")}</Note>
        <p className="d-muted">{t("purchaseOrders.plain.noEffect")}</p>
        {open ? <p className="d-muted">{t("purchaseOrders.plain.directInvoice")}</p> : null}
      </Sheet>
      {asking ? (
        <ConfirmDialog
          title={t(ENDINGS[asking].title)}
          body={<p>{t(ENDINGS[asking].body)}</p>}
          confirmLabel={t(`purchaseOrders.${asking}.action`)}
          cancelLabel={t("purchasing.confirm.back")}
          destructive
          busy={busy}
          onConfirm={() => void end(asking)}
          onCancel={() => {
            if (!busy) setAsking(null);
          }}
        />
      ) : null}
    </>
  );
}

const UNREAD: Record<ReadError["kind"], MessageKey> = {
  session: "purchasing.errors.session",
  notAvailable: "purchaseOrders.notAvailable",
  generic: "purchaseOrders.readFailed",
};

/** The sheet of an order not read yet, or not readable. */
export function OrderUnread({
  s,
  error,
  retry,
  onClose,
}: Readonly<{
  s: StockCopy;
  error: ReadError | undefined;
  retry: () => void;
  onClose: () => void;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  return (
    <Sheet
      title={t("purchaseOrders.detailTitle")}
      closeLabel={c.close}
      onClose={onClose}
      footer={null}
    >
      {error ? (
        <div className="d-empty" data-testid="order-read-error">
          <h3>{t(UNREAD[error.kind])}</h3>
          {error.kind === "generic" ? <Button onClick={retry}>{s.retry}</Button> : null}
        </div>
      ) : (
        <p className="d-muted">{s.loadingLabel}</p>
      )}
    </Sheet>
  );
}
