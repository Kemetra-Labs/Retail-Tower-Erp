/**
 * RT-1691 (W10 I-10b): the frozen posting body of a purchase document, read back from its rows. The intent is written
 * over this body (its `payloadHash`) and the posting feed offers the same body (through the catalog's inverted port
 * `PURCHASE_FEED_PORT`), so the offered item always matches the stored hash. Read only once the document's ERP
 * references are frozen; null when the document or a frozen reference is missing (not visible, or not frozen).
 */
import type { PurchaseFeedPort, PurchasePostingKind, PurchasePostingSource } from '../erp-sync';
import { CURRENCY_SCALE, atScale } from './purchasing.money';
import {
  goodsReceiptExternalId,
  purchaseInvoiceBody,
  purchasePayloadHash,
  purchaseReceiptBody,
  purchaseReturnBody,
  supplierInvoiceExternalId,
  supplierPaymentBody,
  supplierReturnExternalId,
} from './purchasing.posting';
import { loadReceipt, loadReceiptLines } from './purchasing.store';
import {
  loadAllocations,
  loadCredits,
  loadInvoice,
  loadInvoiceLines,
  loadPayment,
} from './supplier-invoices.store';
import { loadReturn, loadReturnLines } from './supplier-returns.store';

type Q = Parameters<PurchaseFeedPort['postingSource']>[0];

const supplierBody = (r: {
  supplier_id: string;
  supplier_name: string;
  supplier_tax_registration_number: string | null;
}) => ({
  supplierRef: r.supplier_id,
  name: r.supplier_name,
  taxRegistrationNumber: r.supplier_tax_registration_number,
});

/** The source of a body: the body, its business date and its hash. */
const sourceOf = (businessDate: string, body: object): PurchasePostingSource => ({
  businessDate,
  body,
  payloadHash: purchasePayloadHash(body),
});

async function receiptSource(client: Q, id: string): Promise<PurchasePostingSource | null> {
  const head = await loadReceipt(client, id);
  if (head === null || head.erpnext_warehouse_ref === null) return null;
  const lines = await loadReceiptLines(client, [id]);
  if (lines.length === 0 || lines.some((l) => l.erpnext_item_ref === null)) return null;
  return sourceOf(
    head.business_date,
    purchaseReceiptBody({
      receiptRef: head.id,
      storeId: head.store_id,
      supplier: supplierBody(head),
      recordedAt: head.recorded_at,
      supplierDeliveryNote: head.supplier_delivery_note,
      currencyCode: head.currency_code,
      warehouseRef: head.erpnext_warehouse_ref,
      lines: lines.map((l) => ({
        lineRef: l.id,
        erpnextItemRef: l.erpnext_item_ref!,
        quantity: l.quantity,
        unit: l.stocking_unit,
        unitCost: l.unit_cost,
      })),
    }),
  );
}

async function invoiceSource(client: Q, id: string): Promise<PurchasePostingSource | null> {
  const head = await loadInvoice(client, id);
  if (head === null || (head.basis === 'direct' && head.erpnext_warehouse_ref === null))
    return null;
  const lines = await loadInvoiceLines(client, [id]);
  if (lines.length === 0 || lines.some((l) => l.erpnext_item_ref === null)) return null;
  const receipts = [
    ...new Set(lines.flatMap((l) => (l.receipt_id === null ? [] : [l.receipt_id]))),
  ];
  return sourceOf(
    head.invoice_date,
    purchaseInvoiceBody({
      invoiceRef: head.id,
      basis: head.basis,
      supplier: supplierBody(head),
      supplierInvoiceNumber: head.supplier_invoice_number,
      dueDate: head.due_date,
      recordedAt: head.recorded_at,
      currencyCode: head.currency_code,
      vatApplies: head.vat_applies,
      supplierTotal: head.supplier_total,
      againstReceipts: receipts.map(goodsReceiptExternalId),
      ...(head.erpnext_warehouse_ref === null ? {} : { warehouseRef: head.erpnext_warehouse_ref }),
      lines: lines.map((l) => ({
        lineRef: l.id,
        receiptLineRef: l.receipt_line_id,
        erpnextItemRef: l.erpnext_item_ref!,
        quantity: l.quantity,
        unit: l.stocking_unit,
        unitCost: l.unit_cost,
      })),
    }),
  );
}

/**
 * RTV-42: a payment's amounts as the posting feed carries them. They are stored at six fractional digits and the
 * contract allows four; a payment is recorded for posting only in whole currency units and cents (`checkPosted`).
 */
const posted = (amount: string): string => {
  const value = atScale(amount, CURRENCY_SCALE);
  if (value === null) throw new Error('A supplier payment amount has more decimals than its currency.');
  return value;
};

async function paymentSource(client: Q, id: string): Promise<PurchasePostingSource | null> {
  const head = await loadPayment(client, id);
  if (head === null) return null;
  const allocations = await loadAllocations(client, [id]);
  if (allocations.length === 0) return null;
  const credits = await loadCredits(client, [id]);
  return sourceOf(
    head.business_date,
    supplierPaymentBody({
      paymentRef: head.id,
      supplier: supplierBody(head),
      method: head.method,
      storeId: head.store_id,
      reference: head.reference,
      recordedAt: head.recorded_at,
      currencyCode: head.currency_code,
      amount: posted(head.amount),
      allocations: allocations.map((a) => ({
        invoiceExternalId: supplierInvoiceExternalId(a.invoice_id),
        amount: posted(a.amount),
      })),
      credits: credits.map((c) => ({
        returnExternalId: supplierReturnExternalId(c.return_id),
        amount: posted(c.amount),
      })),
    }),
  );
}

async function returnSource(client: Q, id: string): Promise<PurchasePostingSource | null> {
  const head = await loadReturn(client, id);
  if (head === null || head.erpnext_warehouse_ref === null) return null;
  const lines = await loadReturnLines(client, [id]);
  if (lines.length === 0 || lines.some((l) => l.erpnext_item_ref === null)) return null;
  return sourceOf(
    head.business_date,
    purchaseReturnBody({
      returnRef: head.id,
      storeId: head.store_id,
      supplier: supplierBody(head),
      recordedAt: head.recorded_at,
      reason: head.reason,
      receiptExternalId: goodsReceiptExternalId(head.receipt_id),
      invoiceExternalId:
        head.invoice_id === null ? null : supplierInvoiceExternalId(head.invoice_id),
      warehouseRef: head.erpnext_warehouse_ref,
      lines: lines.map((l) => ({
        lineRef: l.id,
        receiptLineRef: l.receipt_line_id,
        erpnextItemRef: l.erpnext_item_ref!,
        quantity: l.quantity,
        unit: l.stocking_unit,
      })),
    }),
  );
}

/** The frozen posting body (and business date) of the purchase document behind an intent of `kind`. */
export function purchasePostingSource(
  client: Q,
  kind: PurchasePostingKind,
  sourceRefId: string,
): Promise<PurchasePostingSource | null> {
  switch (kind) {
    case 'purchase_receipt':
      return receiptSource(client, sourceRefId);
    case 'purchase_invoice':
      return invoiceSource(client, sourceRefId);
    case 'supplier_payment':
      return paymentSource(client, sourceRefId);
    case 'purchase_return':
      return returnSource(client, sourceRefId);
  }
}

/** The purchasing side's implementation of the catalog's inverted port. */
export const purchaseFeedAdapter: PurchaseFeedPort = { postingSource: purchasePostingSource };
