/**
 * RT-1691 (W10 I-10b): the wire bodies of the Console purchasing contract (console-purchasing.openapi.yaml), built from
 * the module's rows. Pure.
 */
import type { PurchasePostingRow } from '../catalog';
import type { ReceiptLineRow, ReceiptRow, SupplierRow } from './purchasing.store';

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
