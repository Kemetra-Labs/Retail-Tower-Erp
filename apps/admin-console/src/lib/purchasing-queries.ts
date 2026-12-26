/**
 * RT-1693 purchasing data layer: typed wrappers over the generated `apiClient` for the operations of
 * `console-purchasing.openapi.yaml` (RT-1690 contract, RT-1691 runtime). Consume-only: costs, VAT,
 * matching, billing, outstanding amounts and posting are Backend-Core's; the Console sends what the
 * operator typed and shows what the server answers.
 *
 *   suppliers   list, read one (RT-1760), create, update
 *   receipts    list (per store), create (per store)
 *   invoices    list, create (`receipts` or `direct` basis)
 *   payments    list, create
 *   returns     list (per store), ask for one (per store): recorded at once or waiting (RTV-46)
 *   balances    one supplier's, how old the ERPNext reading is, ask for a new one (RTV-42)
 *
 * Every write takes an Idempotency-Key and replays under it. Same `{ status, data?, error?,
 * retryAfter? }` shape as the rest of `src/lib` (`resultOf`).
 */
import { apiClient } from "@/generated/client";
import type { PurchasingSchema } from "@/generated/schema";
import { resultOf } from "@/lib/api-result";

type Schemas = PurchasingSchema.components["schemas"];

export type Supplier = Schemas["Supplier"];
export type SupplierFields = Schemas["SupplierFields"];
export type UpdateSupplierRequest = Schemas["UpdateSupplierRequest"];
export type GoodsReceipt = Schemas["GoodsReceipt"];
export type CreateGoodsReceiptRequest = Schemas["CreateGoodsReceiptRequest"];
export type CreateGoodsLine = Schemas["CreateGoodsReceiptLine"];
export type SupplierInvoice = Schemas["SupplierInvoice"];
export type CreateSupplierInvoiceRequest = Schemas["CreateSupplierInvoiceRequest"];
export type SupplierPayment = Schemas["SupplierPayment"];
export type CreateSupplierPaymentRequest = Schemas["CreateSupplierPaymentRequest"];
export type SupplierReturn = Schemas["SupplierReturn"];
export type RequestSupplierReturnRequest = Schemas["RequestSupplierReturnRequest"];
export type SupplierReturnRequestResult = Schemas["SupplierReturnRequestResult"];
export type ReturnReason = SupplierReturn["reason"];
export type PostingState = Schemas["PostingState"];
export type PostingStatus = PostingState["status"];
export type PaymentMethod = SupplierPayment["method"];
export type SupplierBalance = Schemas["SupplierBalance"];
export type BalanceReading = Schemas["BalanceReading"];
export type InvoiceBalance = Schemas["InvoiceBalance"];
export type ReturnReference = Schemas["ReturnReference"];
export type PaymentRefusalDetails = Schemas["PaymentRefusalDetails"];

/** One page of any purchasing list: the items and the opaque token of the next page, if any. */
export interface PurchasingPage<T> {
  items: T[];
  nextPageToken?: string;
}

const SUPPLIERS = "/api/v1/purchasing/suppliers" as const;
const SUPPLIER = "/api/v1/purchasing/suppliers/{supplierId}" as const;
const SUPPLIER_BALANCE = "/api/v1/purchasing/suppliers/{supplierId}/balance" as const;
const BALANCE_READING = "/api/v1/purchasing/supplier-balance-reading" as const;
const RECEIPTS = "/api/v1/purchasing/stores/{storeId}/goods-receipts" as const;
const INVOICES = "/api/v1/purchasing/supplier-invoices" as const;
const PAYMENTS = "/api/v1/purchasing/supplier-payments" as const;
const RETURNS = "/api/v1/purchasing/stores/{storeId}/supplier-returns" as const;
const RETURN_REQUESTS = "/api/v1/purchasing/stores/{storeId}/supplier-return-requests" as const;

const keyed = (idempotencyKey: string) => ({ "Idempotency-Key": idempotencyKey });

export async function listSuppliers(query: { includeInactive?: boolean; pageToken?: string }) {
  return resultOf(await apiClient.GET(SUPPLIERS, { params: { query } }));
}

export async function getSupplier(supplierId: string) {
  return resultOf(await apiClient.GET(SUPPLIER, { params: { path: { supplierId } } }));
}

export async function createSupplier(body: SupplierFields, idempotencyKey: string) {
  return resultOf(
    await apiClient.POST(SUPPLIERS, {
      params: { header: keyed(idempotencyKey) },
      body: body as Schemas["CreateSupplierRequest"],
    }),
  );
}

export async function updateSupplier(
  supplierId: string,
  body: UpdateSupplierRequest,
  idempotencyKey: string,
) {
  return resultOf(
    await apiClient.PATCH(SUPPLIER, {
      params: { path: { supplierId }, header: keyed(idempotencyKey) },
      body,
    }),
  );
}

export async function listGoodsReceipts(
  storeId: string,
  query: { supplierId?: string; billing?: GoodsReceipt["billing"]; pageToken?: string },
) {
  return resultOf(await apiClient.GET(RECEIPTS, { params: { path: { storeId }, query } }));
}

export async function createGoodsReceipt(
  storeId: string,
  body: CreateGoodsReceiptRequest,
  idempotencyKey: string,
) {
  return resultOf(
    await apiClient.POST(RECEIPTS, {
      params: { path: { storeId }, header: keyed(idempotencyKey) },
      body,
    }),
  );
}

export async function listSupplierInvoices(query: {
  supplierId?: string;
  payment?: SupplierInvoice["payment"];
  pageToken?: string;
}) {
  return resultOf(await apiClient.GET(INVOICES, { params: { query } }));
}

export async function createSupplierInvoice(
  body: CreateSupplierInvoiceRequest,
  idempotencyKey: string,
) {
  return resultOf(
    await apiClient.POST(INVOICES, { params: { header: keyed(idempotencyKey) }, body }),
  );
}

export async function listSupplierPayments(query: { supplierId?: string; pageToken?: string }) {
  return resultOf(await apiClient.GET(PAYMENTS, { params: { query } }));
}

export async function createSupplierPayment(
  body: CreateSupplierPaymentRequest,
  idempotencyKey: string,
) {
  return resultOf(
    await apiClient.POST(PAYMENTS, { params: { header: keyed(idempotencyKey) }, body }),
  );
}

export async function listSupplierReturns(storeId: string, query: { pageToken?: string }) {
  return resultOf(await apiClient.GET(RETURNS, { params: { path: { storeId }, query } }));
}

/** Records the return when the shop's write-off rule lets it pass, else sends it for approval. */
export async function requestSupplierReturn(
  storeId: string,
  body: RequestSupplierReturnRequest,
  idempotencyKey: string,
) {
  return resultOf(
    await apiClient.POST(RETURN_REQUESTS, {
      params: { path: { storeId }, header: keyed(idempotencyKey) },
      body,
    }),
  );
}

export async function getSupplierBalance(supplierId: string) {
  return resultOf(await apiClient.GET(SUPPLIER_BALANCE, { params: { path: { supplierId } } }));
}

export async function getBalanceReading() {
  return resultOf(await apiClient.GET(BALANCE_READING, {}));
}

/** Ask ERPNext for a new reading. Asking while one is awaited returns that one. */
export async function requestBalanceReading(idempotencyKey: string) {
  return resultOf(
    await apiClient.POST(BALANCE_READING, { params: { header: keyed(idempotencyKey) } }),
  );
}
