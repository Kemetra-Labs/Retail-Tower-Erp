import { type MessageKey, useT } from "@/i18n";
import type { PurchaseOrder, PurchaseOrderStatus } from "@/lib/purchase-order-queries";
import { ORDER_STATUS_KEY, isOverdue, overdueFirst } from "@/lib/purchaseOrderLogic";
import type { Supplier } from "@/lib/purchasing-queries";
import { type OrdersView, useOrderList } from "@/lib/usePurchaseOrders";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { PANEL_PARAM } from "../panel/param";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { fmtQty } from "../quantity";
import { DocTable } from "../table";
import { Panel } from "../today/parts";
import { Button, Pill, type PillKind, Segmented } from "../ui";
import { OrderPanels } from "./OrderPanels";
import { LinesToggle, ListFoot, ListState, useOpenRows } from "./PurchasingParts";
import type { SuppliersRead } from "./ReceiptSheet";
import type { StockCopy } from "./copy";
import {
  ORDER_NEW_PANEL,
  isOrderPanel,
  orderPanel,
  orderPanelOf,
  orderReceivePanel,
} from "./purchasingPaths";

/**
 * RTV-59 Stock > Purchasing > Orders: a store's purchase orders. By default what is on the way
 * (every page, overdue first); "All orders" reads a page at a time. Status, received and
 * on-the-way quantities are the server's. A failed read is said as a failure, never as nothing on
 * the way. New order (`?panel=order-new`), one order (`?panel=order:<id>`) and receiving against it
 * (`?panel=order-receive:<id>`) open in the side sheet.
 */

const HEADING = "d-orders-h";
const NEW_OPENER = "d-order-new";
const openerOf = (orderId: string) => `d-order-open-${orderId}`;

const PILLS: Record<PurchaseOrderStatus, PillKind> = {
  open: "info",
  partly_received: "info",
  received: "ok",
  closed: "unknown",
  cancelled: "unknown",
};

export function OrderStatus({ order }: Readonly<{ order: PurchaseOrder }>) {
  const t = useT();
  const key = ORDER_STATUS_KEY[order.status] ?? "purchaseOrders.status.unknown";
  return <Pill kind={PILLS[order.status] ?? "unknown"}>{t(key)}</Pill>;
}

/** The expected date, with a mark once it has passed and goods are still expected. */
export function ExpectedDate({ order }: Readonly<{ order: PurchaseOrder }>) {
  const t = useT();
  if (!order.expectedDate) {
    return <span className="d-muted">{t("purchaseOrders.noExpected")}</span>;
  }
  return (
    <>
      <span className="d-num">{order.expectedDate}</span>{" "}
      {isOverdue(order) ? <Pill kind="warn">{t("purchaseOrders.overdue")}</Pill> : null}
    </>
  );
}

/** Each line's ordered, received and on-the-way quantity. */
export function OrderQuantities({ order }: Readonly<{ order: PurchaseOrder }>) {
  const t = useT();
  const cell = (value: string, unit: string) => (
    <td className="r">
      <bdi className="d-num" dir="ltr">{`${fmtQty(value)} ${unit}`}</bdi>
    </td>
  );
  return (
    <table className="d-table d-purchase-lines">
      <caption className="d-sr">{t("purchaseOrders.linesCaption")}</caption>
      <thead>
        <tr>
          <th>{t("purchasing.col.product")}</th>
          <th className="r">{t("purchaseOrders.col.ordered")}</th>
          <th className="r">{t("purchaseOrders.col.received")}</th>
          <th className="r">{t("purchaseOrders.col.onTheWay")}</th>
        </tr>
      </thead>
      <tbody>
        {order.lines.map((l) => (
          <tr key={l.lineRef} data-testid="order-quantities">
            <th scope="row">
              <bdi dir="auto">{l.productName}</bdi>
            </th>
            {cell(l.quantity, l.stockingUnit)}
            {cell(l.receivedQuantity, l.stockingUnit)}
            {cell(l.onTheWayQuantity, l.stockingUnit)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function OrderRows({
  rows,
  onOpen,
}: Readonly<{ rows: readonly PurchaseOrder[]; onOpen: (orderId: string) => void }>) {
  const t = useT();
  const [open, toggle] = useOpenRows();
  return (
    <>
      {rows.map((o) => {
        const linesId = `d-order-lines-${o.orderId}`;
        const shown = open.has(o.orderId);
        const names = { supplier: o.supplierName, date: o.orderDate };
        return [
          <tr key={o.orderId} data-testid="order-row">
            <th scope="row">
              <span className="d-num">{o.orderDate}</span>
            </th>
            <td>
              <bdi dir="auto">{o.supplierName}</bdi>
            </td>
            <td>
              <ExpectedDate order={o} />
            </td>
            <td>
              <OrderStatus order={o} />
            </td>
            <td>
              <LinesToggle
                id={linesId}
                open={shown}
                label={t("purchaseOrders.showLines", names)}
                onToggle={() => toggle(o.orderId)}
              />
              <Button
                id={openerOf(o.orderId)}
                size="sm"
                aria-label={t("purchaseOrders.openOf", names)}
                onClick={() => onOpen(o.orderId)}
              >
                {t("purchasing.list.open")}
              </Button>
            </td>
          </tr>,
          shown ? (
            <tr key={`${o.orderId}-lines`} id={linesId}>
              <td colSpan={5}>
                <OrderQuantities order={o} />
              </td>
            </tr>
          ) : null,
        ];
      })}
    </>
  );
}

/** What an order is and is not, said on the screen. */
function Plainly() {
  const t = useT();
  const keys: MessageKey[] = [
    "purchaseOrders.plain.notSent",
    "purchaseOrders.plain.noEffect",
    "purchaseOrders.plain.directInvoice",
  ];
  return (
    <ul className="d-muted d-count-notes" data-testid="orders-plain">
      {keys.map((k) => (
        <li key={k}>{t(k)}</li>
      ))}
    </ul>
  );
}

function useOrderFocus(rows: readonly PurchaseOrder[], open: string | null): PanelFocus {
  return useMemo(() => {
    const map: PanelFocus = { [ORDER_NEW_PANEL]: { opener: NEW_OPENER, fallback: HEADING } };
    const linked = orderPanelOf(open);
    const ids = rows.map((o) => o.orderId);
    for (const id of linked ? [...ids, linked.orderId] : ids) {
      map[orderPanel(id)] = { opener: openerOf(id), fallback: HEADING };
    }
    if (linked) {
      map[orderReceivePanel(linked.orderId)] = { opener: "d-order-receive", fallback: HEADING };
      // The receive sheet takes over from the order's: focus stays in it, not on the list behind.
      if (linked.receive) delete map[orderPanel(linked.orderId)];
    }
    return map;
  }, [rows, open]);
}

/** Under the on-the-way view: how many orders are still expected, and how many are late. */
function Expected({ rows }: Readonly<{ rows: readonly PurchaseOrder[] }>) {
  const t = useT();
  const late = rows.filter((o) => isOverdue(o)).length;
  return (
    <p className="d-muted d-stock-pad" data-testid="orders-expected">
      {t("purchaseOrders.expectedCount", { count: rows.length })}
      {late > 0 ? ` · ${t("purchaseOrders.overdueCount", { count: late })}` : ""}
    </p>
  );
}

export function Orders({
  s,
  tenantId,
  storeId,
  storeName,
  suppliers,
  suppliersRead,
}: Readonly<{
  s: StockCopy;
  tenantId: string;
  storeId: string;
  storeName: string;
  suppliers: readonly Supplier[];
  suppliersRead: SuppliersRead;
}>): React.JSX.Element {
  const t = useT();
  const [view, setView] = useState<OrdersView>("on_the_way");
  const list = useOrderList(tenantId, storeId, view);
  const rows = view === "on_the_way" ? overdueFirst(list.rows) : list.rows;
  const [params] = useSearchParams();
  const panel = usePanel(useOrderFocus(rows, params.get(PANEL_PARAM)), isOrderPanel);
  const draft = usePanelDraft(panel, isOrderPanel);
  const toast = useToast();
  const complete = view === "on_the_way" && !list.error && !list.isLoading && rows.length > 0;
  return (
    <>
      <Plainly />
      <Panel
        id={HEADING}
        title={t("purchaseOrders.tab")}
        aside={
          <Button id={NEW_OPENER} variant="primary" onClick={() => panel.open(ORDER_NEW_PANEL)}>
            {t("purchaseOrders.add")}
          </Button>
        }
      >
        <div className="d-stock-pad">
          <Segmented
            label={t("purchaseOrders.view")}
            value={view}
            onChange={setView}
            options={[
              { value: "on_the_way", label: t("purchaseOrders.view.onTheWay") },
              { value: "all", label: t("purchaseOrders.view.all") },
            ]}
          />
        </div>
        <ListState
          s={s}
          list={list}
          empty={view === "all" ? "purchaseOrders.empty" : "purchaseOrders.noneOnTheWay"}
        />
        {complete ? <Expected rows={rows} /> : null}
        {rows.length > 0 ? (
          <DocTable
            caption={t("purchaseOrders.tab")}
            head={
              <>
                <th>{t("purchaseOrders.field.orderDate")}</th>
                <th>{t("purchasing.field.supplier")}</th>
                <th>{t("purchaseOrders.field.expectedDate")}</th>
                <th>{t("purchasing.col.status")}</th>
                <th>
                  <span className="d-sr">{t("purchasing.col.actions")}</span>
                </th>
              </>
            }
          >
            <OrderRows rows={rows} onOpen={(id) => panel.open(orderPanel(id))} />
          </DocTable>
        ) : null}
        <ListFoot s={s} list={list} />
      </Panel>
      <OrderPanels
        s={s}
        tenantId={tenantId}
        storeId={storeId}
        storeName={storeName}
        suppliers={suppliers}
        suppliersRead={suppliersRead}
        panel={panel}
        draft={draft}
        note={toast.note}
      />
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}
