/**
 * RT-1691 (W10 I-10b): the frozen posting body of a purchase document, read back from its rows. The intent is written
 * over this body (its `payloadHash`) and the posting feed offers the same body (through the catalog's inverted port
 * `PURCHASE_FEED_PORT`), so the offered item always matches the stored hash. Read only once the document's ERP
 * references are frozen; null when the document or a frozen reference is missing (not visible, or not frozen).
 */
import type { PurchaseFeedPort, PurchasePostingKind, PurchasePostingSource } from '../erp-sync';
import { notBeforeStart, readBooksDates } from './books-dates';
import { CURRENCY_SCALE, POSTED_COST_SCALE, atScale } from './purchasing.money';
import {
  goodsReceiptExternalId,
  itemRefBody,
  purchaseInvoiceBody,
  purchasePayloadHash,
  purchaseReceiptBody,
  purchaseReturnBody,
  supplierInvoiceExternalId,
  supplierPaymentBody,
  supplierReturnExternalId,
  warehouseRefBody,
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

/**
 * An amount as the posting feed carries it. Amounts are stored at six fractional digits and the contract allows four.
 * A document is recorded for posting only when nothing is lost here (`checkPostedCosts`, `checkPostedTotal` and, for a
 * payment, `checkPosted`), so an amount is never rounded on its way to ERPNext.
 */
const posted = (amount: string, scale: number): string => {
  const value = atScale(amount, scale);
  if (value === null) throw new Error(`A purchase amount has more than the ${scale} decimals it is posted with.`);
  return value;
};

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
      warehouseRef: warehouseRefBody(head.erpnext_warehouse_ref),
      lines: lines.map((l) => ({
        lineRef: l.id,
        erpnextItemRef: itemRefBody(l.erpnext_item_ref!),
        quantity: l.quantity,
        unit: l.stocking_unit,
        unitCost: posted(l.unit_cost, POSTED_COST_SCALE),
      })),
    }),
  );
}

/** The invoice's date, or the books start day when that is later. */
async function notBeforeBooksStart(client: Q, invoiceId: string, day: string): Promise<string> {
  const r = await client.query<{ tenant_id: string }>(`SELECT tenant_id::text AS tenant_id FROM supplier_invoices WHERE id = $1`, [invoiceId]);
  return notBeforeStart(await readBooksDates(client, r.rows[0]!.tenant_id), day);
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
  // RTV-127: a receipt with no intent was carried into the opening. Its lines are billed without naming it, from the
  // start day at the earliest; `supplierInvoiceDate` keeps the supplier's own date.
  const carried = new Set<string>();
  for (const receiptId of receipts) {
    // sequential: one PoolClient runs one query at a time.
    if ((await loadReceipt(client, receiptId))?.posting_status_id === null) carried.add(receiptId);
  }
  const businessDate = carried.size === 0 ? head.invoice_date : await notBeforeBooksStart(client, id, head.invoice_date);
  return sourceOf(
    businessDate,
    purchaseInvoiceBody({
      invoiceRef: head.id,
      basis: head.basis,
      supplier: supplierBody(head),
      supplierInvoiceNumber: head.supplier_invoice_number,
      dueDate: head.due_date,
      recordedAt: head.recorded_at,
      currencyCode: head.currency_code,
      vatApplies: head.vat_applies,
      supplierTotal: posted(head.supplier_total, CURRENCY_SCALE),
      againstReceipts: receipts.filter((r) => !carried.has(r)).map(goodsReceiptExternalId),
      ...(carried.size === 0 ? {} : { supplierInvoiceDate: head.invoice_date }),
      ...(head.erpnext_warehouse_ref === null ? {} : { warehouseRef: warehouseRefBody(head.erpnext_warehouse_ref) }),
      lines: lines.map((l) => ({
        lineRef: l.id,
        receiptLineRef: l.receipt_id !== null && carried.has(l.receipt_id) ? null : l.receipt_line_id,
        erpnextItemRef: itemRefBody(l.erpnext_item_ref!),
        quantity: l.quantity,
        unit: l.stocking_unit,
        unitCost: posted(l.unit_cost, POSTED_COST_SCALE),
      })),
    }),
  );
}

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
      amount: posted(head.amount, CURRENCY_SCALE),
      allocations: allocations.map((a) => ({
        invoiceExternalId: supplierInvoiceExternalId(a.invoice_id),
        amount: posted(a.amount, CURRENCY_SCALE),
      })),
      credits: credits.map((c) => ({
        returnExternalId: supplierReturnExternalId(c.return_id),
        amount: posted(c.amount, CURRENCY_SCALE),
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
      warehouseRef: warehouseRefBody(head.erpnext_warehouse_ref),
      lines: lines.map((l) => ({
        lineRef: l.id,
        receiptLineRef: l.receipt_line_id,
        erpnextItemRef: itemRefBody(l.erpnext_item_ref!),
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
