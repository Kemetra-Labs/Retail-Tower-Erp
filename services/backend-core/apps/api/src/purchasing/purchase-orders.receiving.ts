/**
 * RTV-59: receiving goods against a purchase order. A receipt line always holds what really arrived; its order line
 * counts only what was still left on it. The refusals follow the numbered order of the contract
 * (console-purchasing.openapi.yaml 1.2, "Receiving against an order").
 */
import type { PoolClient } from 'pg';

import { establishedUnitsOfStore } from '../inventory';
import { invalid, notFound, unprocessable, type PricedLine } from './purchasing.base';
import { QUANTITY_SCALE, fromScaled, toScaled } from './purchasing.money';
import { loadOrderLines, lockOrder, ordersEnabled } from './purchase-orders.store';

/** What a receipt line says about the order; the same position as its goods line. */
export interface OrderedLineInput {
  readonly orderLineRef?: string | undefined;
  readonly acceptedExtraQuantity?: string | undefined;
}

interface OrderClaim {
  readonly orderLineId: string | null;
  /** At the quantity scale; zero when nothing extra was accepted. */
  readonly acceptedExtra: bigint;
}

interface ReceiptOrderClaim {
  readonly orderId: string;
  readonly lines: readonly OrderClaim[];
}

/** How much of each receipt line counts towards which order line; null for a product that was not ordered. */
type CountedLine = { readonly orderLineId: string; readonly quantity: string } | null;

const hasRepeats = (values: readonly string[]): boolean => new Set(values).size !== values.length;

/** Step 1, from the body alone. Null when the receipt names no order. */
export function orderClaimOf(
  purchaseOrderId: string | undefined,
  lines: readonly (OrderedLineInput & { readonly tenantProductRef: string })[],
): ReceiptOrderClaim | null {
  const claims = lines.map((l, i): OrderClaim => {
    if (l.acceptedExtraQuantity === undefined) return { orderLineId: l.orderLineRef?.toLowerCase() ?? null, acceptedExtra: 0n };
    if (l.orderLineRef === undefined) throw invalid(`lines[${i}].acceptedExtraQuantity needs an orderLineRef.`);
    const acceptedExtra = toScaled(l.acceptedExtraQuantity, QUANTITY_SCALE);
    if (acceptedExtra === null) throw invalid(`lines[${i}].acceptedExtraQuantity has more than ${QUANTITY_SCALE} decimal places.`);
    return { orderLineId: l.orderLineRef.toLowerCase(), acceptedExtra };
  });
  const named = claims.flatMap((c) => (c.orderLineId === null ? [] : [c.orderLineId]));
  if (purchaseOrderId === undefined) {
    if (named.length > 0) throw invalid('A line names an order line, but the receipt names no purchaseOrderId.');
    return null;
  }
  if (named.length === 0) throw invalid('A receipt against an order needs at least one line with an orderLineRef.');
  if (hasRepeats(named)) throw invalid('An order line may be named once per receipt.');
  if (hasRepeats(lines.map((l) => l.tenantProductRef.toLowerCase()))) {
    throw invalid('A product may appear once on a receipt against an order.');
  }
  return { orderId: purchaseOrderId.toLowerCase(), lines: claims };
}

/** 400 when a line's unit is not the one the product is stocked in at the store. */
export async function assertStockingUnits(
  client: PoolClient,
  storeId: string,
  lines: readonly Pick<PricedLine, 'tenantProductRef' | 'stockingUnit'>[],
): Promise<void> {
  const units = await establishedUnitsOfStore(client, storeId, lines.map((l) => l.tenantProductRef));
  for (const l of lines) {
    const established = units.get(l.tenantProductRef);
    if (established !== undefined && established !== l.stockingUnit) {
      throw invalid(`stockingUnit must be '${established}' for product ${l.tenantProductRef}.`);
    }
  }
}

/** Steps 2 to 7. Locks the order's row until the commit, so two receipts never count the same goods. */
export async function countAgainstOrder(
  client: PoolClient,
  receipt: {
    readonly tenantId: string;
    readonly storeId: string;
    readonly supplierId: string;
    readonly businessDate: string;
    readonly claim: ReceiptOrderClaim;
    readonly lines: readonly PricedLine[];
  },
): Promise<CountedLine[]> {
  const { claim, lines } = receipt;
  if (!(await ordersEnabled(client, receipt.tenantId))) {
    throw unprocessable('purchase_orders_off', 'Purchase orders are switched off.');
  }
  const order = await lockOrder(client, claim.orderId);
  if (order === null || order.store_id !== receipt.storeId) throw notFound();
  const orderLines = await loadOrderLines(client, order.id);
  const byId = new Map(orderLines.map((l) => [l.id, l]));
  if (claim.lines.some((c) => c.orderLineId !== null && !byId.has(c.orderLineId))) throw notFound();
  if (order.status !== 'open' && order.status !== 'partly_received') {
    throw unprocessable('order_not_open', 'The purchase order is received, closed or cancelled.');
  }

  const orderLineOf = (i: number): (typeof orderLines)[number] | undefined => byId.get(claim.lines[i]!.orderLineId ?? '');
  const differs = lines.some((l, i) => {
    const ordered = orderLineOf(i);
    return ordered !== undefined && (ordered.tenant_product_ref !== l.tenantProductRef || ordered.stocking_unit !== l.stockingUnit);
  });
  // Both dates are YYYY-MM-DD, so text order is date order.
  if (order.supplier_id !== receipt.supplierId || differs || receipt.businessDate < order.order_date) {
    throw unprocessable('order_mismatch', "The receipt's supplier, products, units or date do not fit the purchase order.");
  }

  const orderedProducts = new Set(orderLines.map((l) => l.tenant_product_ref));
  lines.forEach((l, i) => {
    if (orderLineOf(i) === undefined && orderedProducts.has(l.tenantProductRef)) {
      throw invalid(`lines[${i}] is a product of the order and needs its orderLineRef.`);
    }
  });
  await assertStockingUnits(client, receipt.storeId, lines);

  const uncovered: { orderLineRef: string; leftQuantity: string; extraQuantity: string }[] = [];
  const counted = lines.map((l, i): CountedLine => {
    const ordered = orderLineOf(i);
    if (ordered === undefined) return null;
    const left = toScaled(ordered.left_quantity, QUANTITY_SCALE)!;
    const arrived = toScaled(l.quantity, QUANTITY_SCALE)!;
    const extra = arrived - left;
    if (extra <= 0n) return { orderLineId: ordered.id, quantity: l.quantity };
    if (extra > claim.lines[i]!.acceptedExtra) {
      uncovered.push({ orderLineRef: ordered.id, leftQuantity: ordered.left_quantity, extraQuantity: fromScaled(extra, QUANTITY_SCALE) });
    }
    return { orderLineId: ordered.id, quantity: ordered.left_quantity };
  });
  if (uncovered.length > 0) throw unprocessable('receipt_exceeds_order', 'More arrived than is left on the purchase order.', uncovered);
  return counted;
}
