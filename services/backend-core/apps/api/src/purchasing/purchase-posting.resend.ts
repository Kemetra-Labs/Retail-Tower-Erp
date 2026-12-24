/**
 * RTV-79: send a purchase document that ERPNext refused again, once its cause is fixed. The purchasing side of
 * `PURCHASE_FEED_PORT`; the posting row, the stock effects and the audit are the caller's (`repairPosting`).
 *
 * Amounts, quantities, dates and the external id never change. Only a goods receipt and a `direct` invoice that were
 * refused outright take the current ERPNext names of their products and store: nothing is billed or returned against an
 * unposted document, so no other row holds the old names. When the attempts merely ran out, ERPNext may already hold
 * the document, so it goes out again exactly as it was and the Connector recognises it.
 *
 * A payment is never sent again. One refused outright counts as not paid and is recorded anew. One whose attempts ran
 * out is settled by the next supplier balance reading (RTV-42), which shows whether ERPNext has it; by then the person
 * may have recorded it anew, and sending both would pay twice.
 */
import {
  purchaseItemRefs,
  purchaseStoreWarehouseRef,
  type PurchaseFeedPort,
  type PurchaseResend,
  type RefusedPurchasePosting,
} from '../erp-sync';
import { purchasePostingSource } from './purchase-posting.bodies';
import { freezeReceiptRefs, loadReceipt, loadReceiptLines, postingEnabled } from './purchasing.store';
import { freezeInvoiceWarehouse, loadInvoice, loadInvoiceLines, refreezeInvoiceItems } from './supplier-invoices.store';

type Q = Parameters<typeof loadReceipt>[0];

/** The goods a document brings in under its own ERPNext names, and how to freeze new ones; null when it has none. */
interface OwnGoods {
  readonly storeId: string;
  readonly productIds: readonly string[];
  readonly freeze: (warehouse: string, items: ReadonlyMap<string, string>) => Promise<void>;
}

async function ownGoods(client: Q, { kind, sourceRefId: id }: RefusedPurchasePosting): Promise<OwnGoods | null> {
  if (kind === 'purchase_receipt') {
    const receipt = await loadReceipt(client, id);
    if (receipt === null) return null;
    const lines = await loadReceiptLines(client, [id]);
    return {
      storeId: receipt.store_id,
      productIds: lines.map((l) => l.tenant_product_ref),
      freeze: (warehouse, items) => freezeReceiptRefs(client, id, warehouse, items),
    };
  }
  if (kind !== 'purchase_invoice') return null;
  const invoice = await loadInvoice(client, id);
  if (invoice === null || invoice.basis !== 'direct' || invoice.store_id === null) return null;
  const lines = await loadInvoiceLines(client, [id]);
  return {
    storeId: invoice.store_id,
    productIds: lines.map((l) => l.tenant_product_ref),
    freeze: async (warehouse, items) => {
      await refreezeInvoiceItems(client, id, items);
      await freezeInvoiceWarehouse(client, id, warehouse);
    },
  };
}

async function resend(client: Q, refused: RefusedPurchasePosting): Promise<PurchaseResend> {
  if (refused.kind === 'supplier_payment') return { refusal: 'payment_not_resent' };
  const before = await purchasePostingSource(client, refused.kind, refused.sourceRefId);
  if (before?.payloadHash !== refused.payloadHash) return { refusal: 'payload_drift' };
  const goods = refused.rejectionCategory === 'retry_budget_exhausted' ? null : await ownGoods(client, refused);
  if (goods === null) return { payloadHash: refused.payloadHash };

  const warehouse = await purchaseStoreWarehouseRef(client, goods.storeId);
  const items = await purchaseItemRefs(client, goods.productIds);
  if (warehouse === null || goods.productIds.some((p) => !items.has(p))) return { refusal: 'mapping_missing' };
  await goods.freeze(warehouse, items);
  const after = await purchasePostingSource(client, refused.kind, refused.sourceRefId);
  if (after === null) throw new Error('A refused purchase document lost its body when its ERPNext names were frozen again.');
  return { payloadHash: after.payloadHash };
}

/** The purchasing side's implementation of the catalog's inverted port. */
export const purchaseFeedAdapter: PurchaseFeedPort = {
  postingSource: purchasePostingSource,
  postingOn: postingEnabled,
  resend,
};
