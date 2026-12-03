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

/** Contract `PurchaseSupplier`: the supplier frozen with the intent (the Connector's mirror key is `supplierRef`). */
export interface PurchaseSupplierBody {
  readonly supplierRef: string;
  readonly name: string;
  readonly taxRegistrationNumber: string | null;
}

/** Contract `PurchaseLine`. */
export interface PurchaseLineBody {
  readonly lineRef: string;
  readonly erpnextItemRef: string;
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
  readonly warehouseRef: string;
  readonly lines: readonly PurchaseLineBody[];
}

/** The `purchaseReceipt` body of a goods receipt, from its frozen head and lines (lines in `line_seq` order). */
export function purchaseReceiptBody(input: PurchaseReceiptBody): PurchaseReceiptBody {
  return {
    receiptRef: input.receiptRef,
    storeId: input.storeId,
    supplier: {
      supplierRef: input.supplier.supplierRef,
      name: input.supplier.name,
      taxRegistrationNumber: input.supplier.taxRegistrationNumber,
    },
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

/** Canonical SHA-256 of a posting body (the same canonical JSON as the sale, count and transfer chains). */
export function purchasePayloadHash(body: object): string {
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}
