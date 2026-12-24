/**
 * RT-1691 (W10 I-10b): the wire bodies of the Console purchasing contract (console-purchasing.openapi.yaml), built from
 * the module's rows. Pure.
 */
import type { PurchasePostingRow } from '../erp-sync';
import type { OrderWithLines } from './purchase-orders.store';
import type { ReceiptLineRow, ReceiptRow, SupplierRow } from './purchasing.store';
import type { InvoiceBalanceRow } from './supplier-balance.store';
import type { AllocationRow, CreditRow, InvoiceLineRow, InvoiceRow, PaymentRow } from './supplier-invoices.store';
import type { ReturnLineRow, ReturnRow } from './supplier-returns.store';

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

/** Contract `PostingState.status` of a stored posting status. */
function postingStatusOf(status: string): string {
  switch (status) {
    case 'posted':
    case 'verified_noop':
      return 'posted';
    case 'failed_transient':
      return 'failed';
    case 'permanently_rejected':
      return 'rejected';
    case 'not_enabled':
      return 'not_enabled';
    default:
      return 'pending';
  }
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
        ...(row.resendRef === null ? {} : { resendRef: row.resendRef }),
      };
    default:
      return { status: 'pending', updatedAt };
  }
}

/** What a receipt line and an order line both show. */
function goodsLineBody(l: Pick<ReceiptLineRow, 'id' | 'tenant_product_ref' | 'product_name' | 'quantity' | 'stocking_unit' | 'unit_cost' | 'line_cost'>): Body {
  return {
    lineRef: l.id,
    tenantProductRef: l.tenant_product_ref,
    productName: l.product_name,
    quantity: l.quantity,
    stockingUnit: l.stocking_unit,
    unitCost: l.unit_cost,
    lineCost: l.line_cost,
  };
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
      ...goodsLineBody(l),
      returnedQuantity: l.returned_quantity,
      ...(l.purchase_order_line_id === null ? {} : { orderLineRef: l.purchase_order_line_id, orderCountedQuantity: l.order_counted_quantity }),
    })),
    totalCost: row.total_cost,
    billing: row.invoice_id === null ? 'unbilled' : 'billed',
    invoiceId: row.invoice_id,
    ...(row.purchase_order_id === null ? {} : { purchaseOrderId: row.purchase_order_id }),
    posting: postingStateBody(posting, 'Purchase Receipt'),
  };
}

/** Contract `PurchaseOrder`. Nothing is on the way once the order is received, closed or cancelled. */
export function orderBody(row: OrderWithLines): Body {
  const expecting = row.status === 'open' || row.status === 'partly_received';
  return {
    orderId: row.id,
    storeId: row.store_id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    orderDate: row.order_date,
    expectedDate: row.expected_date,
    recordedAt: row.recorded_at,
    currencyCode: row.currency_code,
    status: row.status,
    lines: row.lines.map((l) => ({
      ...goodsLineBody(l),
      receivedQuantity: l.received_quantity,
      onTheWayQuantity: expecting ? l.left_quantity : '0.0000',
    })),
    totalCost: row.total_cost,
    endedAt: row.ended_at,
    erpPosting: 'not_sent',
  };
}

/** Contract `ReturnReference` (`postingStatus` as `PostingState.status`). */
export function returnReferenceBody(ref: InvoiceBalanceRow['blocking'][number]): Body {
  return { returnId: ref.returnId, storeId: ref.storeId, businessDate: ref.businessDate, postingStatus: postingStatusOf(ref.postingStatus) };
}

/** The contract's ceiling of returns named on an invoice or a refusal. */
export const MAX_BLOCKING_RETURNS = 200;

/** Contract `InvoiceBalance`. */
function balanceBody(row: InvoiceBalanceRow): Body {
  return {
    state: row.state,
    owedAmount: row.owed,
    availableAmount: row.available,
    creditAmount: row.credit,
    paidNotInErpnextAmount: row.not_in_erpnext,
    blockingReturns: row.blocking.slice(0, MAX_BLOCKING_RETURNS).map(returnReferenceBody),
  };
}

/** Contract `SupplierInvoice`. `paidAmount`, `outstandingAmount` and `payment` follow the balance (RTV-42). */
export function invoiceBody(
  row: InvoiceRow,
  lines: readonly InvoiceLineRow[],
  balance: InvoiceBalanceRow,
  posting: PurchasePostingRow | undefined,
): Body {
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
    paidAmount: balance.paid,
    outstandingAmount: balance.available ?? '0.000000',
    payment: balance.payment,
    balance: balanceBody(balance),
    note: row.note,
    posting: postingStateBody(posting, 'Purchase Invoice'),
  };
}

/** Contract `SupplierPayment`. */
export function paymentBody(
  row: PaymentRow,
  allocations: readonly AllocationRow[],
  credits: readonly CreditRow[],
  posting: PurchasePostingRow | undefined,
): Body {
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
    ...(credits.length === 0 ? {} : { credits: credits.map((c) => ({ returnId: c.return_id, amount: c.amount })) }),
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
