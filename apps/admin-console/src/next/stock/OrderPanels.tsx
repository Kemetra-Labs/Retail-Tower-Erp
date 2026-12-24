import { useT } from "@/i18n";
import type { PurchaseOrder } from "@/lib/purchase-order-queries";
import { expectsGoods } from "@/lib/purchaseOrderLogic";
import { type GoodsReceipt, type Supplier, createGoodsReceipt } from "@/lib/purchasing-queries";
import { useOrder } from "@/lib/usePurchaseOrders";
import { usePurchasingWrite } from "@/lib/usePurchasing";
import { useLayoutEffect, useRef, useState } from "react";
import { useShell } from "../frame/context";
import type { DraftRef } from "../panel/draft";
import type { usePanel } from "../panel/usePanel";
import { OrderDetail, OrderUnread } from "./OrderDetail";
import { OrderSheet } from "./OrderSheet";
import { ReceiptSheet, type SuppliersRead } from "./ReceiptSheet";
import type { StockCopy } from "./copy";
import { ORDER_NEW_PANEL, orderPanelOf, orderReceivePanel } from "./purchasingPaths";

/** RTV-59 the open order sheet, by the `?panel` value: new, one order, or receiving against it. */

interface Common {
  s: StockCopy;
  tenantId: string;
  storeId: string;
  storeName: string;
  panel: ReturnType<typeof usePanel>;
  draft: DraftRef;
  note: (text: string) => void;
}

type Props = Common & { suppliers: readonly Supplier[]; suppliersRead: SuppliersRead };

export function OrderPanels(props: Readonly<Props>): React.JSX.Element | null {
  const { panel } = props;
  if (panel.panel === ORDER_NEW_PANEL) return <OrderSheet {...props} />;
  const open = orderPanelOf(panel.panel);
  if (!open) return null;
  return <OneOrder key={panel.panel} {...props} orderId={open.orderId} receive={open.receive} />;
}

function OneOrder({
  orderId,
  receive,
  ...props
}: Readonly<Common & { orderId: string; receive: boolean }>): React.JSX.Element {
  const read = useOrder(props.tenantId, orderId);
  const { order, error, retry } = read;
  // Another store's order is not shown under this store's heading.
  if (!order || order.storeId !== props.storeId) {
    const missing = order ? ({ kind: "notAvailable" } as const) : error;
    return <OrderUnread s={props.s} error={missing} retry={retry} onClose={props.panel.close} />;
  }
  const detail = (
    <OrderDetail
      s={props.s}
      tenantId={props.tenantId}
      storeName={props.storeName}
      order={order}
      stale={error}
      onRetry={retry}
      onClose={props.panel.close}
      onReceive={() => props.panel.open(orderReceivePanel(order.orderId))}
      onDone={(text) => {
        props.note(text);
        props.panel.close();
      }}
    />
  );
  if (!receive) return detail;
  return <ReceiveOrder {...props} order={order} read={read} detail={detail} />;
}

/**
 * Receiving: the sheet is filled from the order as read now, never from an old cached copy. A receipt
 * typed earlier or still without a clear answer is opened as it is, without waiting.
 */
function ReceiveOrder({
  s,
  tenantId,
  storeName,
  order,
  read,
  detail,
  panel,
  draft,
  note,
}: Readonly<
  Omit<Common, "storeId"> & {
    order: PurchaseOrder;
    read: ReturnType<typeof useOrder>;
    detail: React.JSX.Element;
  }
>): React.JSX.Element | null {
  const t = useT();
  const { adapter } = useShell();
  const panelName = orderReceivePanel(order.orderId);
  // Its own slot, per person: an unclear receipt of this order keeps its key beside any other
  // receipt, and is never offered to whoever signs in next.
  const write = usePurchasingWrite<GoodsReceipt>(
    tenantId,
    (body, key) => createGoodsReceipt(order.storeId, body, key),
    `receipt:${adapter.userId ?? ""}:${order.storeId}:order:${order.orderId}`,
  );
  const [kept] = useState(() => Boolean(write.unclear) || draft.current?.panel === panelName);
  // Decided once: the receipt sheet stays while its own write changes the order.
  const [receiving, setReceiving] = useState<boolean>();
  if (receiving === undefined && (kept || (read.fresh && !read.error))) {
    setReceiving(expectsGoods(order.status));
  }

  // Recorded, by this sheet or by one that was left while its send was running: finish and close
  // before the next paint, so the same delivery is never offered again.
  const [before] = useState(write.recorded);
  const done = write.recorded !== before;
  const finished = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    if (draft.current?.panel === panelName) draft.current = null;
    note(t("purchasing.v.receiptDone"));
    // Answered after Back left this sheet: whatever is open now is not this receipt's to close.
    if (mounted.current) panel.close();
  };
  const latest = useRef(finish);
  latest.current = finish;
  useLayoutEffect(() => {
    if (done) latest.current();
  }, [done]);

  if (done) return null;
  if (receiving === false) return detail;
  if (!receiving) {
    return <OrderUnread s={s} error={read.error} retry={read.retry} onClose={panel.close} />;
  }
  return (
    <ReceiptSheet
      tenantId={tenantId}
      storeName={storeName}
      suppliers={[]}
      suppliersRead="all"
      addSupplierHref={null}
      order={order}
      write={write}
      draft={draft}
      panel={panelName}
      onClose={panel.close}
      onDone={finish}
    />
  );
}
