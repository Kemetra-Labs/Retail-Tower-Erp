/**
 * Receipts, returns and transfers over the RTV-28 harness, for the RTV-46 specs. Everything is made through the real routes.
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import { randomUUID } from 'node:crypto';

import { conforms, OWNER, STORE_A_X, STORE_A_Y, TENANT_A, type Person, type Tools } from './__http-harness';

const PURCHASING = '/api/v1/purchasing';
const TRANSFERS = '/api/inventory/v1/shipment-transfers';

/** A date `days` from today, in the time zone of the fixture's stores. */
export const day = (days = 0): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

export interface Receipt {
  readonly id: string;
  readonly supplierId: string;
  /** The receipt's lines, in order. */
  readonly lineRefs: readonly string[];
}

interface ReturnOptions {
  readonly quantity?: string;
  readonly goodsLeft?: boolean;
  readonly businessDate?: string;
  readonly storeId?: string;
  readonly key?: string;
}

export function kindTools(t: Tools) {
  const ok = async <T extends { status: number; body: unknown }>(work: PromiseLike<T>): Promise<Record<string, any>> => {
    const res = await work;
    if (res.status >= 300) throw new Error(`fixture answered ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body as Record<string, any>;
  };
  const returnBody = (receipt: Receipt, o: ReturnOptions) => ({
    receiptId: receipt.id,
    businessDate: o.businessDate ?? day(),
    reason: 'damaged',
    note: 'broken seals',
    lines: receipt.lineRefs.map((receiptLineRef) => ({ receiptLineRef, quantity: o.quantity ?? '2' })),
  });

  return {
    ok,
    /** Goods received at `storeId`, 5 of each product at 4.00. */
    async receipt(products: readonly string[], storeId = STORE_A_X): Promise<Receipt> {
      const supplier = await ok(t.send('post', OWNER, `${PURCHASING}/suppliers`, { name: `Supplier ${randomUUID()}` }));
      const receipt = await ok(
        t.send('post', OWNER, `${PURCHASING}/stores/${storeId}/goods-receipts`, {
          supplierId: supplier['supplierId'],
          businessDate: day(-3),
          lines: products.map((tenantProductRef) => ({ tenantProductRef, quantity: '5', stockingUnit: 'ea', unitCost: '4.00' })),
        }),
      );
      return {
        id: receipt['receiptId'],
        supplierId: supplier['supplierId'],
        lineRefs: receipt['lines'].map((l: { lineRef: string }) => l.lineRef),
      };
    },
    /** The new route: records the return, or lets it wait. */
    requestReturn: (who: Person, receipt: Receipt, o: ReturnOptions = {}) =>
      t
        .send('post', who, `${PURCHASING}/stores/${o.storeId ?? STORE_A_X}/supplier-return-requests`, {
          ...returnBody(receipt, o),
          goodsLeft: o.goodsLeft ?? false,
        }, o.key)
        .expect(conforms('SupplierReturnRequestResult', 'Error', 'console-purchasing.openapi')),
    /** The older route, which records the return at once. */
    directReturn: (who: Person, receipt: Receipt, o: ReturnOptions = {}) =>
      t.send('post', who, `${PURCHASING}/stores/${o.storeId ?? STORE_A_X}/supplier-returns`, returnBody(receipt, o), o.key),
    /** An unpaid invoice for one receipt. */
    async invoice(receipt: Receipt, total: string): Promise<string> {
      const invoice = await ok(
        t.send('post', OWNER, `${PURCHASING}/supplier-invoices`, {
          basis: 'receipts',
          supplierId: receipt.supplierId,
          supplierInvoiceNumber: randomUUID(),
          invoiceDate: day(-2),
          dueDate: day(20),
          vatApplies: false,
          supplierTotal: total,
          receiptIds: [receipt.id],
        }),
      );
      return invoice['invoiceId'];
    },
    pay: (receipt: Receipt, invoiceId: string, amount: string) =>
      ok(
        t.send('post', OWNER, `${PURCHASING}/supplier-payments`, {
          supplierId: receipt.supplierId,
          businessDate: day(),
          method: 'bank_transfer',
          amount,
          allocations: [{ invoiceId, amount }],
        }),
      ),
    /** Everything a return changes: its document, the receipt and the stock ledger. */
    async returned(receipt: Receipt) {
      const r = await t.db.query(
        `SELECT (SELECT count(*)::int FROM supplier_returns WHERE receipt_id = $1) AS returns,
                (SELECT sum(returned_quantity)::float FROM goods_receipt_lines WHERE receipt_id = $1) AS quantity,
                (SELECT count(*)::int FROM stock_movements m JOIN supplier_returns s ON s.id = m.event_ref_id
                  WHERE m.event_type = 'purchase_return' AND s.receipt_id = $1) AS movements`,
        [receipt.id],
      );
      return r.rows[0] as { returns: number; quantity: number; movements: number };
    },
    /** Shipment Transfers on, with what their ERPNext legs need. */
    async transfersOn(): Promise<void> {
      await t.db.query(
        `INSERT INTO tenant_inventory_settings (tenant_id, shipment_transfers_enabled, updated_by) VALUES ($1, true, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET shipment_transfers_enabled = true`,
        [TENANT_A, OWNER.userId],
      );
      await t.db.query(
        `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
         SELECT gen_random_uuid(), $1, v.store_id, v.purpose, v.ref
           FROM (VALUES ($2::uuid, 'stock', 'Store X - T'), ($3::uuid, 'stock', 'Store Y - T'), (NULL, 'transit', 'Transit - T')) AS v(store_id, purpose, ref)
          WHERE NOT EXISTS (SELECT 1 FROM erpnext_warehouse_map w
                             WHERE w.tenant_id = $1 AND w.purpose = v.purpose AND w.store_id IS NOT DISTINCT FROM v.store_id)`,
        [TENANT_A, STORE_A_X, STORE_A_Y],
      );
    },
    /** 10 of each product on the way from store X to store Y, sent by `dispatcher`. */
    async transfer(products: readonly string[], dispatcher: Person = OWNER) {
      for (const product of products) await this.mapItem(product);
      const created = await ok(
        t.send('post', OWNER, TRANSFERS, {
          sourceStoreId: STORE_A_X,
          destinationStoreId: STORE_A_Y,
          reason: null,
          lines: products.map((tenantProductRef) => ({ tenantProductRef, quantity: '10', stockingUnit: 'ea', trackingIdentityId: null })),
        }),
      );
      await ok(t.send('post', OWNER, `${TRANSFERS}/${created['id']}/approve`, { reservationExpiresAt: new Date(Date.now() + 86_400_000).toISOString() }));
      return ok(t.send('post', dispatcher, `${TRANSFERS}/${created['id']}/dispatch`, { note: null }));
    },
    mapItem: (product: string) =>
      t.db.query(
        `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
         VALUES (gen_random_uuid(), $1, $2::uuid, $2::text, 'confirmed', 'manual', $3, now())`,
        [TENANT_A, product, OWNER.userId],
      ),
    receive: (who: Person, transfer: Record<string, any>, quantity: string, line = 0) =>
      t.send('post', who, `${TRANSFERS}/${transfer['id']}/receipts`, {
        lines: [{ transferLineId: transfer['lines'][line].id, quantity, disposition: 'sellable', stockLocationId: null }],
        note: null,
      }),
    transferState: async (transfer: Record<string, any>) => (await ok(t.read(OWNER, `${TRANSFERS}/${transfer['id']}`)))['state'] as string,
    /** The new route: closes the transfer short, or lets that wait. */
    requestShortClose: (who: Person, transfer: Record<string, any>, reason = 'lost on the road', key?: string) =>
      t.send('post', who, `${TRANSFERS}/${transfer['id']}/short-close-requests`, { reason }, key).expect(conforms('WriteOffRequest')),
    /** The older route. */
    directClose: (who: Person, transfer: Record<string, any>, shortCloseReason: string | null) =>
      t.send('post', who, `${TRANSFERS}/${transfer['id']}/close`, { shortCloseReason }),
  };
}

export type KindTools = ReturnType<typeof kindTools>;
