/**
 * RTV-59 purchase orders: the pure rules (no React, no client). What a new order must hold, which
 * orders are overdue, what is offered on an order, and the parts of receiving against one: the
 * receipt draft filled from the order, the server's "more than was ordered" details, the accepted
 * extras, and whether a new receipt is the unclear one sent again. Quantities and costs stay the
 * server's decimal strings.
 */
import type { MessageKey } from "@/i18n";
import type {
  CreatePurchaseOrderRequest,
  PurchaseOrder,
  PurchaseOrderStatus,
  ReceiptOverOrderLine,
} from "@/lib/purchase-order-queries";
import type { CreateGoodsReceiptRequest } from "@/lib/purchasing-queries";
import {
  type BuiltWithLines,
  type Errors,
  type GoodsLineDraft,
  builtWithLines,
  isPositive,
  todayDate,
} from "@/lib/purchasingLogic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const ORDER_STATUS_KEY: Record<PurchaseOrderStatus, MessageKey> = {
  open: "purchaseOrders.status.open",
  partly_received: "purchaseOrders.status.partly_received",
  received: "purchaseOrders.status.received",
  closed: "purchaseOrders.status.closed",
  cancelled: "purchaseOrders.status.cancelled",
};

/** Goods are still expected: it can be received against and closed. */
export const expectsGoods = (status: PurchaseOrderStatus): boolean =>
  status === "open" || status === "partly_received";

export const isOverdue = (
  o: Pick<PurchaseOrder, "status" | "expectedDate">,
  today: string = todayDate(),
): boolean => expectsGoods(o.status) && Boolean(o.expectedDate) && (o.expectedDate ?? "") < today;

/** Overdue orders first, the longest overdue on top; the rest keep the server's order. */
export function overdueFirst<T extends Pick<PurchaseOrder, "status" | "expectedDate">>(
  rows: readonly T[],
  today: string = todayDate(),
): T[] {
  const late = rows.filter((o) => isOverdue(o, today));
  late.sort((a, b) => (a.expectedDate ?? "").localeCompare(b.expectedDate ?? ""));
  return [...late, ...rows.filter((o) => !isOverdue(o, today))];
}

export interface OrderDraft {
  supplierId: string;
  orderDate: string;
  expectedDate: string;
  lines: readonly GoodsLineDraft[];
}

export type OrderField = "supplierId" | "orderDate" | "expectedDate" | "lines";

function checkOrderDates(draft: OrderDraft, today: string, errors: Errors<OrderField>): void {
  if (!draft.orderDate) errors.orderDate = "purchasing.errors.required";
  else if (!DATE.test(draft.orderDate)) errors.orderDate = "purchasing.errors.date";
  else if (draft.orderDate > today) errors.orderDate = "purchaseOrders.errors.orderInFuture";
  if (!draft.expectedDate) return;
  if (!DATE.test(draft.expectedDate)) errors.expectedDate = "purchasing.errors.date";
  else if (draft.expectedDate < draft.orderDate) {
    errors.expectedDate = "purchaseOrders.errors.expectedBeforeOrder";
  }
}

export function buildOrder(
  draft: OrderDraft,
  today: string = todayDate(),
): BuiltWithLines<CreatePurchaseOrderRequest, OrderField> {
  const errors: Errors<OrderField> = {};
  if (!draft.supplierId) errors.supplierId = "purchasing.errors.required";
  checkOrderDates(draft, today, errors);
  if (draft.lines.length === 0) errors.lines = "purchasing.errors.noLines";
  return builtWithLines(errors, draft.lines, (lines) => ({
    supplierId: draft.supplierId,
    orderDate: draft.orderDate,
    ...(draft.expectedDate ? { expectedDate: draft.expectedDate } : {}),
    lines,
  }));
}

// ---------------------------------------------------------------------------------------------
// Receiving against an order

/** One receipt line per order line with something left, at the expected cost. */
export function linesFromOrder(
  order: PurchaseOrder,
  trim: (value: string) => string,
): GoodsLineDraft[] {
  return order.lines
    .filter((l) => isPositive(l.onTheWayQuantity))
    .map((l) => ({
      key: `order-${l.lineRef}`,
      productId: l.tenantProductRef,
      productName: l.productName,
      quantity: trim(l.onTheWayQuantity),
      unit: l.stockingUnit,
      unitCost: trim(l.unitCost),
      orderLineRef: l.lineRef,
    }));
}

/** The `receipt_exceeds_order` details, or none when they are not in the contract's shape. */
export function overOrderLines(details: unknown): ReceiptOverOrderLine[] {
  if (!Array.isArray(details)) return [];
  const ok = (d: Partial<ReceiptOverOrderLine> | null): boolean =>
    typeof d?.orderLineRef === "string" &&
    typeof d.leftQuantity === "string" &&
    typeof d.extraQuantity === "string";
  return details.every(ok) ? (details as ReceiptOverOrderLine[]) : [];
}

/** The refused receipt with the extra the person accepted on each line the server named. */
export function withAcceptedExtra(
  body: CreateGoodsReceiptRequest,
  over: readonly ReceiptOverOrderLine[],
): CreateGoodsReceiptRequest {
  return {
    ...body,
    lines: body.lines.map((line) => {
      const found = over.find((o) => o.orderLineRef === line.orderLineRef);
      return found ? { ...line, acceptedExtraQuantity: found.extraQuantity } : line;
    }),
  };
}

const withoutExtras = (body: CreateGoodsReceiptRequest): string =>
  JSON.stringify({
    ...body,
    lines: body.lines.map(({ acceptedExtraQuantity: _, ...line }) => line),
  });

/**
 * The body to send: when the receipt typed now is the one still without a clear answer (apart from
 * the accepted extras, which the form does not hold), that very body, so it replays under its key and
 * is never recorded twice. Any other change is a new receipt with a new key.
 */
export function replayOrNew(
  built: CreateGoodsReceiptRequest,
  unclear: CreateGoodsReceiptRequest | undefined,
): CreateGoodsReceiptRequest {
  return unclear && withoutExtras(unclear) === withoutExtras(built) ? unclear : built;
}

export const hasAcceptedExtra = (body: CreateGoodsReceiptRequest): boolean =>
  body.lines.some((l) => l.acceptedExtraQuantity !== undefined);
