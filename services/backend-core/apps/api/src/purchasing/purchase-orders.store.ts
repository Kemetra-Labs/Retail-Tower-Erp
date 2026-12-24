/**
 * RTV-59: the SQL of purchase orders (migration 0168) and of the tenant's purchase orders switch, on the caller's
 * client and tenant context. Nothing here opens a transaction; RLS scopes every statement to the caller's tenant.
 */
import type { PoolClient } from 'pg';

import { STAMP, lockPurchasingSettings } from './purchasing.store';

type Q = Pick<PoolClient, 'query'>;

type PurchaseOrderStatus = 'open' | 'partly_received' | 'received' | 'closed' | 'cancelled';
/** Contract query `view`. */
export type PurchaseOrderView = 'on_the_way' | 'finished';

/** The statuses that still expect goods. The literal in the partial index of migration 0168 is the same. */
const ON_THE_WAY = `('open', 'partly_received')`;

// ---- tenant switch -------------------------------------------------------------------------------------------------

export interface OrdersSwitchRow {
  readonly orders_enabled: boolean;
  readonly orders_changed_at: string | null;
  readonly orders_changed_by: string | null;
}

const SWITCH_COLUMNS = `orders_enabled, ${STAMP('orders_changed_at')} AS orders_changed_at, orders_changed_by::text AS orders_changed_by`;

export async function readOrdersSwitch(client: Q, tenantId: string): Promise<OrdersSwitchRow> {
  const r = await client.query<OrdersSwitchRow>(`SELECT ${SWITCH_COLUMNS} FROM tenant_purchasing_settings WHERE tenant_id = $1`, [tenantId]);
  return r.rows[0] ?? { orders_enabled: false, orders_changed_at: null, orders_changed_by: null };
}

/**
 * Whether purchase orders are on for the tenant (off by default), read under the shared settings lock, so the switch
 * cannot change before the caller commits. Take it before any order row.
 */
export async function ordersEnabled(client: Q, tenantId: string): Promise<boolean> {
  await lockPurchasingSettings(client, tenantId, 'shared');
  return (await readOrdersSwitch(client, tenantId)).orders_enabled;
}

export async function writeOrdersSwitch(client: Q, tenantId: string, enabled: boolean, userId: string): Promise<OrdersSwitchRow> {
  const r = await client.query<OrdersSwitchRow>(
    `INSERT INTO tenant_purchasing_settings (tenant_id, orders_enabled, orders_changed_at, orders_changed_by)
     VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id) DO UPDATE
       SET orders_enabled = EXCLUDED.orders_enabled,
           orders_changed_at = EXCLUDED.orders_changed_at,
           orders_changed_by = EXCLUDED.orders_changed_by
     RETURNING ${SWITCH_COLUMNS}`,
    [tenantId, enabled, userId],
  );
  return r.rows[0]!;
}

/** The stores with an order that still expects goods (deleted stores included). */
export async function storesWithOrdersOnTheWay(client: Q): Promise<string[]> {
  const r = await client.query<{ store_id: string }>(
    `SELECT DISTINCT store_id::text AS store_id FROM purchase_orders WHERE status IN ${ON_THE_WAY} ORDER BY store_id`,
  );
  return r.rows.map((x) => x.store_id);
}

// ---- orders --------------------------------------------------------------------------------------------------------

export interface OrderRow {
  readonly id: string;
  readonly store_id: string;
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly order_date: string;
  readonly expected_date: string | null;
  readonly recorded_at: string;
  readonly currency_code: string;
  readonly total_cost: string;
  readonly status: PurchaseOrderStatus;
  readonly ended_at: string | null;
}

export interface OrderLineRow {
  readonly id: string;
  readonly tenant_product_ref: string;
  readonly product_name: string;
  readonly quantity: string;
  readonly stocking_unit: string;
  readonly unit_cost: string;
  readonly line_cost: string;
  readonly received_quantity: string;
  /** What is still expected on the line, whatever the order's status. */
  readonly left_quantity: string;
}

export interface OrderWithLines extends OrderRow {
  readonly lines: readonly OrderLineRow[];
}

const ORDER_COLUMNS = `id::text AS id, store_id::text AS store_id, supplier_id::text AS supplier_id, supplier_name,
  order_date::text AS order_date, expected_date::text AS expected_date, ${STAMP('recorded_at')} AS recorded_at, currency_code,
  total_cost::text AS total_cost, status, ${STAMP('ended_at')} AS ended_at`;

const ORDER_LINE_COLUMNS = `id::text AS id, tenant_product_ref::text AS tenant_product_ref, product_name,
  quantity::text AS quantity, stocking_unit, unit_cost::text AS unit_cost, line_cost::text AS line_cost,
  received_quantity::text AS received_quantity, (quantity - received_quantity)::text AS left_quantity`;

/** An order with its lines in one statement, so a receipt committed meanwhile shows in both or in neither. */
const ORDER_WITH_LINES = `${ORDER_COLUMNS},
  (SELECT json_agg(l) FROM (SELECT ${ORDER_LINE_COLUMNS} FROM purchase_order_lines
                             WHERE order_id = purchase_orders.id ORDER BY line_seq) AS l) AS lines`;

export async function insertOrder(
  client: Q,
  input: {
    readonly id: string;
    readonly tenantId: string;
    readonly storeId: string;
    readonly supplierId: string;
    readonly supplierName: string;
    readonly orderDate: string;
    readonly expectedDate: string | null;
    readonly currencyCode: string;
    readonly totalCost: string;
    readonly createdBy: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO purchase_orders
       (id, tenant_id, store_id, supplier_id, supplier_name, order_date, expected_date, currency_code, total_cost, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, $9::numeric(19,6), $10)`,
    [
      input.id,
      input.tenantId,
      input.storeId,
      input.supplierId,
      input.supplierName,
      input.orderDate,
      input.expectedDate,
      input.currencyCode,
      input.totalCost,
      input.createdBy,
    ],
  );
}

export async function insertOrderLines(
  client: Q,
  tenantId: string,
  orderId: string,
  lines: readonly {
    readonly id: string;
    readonly lineSeq: number;
    readonly tenantProductRef: string;
    readonly productName: string;
    readonly quantity: string;
    readonly stockingUnit: string;
    readonly unitCost: string;
    readonly lineCost: string;
  }[],
): Promise<void> {
  for (const l of lines) {
    await client.query(
      `INSERT INTO purchase_order_lines
         (id, tenant_id, order_id, line_seq, tenant_product_ref, product_name, quantity, stocking_unit, unit_cost, line_cost)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric(19,4), $8, $9::numeric(19,6), $10::numeric(19,6))`,
      [l.id, tenantId, orderId, l.lineSeq, l.tenantProductRef, l.productName, l.quantity, l.stockingUnit, l.unitCost, l.lineCost],
    );
  }
}

export async function readOrder(client: Q, id: string): Promise<OrderWithLines | null> {
  const r = await client.query<OrderWithLines>(`SELECT ${ORDER_WITH_LINES} FROM purchase_orders WHERE id = $1`, [id]);
  return r.rows[0] ?? null;
}

/** Lock the order's row until the commit. Read its lines afterwards: this statement may see them as before the wait. */
export async function lockOrder(client: Q, id: string): Promise<OrderRow | null> {
  const r = await client.query<OrderRow>(`SELECT ${ORDER_COLUMNS} FROM purchase_orders WHERE id = $1 FOR UPDATE`, [id]);
  return r.rows[0] ?? null;
}

export async function loadOrderLines(client: Q, orderId: string): Promise<OrderLineRow[]> {
  const r = await client.query<OrderLineRow>(`SELECT ${ORDER_LINE_COLUMNS} FROM purchase_order_lines WHERE order_id = $1 ORDER BY line_seq`, [
    orderId,
  ]);
  return r.rows;
}

/** One page of a store's orders, last recorded first by (recorded_at, id), after the keyset `after` when given. */
export async function listOrders(
  client: Q,
  input: {
    readonly storeId: string;
    readonly supplierId: string | null;
    readonly view: PurchaseOrderView | null;
    readonly after: { readonly recordedAt: string; readonly id: string } | null;
    readonly limit: number;
  },
): Promise<OrderWithLines[]> {
  const view = input.view === null ? '' : `AND status ${input.view === 'on_the_way' ? 'IN' : 'NOT IN'} ${ON_THE_WAY}`;
  const r = await client.query<OrderWithLines>(
    `SELECT ${ORDER_WITH_LINES} FROM purchase_orders
      WHERE store_id = $1
        AND ($2::uuid IS NULL OR supplier_id = $2::uuid)
        ${view}
        AND ($3::timestamptz IS NULL OR (recorded_at, id) < ($3::timestamptz, $4::uuid))
      ORDER BY recorded_at DESC, id DESC
      LIMIT $5`,
    [input.storeId, input.supplierId, input.after?.recordedAt ?? null, input.after?.id ?? null, input.limit],
  );
  return r.rows;
}

/** End an order whose row the caller holds locked. */
export async function endOrder(client: Q, id: string, status: 'closed' | 'cancelled', userId: string): Promise<void> {
  await client.query(`UPDATE purchase_orders SET status = $2, ended_at = now(), ended_by = $3 WHERE id = $1`, [id, status, userId]);
}

/** Count a receipt's quantities towards the lines of an order whose row the caller holds locked, and its new status. */
export async function countReceived(
  client: Q,
  orderId: string,
  counted: readonly { readonly orderLineId: string; readonly quantity: string }[],
): Promise<void> {
  await client.query(
    `UPDATE purchase_order_lines AS l SET received_quantity = l.received_quantity + c.quantity
       FROM unnest($2::uuid[], $3::numeric[]) AS c(line_id, quantity)
      WHERE l.order_id = $1 AND l.id = c.line_id`,
    [orderId, counted.map((c) => c.orderLineId), counted.map((c) => c.quantity)],
  );
  await client.query(
    `UPDATE purchase_orders SET status = (
       SELECT CASE WHEN bool_and(received_quantity = quantity) THEN 'received'
                   WHEN bool_or(received_quantity > 0) THEN 'partly_received'
                   ELSE 'open' END
         FROM purchase_order_lines WHERE order_id = $1)
      WHERE id = $1`,
    [orderId],
  );
}
