/**
 * RT-1691 (W10 I-10b): the frozen ERP posting bodies of the purchase documents (posting-feed.yaml 1.19.0-draft,
 * RT-1692) and their provenance keys. Pure: the service reads the frozen rows and calls these, and the posting feed
 * projection rebuilds the offered body from the same rows with the same functions, so the offered item always matches
 * the `payloadHash` stored at intent creation.
 */
import { createHash } from 'node:crypto';

import { canonicalJson } from '../common/hashing/canonical-json';

/** The provenance source system of every Retail Tower purchase document (as the sale, count and transfer chains). */
export const PURCHASE_SOURCE_SYSTEM = 'retail-tower';

export const goodsReceiptExternalId = (receiptId: string): string => `goods_receipt:${receiptId}`;
export const supplierInvoiceExternalId = (invoiceId: string): string => `supplier_invoice:${invoiceId}`;
export const supplierPaymentExternalId = (paymentId: string): string => `supplier_payment:${paymentId}`;
export const supplierReturnExternalId = (returnId: string): string => `supplier_return:${returnId}`;

/** Contract `PurchaseSupplier`: the supplier frozen with the intent (the Connector's mirror key is `supplierRef`). */
interface PurchaseSupplierBody {
  readonly supplierRef: string;
  readonly name: string;
  readonly taxRegistrationNumber: string | null;
}

const supplierOf = (s: PurchaseSupplierBody): PurchaseSupplierBody => ({
  supplierRef: s.supplierRef,
  name: s.name,
  taxRegistrationNumber: s.taxRegistrationNumber,
});

/** Contract `ErpnextItemRef` and `ErpnextWarehouseRef`: the frozen ERPNext name with its document type. */
interface ItemRefBody {
  readonly doctype: 'Item';
  readonly name: string;
}
interface WarehouseRefBody {
  readonly doctype: 'Warehouse';
  readonly name: string;
}
export const itemRefBody = (name: string): ItemRefBody => ({ doctype: 'Item', name });
export const warehouseRefBody = (name: string): WarehouseRefBody => ({ doctype: 'Warehouse', name });

/** Contract `PurchaseLine`. */
interface PurchaseLineBody {
  readonly lineRef: string;
  readonly erpnextItemRef: ItemRefBody;
  readonly quantity: string;
  readonly unit: string;
  readonly unitCost: string;
}

/** Contract `PurchaseReceiptPosting`. */
export interface PurchaseReceiptBody {
  readonly receiptRef: string;
  readonly storeId: string;
  readonly supplier: PurchaseSupplierBody;
  readonly recordedAt: string;
  readonly supplierDeliveryNote: string | null;
  readonly currencyCode: string;
  readonly warehouseRef: WarehouseRefBody;
  readonly lines: readonly PurchaseLineBody[];
}

/** The `purchaseReceipt` body of a goods receipt, from its frozen head and lines (lines in `line_seq` order). */
export function purchaseReceiptBody(input: PurchaseReceiptBody): PurchaseReceiptBody {
  return {
    receiptRef: input.receiptRef,
    storeId: input.storeId,
    supplier: supplierOf(input.supplier),
    recordedAt: input.recordedAt,
    supplierDeliveryNote: input.supplierDeliveryNote,
    currencyCode: input.currencyCode,
    warehouseRef: input.warehouseRef,
    lines: input.lines.map((l) => ({
      lineRef: l.lineRef,
      erpnextItemRef: l.erpnextItemRef,
      quantity: l.quantity,
      unit: l.unit,
      unitCost: l.unitCost,
    })),
  };
}

/** Contract `PurchaseInvoiceLine`. */
interface PurchaseInvoiceLineBody extends PurchaseLineBody {
  readonly receiptLineRef: string | null;
}

/** Contract `PurchaseInvoicePosting`: `receipts` names `againstReceipts`, `direct` its `warehouseRef`. */
export interface PurchaseInvoiceBody {
  readonly invoiceRef: string;
  readonly basis: 'receipts' | 'direct';
  readonly supplier: PurchaseSupplierBody;
  readonly supplierInvoiceNumber: string;
  readonly dueDate: string;
  readonly recordedAt: string;
  readonly currencyCode: string;
  readonly vatApplies: boolean;
  readonly supplierTotal: string;
  readonly againstReceipts?: readonly string[];
  /** RTV-127: the supplier's date, when the invoice posts later than it (lines of receipts from before the books). */
  readonly supplierInvoiceDate?: string;
  readonly warehouseRef?: WarehouseRefBody;
  readonly lines: readonly PurchaseInvoiceLineBody[];
}

/** The `purchaseInvoice` body of a supplier invoice, from its frozen head and lines (lines in `line_seq` order). */
export function purchaseInvoiceBody(input: PurchaseInvoiceBody): PurchaseInvoiceBody {
  return {
    invoiceRef: input.invoiceRef,
    basis: input.basis,
    supplier: supplierOf(input.supplier),
    supplierInvoiceNumber: input.supplierInvoiceNumber,
    dueDate: input.dueDate,
    recordedAt: input.recordedAt,
    currencyCode: input.currencyCode,
    vatApplies: input.vatApplies,
    supplierTotal: input.supplierTotal,
    ...(input.basis === 'receipts' ? { againstReceipts: [...(input.againstReceipts ?? [])] } : { warehouseRef: input.warehouseRef! }),
    ...(input.supplierInvoiceDate === undefined ? {} : { supplierInvoiceDate: input.supplierInvoiceDate }),
    lines: input.lines.map((l) => ({
      lineRef: l.lineRef,
      receiptLineRef: l.receiptLineRef,
      erpnextItemRef: l.erpnextItemRef,
      quantity: l.quantity,
      unit: l.unit,
      unitCost: l.unitCost,
    })),
  };
}

/** Contract `SupplierPaymentPosting`. */
export interface SupplierPaymentBody {
  readonly paymentRef: string;
  readonly supplier: PurchaseSupplierBody;
  readonly method: 'cash' | 'bank_transfer';
  readonly storeId: string | null;
  readonly reference: string | null;
  readonly recordedAt: string;
  readonly currencyCode: string;
  readonly amount: string;
  readonly allocations: readonly { readonly invoiceExternalId: string; readonly amount: string }[];
  /** RTV-42: the supplier credit used; left out when none, so such a body and its hash are as before. */
  readonly credits?: readonly { readonly returnExternalId: string; readonly amount: string }[];
}

/** The `supplierPayment` body of a supplier payment, from its frozen head and allocations (in `alloc_seq` order). */
export function supplierPaymentBody(input: SupplierPaymentBody): SupplierPaymentBody {
  return {
    paymentRef: input.paymentRef,
    supplier: supplierOf(input.supplier),
    method: input.method,
    storeId: input.storeId,
    reference: input.reference,
    recordedAt: input.recordedAt,
    currencyCode: input.currencyCode,
    amount: input.amount,
    allocations: input.allocations.map((a) => ({ invoiceExternalId: a.invoiceExternalId, amount: a.amount })),
    ...(input.credits === undefined || input.credits.length === 0
      ? {}
      : { credits: input.credits.map((c) => ({ returnExternalId: c.returnExternalId, amount: c.amount })) }),
  };
}

/** Contract `PurchaseReturnPosting`. */
export interface PurchaseReturnBody {
  readonly returnRef: string;
  readonly storeId: string;
  readonly supplier: PurchaseSupplierBody;
  readonly recordedAt: string;
  readonly reason: string;
  readonly receiptExternalId: string;
  readonly invoiceExternalId: string | null;
  readonly warehouseRef: WarehouseRefBody;
  readonly lines: readonly {
    readonly lineRef: string;
    readonly receiptLineRef: string;
    readonly erpnextItemRef: ItemRefBody;
    readonly quantity: string;
    readonly unit: string;
  }[];
}

/** The `purchaseReturn` body of a return to a supplier, from its frozen head and lines (lines in `line_seq` order). */
export function purchaseReturnBody(input: PurchaseReturnBody): PurchaseReturnBody {
  return {
    returnRef: input.returnRef,
    storeId: input.storeId,
    supplier: supplierOf(input.supplier),
    recordedAt: input.recordedAt,
    reason: input.reason,
    receiptExternalId: input.receiptExternalId,
    invoiceExternalId: input.invoiceExternalId,
    warehouseRef: input.warehouseRef,
    lines: input.lines.map((l) => ({
      lineRef: l.lineRef,
      receiptLineRef: l.receiptLineRef,
      erpnextItemRef: l.erpnextItemRef,
      quantity: l.quantity,
      unit: l.unit,
    })),
  };
}

/** Canonical SHA-256 of a posting body (the same canonical JSON as the sale, count and transfer chains). */
export function purchasePayloadHash(body: object): string {
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}
