/**
 * RT-1691 (W10 I-10b): the wire bodies of the Console purchasing contract (console-purchasing.openapi.yaml), built from
 * the module's rows. Pure.
 */
import type { PurchasePostingRow } from '../erp-sync';
import type { ReceiptLineRow, ReceiptRow, SupplierRow } from './purchasing.store';
import type { AllocationRow, InvoiceLineRow, InvoiceRow, PaymentRow } from './supplier-invoices.store';
import type { ReturnLineRow, ReturnRow } from './supplier-returns.store';
import { COST_SCALE, fromScaled, toScaled } from './purchasing.money';

type Body = Record<string, unknown>;

/** Contract `Supplier`. `erpMirror` follows the tenant's purchase posting switch (the Connector mirrors on posting). */
export function supplierBody(row: SupplierRow, postingOn: boolean): Body {
  return {
    supplierId: row.id,
    name: row.name,
    taxRegistrationNumber: row.tax_registration_number,
    phone: row.phone,
    defaultPaymentTermsDays: row.default_payment_terms_days,
    note: row.note,
    active: row.active,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    erpMirror: postingOn ? 'pending' : 'not_enabled',
  };
}

const REJECTION_REASONS: ReadonlySet<string> = new Set(['validation', 'closed_period', 'unmapped_item', 'unmapped_account']);

/** The ERPNext document of a posted row: `{doctype, name}` JSON text, or a bare name of the kind's doctype. */
function erpDocumentOf(ref: string, fallbackDoctype: string): Body {
  try {
    const parsed = JSON.parse(ref) as { doctype?: unknown; name?: unknown };
    if (typeof parsed.doctype === 'string' && typeof parsed.name === 'string') {
      return { doctype: parsed.doctype, name: parsed.name };
    }
  } catch {
    // A bare document name.
  }
  return { doctype: fallbackDoctype, name: ref };
}

/** Contract `PostingState`. A document without an intent is `not_enabled` (posting was off when it was recorded). */
export function postingStateBody(row: PurchasePostingRow | undefined, doctype: string): Body {
  if (row === undefined) return { status: 'not_enabled' };
  const updatedAt = row.updatedAt.toISOString();
  switch (row.status) {
    case 'posted':
    case 'verified_noop':
      return row.documentRef !== null
        ? { status: 'posted', erpDocument: erpDocumentOf(row.documentRef, doctype), updatedAt }
        : { status: 'posted', updatedAt };
    case 'failed_transient':
      return { status: 'failed', updatedAt };
    case 'permanently_rejected':
      return {
        status: 'rejected',
        reason: row.rejectionCategory !== null && REJECTION_REASONS.has(row.rejectionCategory) ? row.rejectionCategory : 'other',
        updatedAt,
      };
    default:
      return { status: 'pending', updatedAt };
  }
}

/** Contract `GoodsReceipt`. */
export function receiptBody(row: ReceiptRow, lines: readonly ReceiptLineRow[], posting: PurchasePostingRow | undefined): Body {
  return {
    receiptId: row.id,
    storeId: row.store_id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    businessDate: row.business_date,
    recordedAt: row.recorded_at,
    supplierDeliveryNote: row.supplier_delivery_note,
    note: row.note,
    currencyCode: row.currency_code,
    lines: lines.map((l) => ({
      lineRef: l.id,
      tenantProductRef: l.tenant_product_ref,
      productName: l.product_name,
      quantity: l.quantity,
      stockingUnit: l.stocking_unit,
      unitCost: l.unit_cost,
      lineCost: l.line_cost,
      returnedQuantity: l.returned_quantity,
    })),
    totalCost: row.total_cost,
    billing: row.invoice_id === null ? 'unbilled' : 'billed',
    invoiceId: row.invoice_id,
    posting: postingStateBody(posting, 'Purchase Receipt'),
  };
}

/** Contract `InvoicePaymentState`, from the paid amount against the supplier's total. */
function paymentState(paid: bigint, total: bigint): 'unpaid' | 'partly_paid' | 'paid' {
  if (paid >= total) return 'paid';
  return paid > 0n ? 'partly_paid' : 'unpaid';
}

/** A stored NUMERIC(19,6) amount as a scale-6 BigInt (the column scale, so never null). */
const scaled = (amount: string): bigint => toScaled(amount, COST_SCALE)!;

/** Contract `SupplierInvoice`. */
export function invoiceBody(
  row: InvoiceRow,
  lines: readonly InvoiceLineRow[],
  posting: PurchasePostingRow | undefined,
): Body {
  const paid = scaled(row.paid_amount);
  const total = scaled(row.supplier_total);
  return {
    invoiceId: row.id,
    basis: row.basis,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    supplierInvoiceNumber: row.supplier_invoice_number,
    invoiceDate: row.invoice_date,
    dueDate: row.due_date,
    recordedAt: row.recorded_at,
    storeId: row.store_id,
    receiptIds: [...new Set(lines.flatMap((l) => (l.receipt_id === null ? [] : [l.receipt_id])))],
    currencyCode: row.currency_code,
    vatApplies: row.vat_applies,
    netAmount: row.net_amount,
    vatAmount: row.vat_amount,
    supplierTotal: row.supplier_total,
    lines: lines.map((l) => ({
      lineRef: l.id,
      receiptId: l.receipt_id,
      receiptLineRef: l.receipt_line_id,
      tenantProductRef: l.tenant_product_ref,
      productName: l.product_name,
      quantity: l.quantity,
      stockingUnit: l.stocking_unit,
      unitCost: l.unit_cost,
      lineCost: l.line_cost,
    })),
    paidAmount: row.paid_amount,
    outstandingAmount: fromScaled(total > paid ? total - paid : 0n, COST_SCALE),
    payment: paymentState(paid, total),
    note: row.note,
    posting: postingStateBody(posting, 'Purchase Invoice'),
  };
}

/** Contract `SupplierPayment`. */
export function paymentBody(row: PaymentRow, allocations: readonly AllocationRow[], posting: PurchasePostingRow | undefined): Body {
  return {
    paymentId: row.id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    businessDate: row.business_date,
    recordedAt: row.recorded_at,
    method: row.method,
    storeId: row.store_id,
    currencyCode: row.currency_code,
    amount: row.amount,
    reference: row.reference,
    allocations: allocations.map((a) => ({ invoiceId: a.invoice_id, amount: a.amount })),
    note: row.note,
    posting: postingStateBody(posting, 'Payment Entry'),
  };
}

/** Contract `SupplierReturn`. */
export function returnBody(row: ReturnRow, lines: readonly ReturnLineRow[], posting: PurchasePostingRow | undefined): Body {
  return {
    returnId: row.id,
    storeId: row.store_id,
    receiptId: row.receipt_id,
    invoiceId: row.invoice_id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    businessDate: row.business_date,
    recordedAt: row.recorded_at,
    reason: row.reason,
    note: row.note,
    currencyCode: row.currency_code,
    lines: lines.map((l) => ({
      lineRef: l.id,
      receiptLineRef: l.receipt_line_id,
      tenantProductRef: l.tenant_product_ref,
      productName: l.product_name,
      quantity: l.quantity,
      stockingUnit: l.stocking_unit,
      unitCost: l.unit_cost,
      lineCost: l.line_cost,
    })),
    totalCost: row.total_cost,
    posting: postingStateBody(posting, 'Purchase Receipt'),
  };
}
