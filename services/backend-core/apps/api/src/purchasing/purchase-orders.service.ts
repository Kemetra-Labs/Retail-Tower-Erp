/**
 * PurchaseOrderService — Jira RTV-59: what a store ordered from its suppliers (console-purchasing.openapi.yaml 1.2).
 *
 *   - An order is recorded once and never edited: supplier, dates and lines at the agreed cost. It moves no stock, makes
 *     no debt and is not sent to ERPNext (`erpPosting: not_sent`). Receiving against it is `purchase-orders.receiving.ts`.
 *   - Cancel ends an order nothing was received on; close ends one that expects nothing more. Neither can be undone.
 *   - Every operation is 404 while the tenant's switch is off. The switch: on or off by an owner or tenant_admin with
 *     all-store access; off is refused while an order of a store that is not deleted still expects goods.
 *
 * Access as for goods receipts: owner, tenant_admin, and a store_manager in its stores; anything else is the 404. Every
 * write takes the tenant's purchasing settings lock (shared; exclusive for the switch) before the order's row lock.
 */
import { Injectable } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';
import { z } from 'zod';

import { liveStoreTimezone } from '../stores';
import { tenantCurrencyCode } from '../tenants';
import { assertStockingUnits } from './purchase-orders.receiving';
import {
  endOrder,
  insertOrder,
  insertOrderLines,
  listOrders,
  lockOrder,
  ordersEnabled,
  readOrder,
  readOrdersSwitch,
  storesWithOrdersOnTheWay,
  writeOrdersSwitch,
  type OrderRow,
  type OrdersSwitchRow,
  type PurchaseOrderView,
} from './purchase-orders.store';
import {
  DEFAULT_PAGE_SIZE,
  PurchasingBase,
  badToken,
  conflict,
  goodsLineFields,
  invalid,
  notFound,
  priceLines,
  recordedAtToken,
  totalOf,
  unprocessable,
  type Body,
  type GoodsLineInput,
  type PurchasingCaller,
} from './purchasing.base';
import { orderBody } from './purchasing.projection';
import { isFutureBusinessDate, loadSupplier, lockPurchasingSettings } from './purchasing.store';

interface CreateOrderInput {
  readonly supplierId: string;
  readonly orderDate: string;
  readonly expectedDate?: string | undefined;
  readonly lines: readonly GoodsLineInput[];
}

const OrderToken = recordedAtToken('purchase_orders', {
  s: z.string(),
  sp: z.string().nullable(),
  v: z.enum(['on_the_way', 'finished']).nullable(),
});

const END_ACTION = {
  closed: 'purchasing.purchase_order.closed',
  cancelled: 'purchasing.purchase_order.cancelled',
} as const;

/** Contract `PurchaseOrdersSetting`; who and when only for a caller that may change it. */
const settingBody = (row: OrdersSwitchRow, detail: boolean): Body => ({
  enabled: row.orders_enabled,
  changedAt: detail ? row.orders_changed_at : null,
  changedBy: detail ? row.orders_changed_by : null,
});

@Injectable()
export class PurchaseOrderService extends PurchasingBase {
  // ---- the switch --------------------------------------------------------------------------------------------------

  /** Whether the caller may change the tenant-wide switch: an owner or tenant_admin with all-store access. */
  private async mayChangeSetting(client: PoolClient, caller: PurchasingCaller): Promise<boolean> {
    const { role, scope } = await this.access(client, caller);
    return (role === 'owner' || role === 'tenant_admin') && scope.kind === 'tenant';
  }

  getSetting(caller: PurchasingCaller): Promise<Body> {
    return this.run(caller, async (client) => {
      const detail = await this.mayChangeSetting(client, caller);
      return settingBody(await readOrdersSwitch(client, caller.tenantId), detail);
    });
  }

  setSetting(caller: PurchasingCaller, enabled: boolean): Promise<Body> {
    return this.run(caller, async (client) => {
      if (!(await this.mayChangeSetting(client, caller))) throw notFound();
      await lockPurchasingSettings(client, caller.tenantId, 'exclusive');
      const before = await readOrdersSwitch(client, caller.tenantId);
      if (before.orders_enabled === enabled) return settingBody(before, true);
      if (!enabled) await this.assertNothingOnTheWay(client, caller.tenantId);
      const after = await writeOrdersSwitch(client, caller.tenantId, enabled, caller.userId);
      await this.audit(client, caller, {
        action: 'purchasing.purchase_orders_setting.updated',
        targetType: 'tenant_purchasing_settings',
        targetId: caller.tenantId,
        storeId: null,
        metadata: { old: before.orders_enabled, new: enabled },
      });
      return settingBody(after, true);
    });
  }

  /** Orders of a deleted store do not count: no screen can reach them to close them. */
  private async assertNothingOnTheWay(client: PoolClient, tenantId: string): Promise<void> {
    for (const storeId of await storesWithOrdersOnTheWay(client)) {
      if ((await liveStoreTimezone(client, tenantId, storeId)) !== null) {
        throw conflict('purchase_orders_open', 'Purchase orders cannot be switched off while an order still expects goods.');
      }
    }
  }

  // ---- orders ------------------------------------------------------------------------------------------------------

  private async requireOrdersOn(client: PoolClient, caller: PurchasingCaller): Promise<void> {
    if (!(await ordersEnabled(client, caller.tenantId))) throw notFound();
  }

  async listOrders(
    caller: PurchasingCaller,
    storeId: string,
    query: { supplierId: string | null; view: PurchaseOrderView | null; pageToken: string | null; pageSize: number | null },
  ): Promise<Body> {
    const store = storeId.toLowerCase();
    const supplier = query.supplierId?.toLowerCase() ?? null;
    const after = this.decodeToken(query.pageToken, OrderToken);
    if (after !== null && (after.s !== store || after.sp !== supplier || after.v !== query.view)) throw badToken();
    const limit = query.pageSize ?? DEFAULT_PAGE_SIZE;
    return this.run(caller, async (client) => {
      await this.liveStore(client, caller, store);
      await this.requireOrdersOn(client, caller);
      const rows = await listOrders(client, {
        storeId: store,
        supplierId: supplier,
        view: query.view,
        after: after === null ? null : { recordedAt: after.k, id: after.id },
        limit: limit + 1,
      });
      return this.keysetPage(
        rows,
        limit,
        async (page) => page.map(orderBody),
        (last) => ({ l: 'purchase_orders', s: store, sp: supplier, v: query.view, k: last.recorded_at, id: last.id }),
      );
    });
  }

  /** The order, when the switch is on and its store is in the caller's scope (a deleted store included). */
  private async reachableOrder<R extends OrderRow>(
    client: PoolClient,
    caller: PurchasingCaller,
    load: () => Promise<R | null>,
  ): Promise<R> {
    const { scope } = await this.access(client, caller);
    await this.requireOrdersOn(client, caller);
    const row = await load();
    if (row === null) throw notFound();
    await this.requireStore(client, caller, row.store_id, scope);
    return row;
  }

  getOrder(caller: PurchasingCaller, orderId: string): Promise<Body> {
    return this.run(caller, async (client) => orderBody(await this.reachableOrder(client, caller, () => readOrder(client, orderId))));
  }

  async createOrder(caller: PurchasingCaller, storeId: string, input: CreateOrderInput): Promise<Body> {
    const store = storeId.toLowerCase();
    const priced = priceLines(input.lines);
    const productIds = priced.map((l) => l.tenantProductRef);
    if (new Set(productIds).size !== productIds.length) throw invalid('A product may appear once per order.');
    // Both dates are YYYY-MM-DD, so text order is date order.
    if (input.expectedDate !== undefined && input.expectedDate < input.orderDate) {
      throw invalid('expectedDate must not be before orderDate.');
    }
    return this.run(caller, async (client) => {
      const timezone = await this.liveStore(client, caller, store);
      await this.requireOrdersOn(client, caller);
      const supplier = await loadSupplier(client, input.supplierId);
      if (supplier === null) throw notFound();
      if (!supplier.active) throw unprocessable('supplier_inactive', 'The supplier is inactive.');
      if (await isFutureBusinessDate(client, timezone, input.orderDate)) throw invalid('orderDate must not be in the future.');
      const products = await this.receivableProducts(client, caller.tenantId, productIds);
      await assertStockingUnits(client, store, priced);
      const currency = await tenantCurrencyCode(client, caller.tenantId);
      if (currency === null) throw notFound();

      const orderId = newId();
      await insertOrder(client, {
        id: orderId,
        tenantId: caller.tenantId,
        storeId: store,
        supplierId: supplier.id,
        supplierName: supplier.name,
        orderDate: input.orderDate,
        expectedDate: input.expectedDate ?? null,
        currencyCode: currency,
        totalCost: totalOf(priced),
        createdBy: caller.userId,
      });
      await insertOrderLines(
        client,
        caller.tenantId,
        orderId,
        priced.map((l, i) => ({ ...goodsLineFields(l, products), id: newId(), lineSeq: i + 1 })),
      );
      await this.audit(client, caller, {
        action: 'purchasing.purchase_order.recorded',
        targetType: 'purchase_order',
        targetId: orderId,
        storeId: store,
        metadata: { order_id: orderId, supplier_id: supplier.id, line_count: priced.length },
      });
      return orderBody((await readOrder(client, orderId))!);
    });
  }

  cancelOrder(caller: PurchasingCaller, orderId: string): Promise<Body> {
    return this.end(caller, orderId, 'cancelled');
  }

  closeOrder(caller: PurchasingCaller, orderId: string): Promise<Body> {
    return this.end(caller, orderId, 'closed');
  }

  private end(caller: PurchasingCaller, orderId: string, status: 'closed' | 'cancelled'): Promise<Body> {
    return this.run(caller, async (client) => {
      const order = await this.reachableOrder(client, caller, () => lockOrder(client, orderId));
      if (order.status !== 'open' && order.status !== 'partly_received') {
        throw unprocessable('order_not_open', 'The purchase order is received, closed or cancelled.');
      }
      if (status === 'cancelled' && order.status === 'partly_received') {
        throw unprocessable('order_has_receipts', 'Goods were received on the purchase order; close it instead.');
      }
      await endOrder(client, order.id, status, caller.userId);
      await this.audit(client, caller, {
        action: END_ACTION[status],
        targetType: 'purchase_order',
        targetId: order.id,
        storeId: order.store_id,
        metadata: { order_id: order.id, supplier_id: order.supplier_id, old_status: order.status },
      });
      return orderBody((await readOrder(client, order.id))!);
    });
  }
}
