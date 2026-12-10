/**
 * RT-1693 purchasing pages: the pure rules (no React, no client). Role gates mirror the contract's
 * roles (the server stays the authority), drafts are checked against the contract's shapes before
 * anything is sent, and machine codes pick catalog copy. The Console never computes a cost, a tax, an
 * outstanding amount or a posting state: those come from the server's answers.
 */
import type { MessageKey } from "@/i18n";
import type {
  CreateGoodsLine,
  CreateGoodsReceiptRequest,
  CreateSupplierInvoiceRequest,
  CreateSupplierPaymentRequest,
  CreateSupplierReturnRequest,
  PaymentMethod,
  PostingStatus,
  ReturnReason,
  SupplierFields,
} from "@/lib/purchasing-queries";

type Role = string | null | undefined;

const ADMIN_ROLES = new Set(["owner", "tenant_admin"]);
const STORE_ROLES = new Set(["owner", "tenant_admin", "store_manager"]);

/** Suppliers (read), goods receipts and returns: owner, tenant_admin, store_manager in its scope. */
export const canUseStorePurchasing = (role: Role): boolean => STORE_ROLES.has(role ?? "");
/** Supplier edits, supplier invoices and supplier payments: owner and tenant_admin only. */
export const canManagePurchasing = (role: Role): boolean => ADMIN_ROLES.has(role ?? "");

export type PurchasingTab = "suppliers" | "receipts" | "invoices" | "payments" | "returns";

const PURCHASING_TABS: readonly PurchasingTab[] = [
  "suppliers",
  "receipts",
  "invoices",
  "payments",
  "returns",
];

/** The tabs this role may open, in display order. */
export const TAB_KEY: Record<PurchasingTab, MessageKey> = {
  suppliers: "purchasing.tab.suppliers",
  receipts: "purchasing.tab.receipts",
  invoices: "purchasing.tab.invoices",
  payments: "purchasing.tab.payments",
  returns: "purchasing.tab.returns",
};

export function tabsFor(role: Role): PurchasingTab[] {
  if (canManagePurchasing(role)) return [...PURCHASING_TABS];
  if (canUseStorePurchasing(role)) return ["suppliers", "receipts", "returns"];
  return [];
}

export const POSTING_KEY: Record<PostingStatus, MessageKey> = {
  not_enabled: "purchasing.posting.not_enabled",
  pending: "purchasing.posting.pending",
  posted: "purchasing.posting.posted",
  failed: "purchasing.posting.failed",
  rejected: "purchasing.posting.rejected",
};

export const RETURN_REASONS: readonly ReturnReason[] = [
  "damaged",
  "expired",
  "wrong_item",
  "excess",
  "recall",
  "other",
];

export const PAYMENT_METHODS: readonly PaymentMethod[] = ["bank_transfer", "cash"];

/** True while any shown document was recorded with purchase posting off for the tenant. */
export const postingNotLive = (docs: readonly { posting: { status: PostingStatus } }[]): boolean =>
  docs.some((d) => d.posting.status === "not_enabled");

// ---------------------------------------------------------------------------------------------
// Field checks. Digits typed as Arabic-Indic or Persian are normalized to ASCII first (UX-12.20).

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

export function normalizeDigits(raw: string): string {
  return raw
    .replace(ARABIC_DIGITS, (d) => String((d.codePointAt(0) ?? 0) % 16))
    .replace(/[٫]/g, ".")
    .trim();
}

const DECIMAL = /^\d{1,13}(\.\d{1,6})?$/;
const QUANTITY = /^\d{1,13}(\.\d{1,4})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TRN = /^\d{9}$/;

const isZero = (v: string): boolean => /^0+(\.0+)?$/.test(v);

export type FieldError = MessageKey;
export type Errors<K extends string> = Partial<Record<K, FieldError>>;
export type Built<T, K extends string> = { ok: true; body: T } | { ok: false; errors: Errors<K> };

/** A money amount: up to 13 integer and 6 fractional digits; `positive` refuses zero. */
export function checkAmount(raw: string, positive: boolean): FieldError | undefined {
  const v = normalizeDigits(raw);
  if (!v) return "purchasing.errors.required";
  if (!DECIMAL.test(v)) return "purchasing.errors.amount";
  if (positive && isZero(v)) return "purchasing.errors.positive";
  return undefined;
}

/** A stocked quantity: positive, at most four decimals (the stock ledger's scale). */
export function checkQuantity(raw: string): FieldError | undefined {
  const v = normalizeDigits(raw);
  if (!v) return "purchasing.errors.required";
  if (!QUANTITY.test(v) || isZero(v)) return "purchasing.errors.quantity";
  return undefined;
}

/** "Today" as the operator's calendar date, `YYYY-MM-DD` (the server checks the store's zone). */
export function todayDate(): string {
  const now = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const checkDate = (raw: string): FieldError | undefined => {
  if (!raw) return "purchasing.errors.required";
  return DATE.test(raw) ? undefined : "purchasing.errors.date";
};

const optional = (raw: string): string | undefined => (raw.trim() ? raw.trim() : undefined);

// ---------------------------------------------------------------------------------------------
// Suppliers

export interface SupplierDraft {
  name: string;
  taxRegistrationNumber: string;
  phone: string;
  defaultPaymentTermsDays: string;
  note: string;
}

export type SupplierField = keyof SupplierDraft;

/** A supplier's fields as the edit form shows them; a new supplier's are empty (RT-1760: shared). */
export function supplierDraftOf(s?: {
  name: string;
  taxRegistrationNumber?: string | null;
  phone?: string | null;
  defaultPaymentTermsDays?: number | null;
  note?: string | null;
}): SupplierDraft {
  return {
    name: s?.name ?? "",
    taxRegistrationNumber: s?.taxRegistrationNumber ?? "",
    phone: s?.phone ?? "",
    defaultPaymentTermsDays:
      s?.defaultPaymentTermsDays === null || s?.defaultPaymentTermsDays === undefined
        ? ""
        : String(s.defaultPaymentTermsDays),
    note: s?.note ?? "",
  };
}

export function buildSupplier(draft: SupplierDraft): Built<SupplierFields, SupplierField> {
  const errors: Errors<SupplierField> = {};
  const name = draft.name.trim();
  if (!name) errors.name = "purchasing.errors.required";
  else if (name.length > 140) errors.name = "purchasing.errors.tooLong";
  const trn = normalizeDigits(draft.taxRegistrationNumber);
  if (trn && !TRN.test(trn)) errors.taxRegistrationNumber = "purchasing.errors.trn";
  const days = normalizeDigits(draft.defaultPaymentTermsDays);
  if (days && (!/^\d{1,3}$/.test(days) || Number(days) > 365)) {
    errors.defaultPaymentTermsDays = "purchasing.errors.terms";
  }
  if (draft.phone.trim().length > 32) errors.phone = "purchasing.errors.tooLong";
  if (draft.note.trim().length > 500) errors.note = "purchasing.errors.tooLong";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      name,
      taxRegistrationNumber: trn || null,
      phone: optional(draft.phone) ?? null,
      defaultPaymentTermsDays: days ? Number(days) : null,
      ...(optional(draft.note) ? { note: draft.note.trim() } : {}),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Goods lines (a receipt, or a direct invoice)

export interface GoodsLineDraft {
  key: string;
  productId: string;
  productName: string;
  quantity: string;
  unit: string;
  unitCost: string;
}

export interface LineErrors {
  quantity?: FieldError;
  unit?: FieldError;
  unitCost?: FieldError;
}

export const MAX_GOODS_LINES = 200;

function buildGoodsLines(lines: readonly GoodsLineDraft[]): {
  body: CreateGoodsLine[];
  errors: Record<string, LineErrors>;
} {
  const errors: Record<string, LineErrors> = {};
  const body = lines.map((line) => {
    const e: LineErrors = {};
    e.quantity = checkQuantity(line.quantity);
    if (!line.unit.trim()) e.unit = "purchasing.errors.required";
    else if (line.unit.trim().length > 32) e.unit = "purchasing.errors.tooLong";
    e.unitCost = checkAmount(line.unitCost, false);
    if (e.quantity || e.unit || e.unitCost) errors[line.key] = e;
    return {
      tenantProductRef: line.productId,
      quantity: normalizeDigits(line.quantity),
      stockingUnit: line.unit.trim(),
      unitCost: normalizeDigits(line.unitCost),
    };
  });
  return { body, errors };
}

export interface ReceiptDraft {
  supplierId: string;
  businessDate: string;
  supplierDeliveryNote: string;
  note: string;
  lines: readonly GoodsLineDraft[];
}

export type ReceiptField = "supplierId" | "businessDate" | "supplierDeliveryNote" | "lines";

export interface BuiltWithLines<T, K extends string> {
  ok: boolean;
  body?: T;
  errors: Errors<K>;
  lineErrors: Record<string, LineErrors>;
}

export function buildReceipt(
  draft: ReceiptDraft,
): BuiltWithLines<CreateGoodsReceiptRequest, ReceiptField> {
  const errors: Errors<ReceiptField> = {};
  if (!draft.supplierId) errors.supplierId = "purchasing.errors.required";
  const date = checkDate(draft.businessDate);
  if (date) errors.businessDate = date;
  if (draft.supplierDeliveryNote.trim().length > 140) {
    errors.supplierDeliveryNote = "purchasing.errors.tooLong";
  }
  if (draft.lines.length === 0) errors.lines = "purchasing.errors.noLines";
  const lines = buildGoodsLines(draft.lines);
  const ok = Object.keys(errors).length === 0 && Object.keys(lines.errors).length === 0;
  return {
    ok,
    errors,
    lineErrors: lines.errors,
    body: ok
      ? {
          supplierId: draft.supplierId,
          businessDate: draft.businessDate,
          ...(optional(draft.supplierDeliveryNote)
            ? { supplierDeliveryNote: draft.supplierDeliveryNote.trim() }
            : {}),
          ...(optional(draft.note) ? { note: draft.note.trim() } : {}),
          lines: lines.body,
        }
      : undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// Supplier invoices

export interface InvoiceDraft {
  basis: "receipts" | "direct";
  supplierId: string;
  supplierInvoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  supplierTotal: string;
  receiptIds: readonly string[];
  storeId: string;
  lines: readonly GoodsLineDraft[];
  note: string;
}

export type InvoiceField =
  | "supplierId"
  | "supplierInvoiceNumber"
  | "invoiceDate"
  | "dueDate"
  | "supplierTotal"
  | "receiptIds"
  | "storeId"
  | "lines";

function checkInvoiceHeader(draft: InvoiceDraft, errors: Errors<InvoiceField>): void {
  if (!draft.supplierId) errors.supplierId = "purchasing.errors.required";
  const number = draft.supplierInvoiceNumber.trim();
  if (!number) errors.supplierInvoiceNumber = "purchasing.errors.required";
  else if (number.length > 140) errors.supplierInvoiceNumber = "purchasing.errors.tooLong";
  const invoiceDate = checkDate(draft.invoiceDate);
  if (invoiceDate) errors.invoiceDate = invoiceDate;
  const dueDate = checkDate(draft.dueDate);
  if (dueDate) errors.dueDate = dueDate;
  else if (!invoiceDate && draft.dueDate < draft.invoiceDate) {
    errors.dueDate = "purchasing.errors.dueBeforeInvoice";
  }
  const total = checkAmount(draft.supplierTotal, false);
  if (total) errors.supplierTotal = total;
}

/** VAT is off in this version: no tenant is VAT-registered until RT-1694 serves the switch. */
export function buildInvoice(
  draft: InvoiceDraft,
): BuiltWithLines<CreateSupplierInvoiceRequest, InvoiceField> {
  const errors: Errors<InvoiceField> = {};
  checkInvoiceHeader(draft, errors);
  const number = draft.supplierInvoiceNumber.trim();
  let lineErrors: Record<string, LineErrors> = {};
  let goods: CreateGoodsLine[] = [];
  if (draft.basis === "receipts") {
    if (draft.receiptIds.length === 0) errors.receiptIds = "purchasing.errors.noReceipts";
    else if (draft.receiptIds.length > 50) errors.receiptIds = "purchasing.errors.tooMany";
  } else {
    if (!draft.storeId) errors.storeId = "purchasing.errors.required";
    if (draft.lines.length === 0) errors.lines = "purchasing.errors.noLines";
    const built = buildGoodsLines(draft.lines);
    lineErrors = built.errors;
    goods = built.body;
  }
  const ok = Object.keys(errors).length === 0 && Object.keys(lineErrors).length === 0;
  if (!ok) return { ok, errors, lineErrors };
  const common = {
    supplierId: draft.supplierId,
    supplierInvoiceNumber: number,
    invoiceDate: draft.invoiceDate,
    dueDate: draft.dueDate,
    vatApplies: false,
    supplierTotal: normalizeDigits(draft.supplierTotal),
    ...(optional(draft.note) ? { note: draft.note.trim() } : {}),
  };
  const body: CreateSupplierInvoiceRequest =
    draft.basis === "receipts"
      ? { basis: "receipts", ...common, receiptIds: [...draft.receiptIds] }
      : { basis: "direct", ...common, storeId: draft.storeId, lines: goods };
  return { ok, errors, lineErrors, body };
}

/** `invoiceDate` plus the supplier's default terms, as `YYYY-MM-DD` (UTC calendar arithmetic). */
export function defaultDueDate(invoiceDate: string, termsDays: number | null | undefined): string {
  if (!DATE.test(invoiceDate) || !termsDays) return invoiceDate;
  const d = new Date(`${invoiceDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + termsDays);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// Supplier payments

export interface PaymentDraft {
  supplierId: string;
  businessDate: string;
  method: PaymentMethod;
  storeId: string;
  reference: string;
  note: string;
  /** invoiceId → amount typed; an empty amount leaves the invoice out. */
  allocations: Readonly<Record<string, string>>;
}

export type PaymentField = "supplierId" | "businessDate" | "storeId" | "reference" | "allocations";

/** Exact decimal sum of `values` (fixed six fractional digits, BigInt; never a float). */
export function sumDecimals(values: readonly string[]): string {
  const SCALE = 6;
  let total = 0n;
  for (const raw of values) {
    const [int, frac = ""] = normalizeDigits(raw).split(".");
    total += BigInt(int || "0") * 10n ** BigInt(SCALE) + BigInt(`${frac}000000`.slice(0, SCALE));
  }
  const s = total.toString().padStart(SCALE + 1, "0");
  const int = s.slice(0, -SCALE);
  const frac = s.slice(-SCALE).replace(/0+$/, "").padEnd(2, "0");
  return `${int}.${frac}`;
}

const scaled = (raw: string, scale: number): bigint => {
  const [int, frac = ""] = normalizeDigits(raw).split(".");
  return (
    BigInt(int || "0") * 10n ** BigInt(scale) +
    BigInt(`${frac}${"0".repeat(scale)}`.slice(0, scale))
  );
};

/**
 * RT-1759 the document total the server will record for these lines: each line's quantity × unit
 * cost rounded half up to 2 decimals, then summed (Backend-Core purchasing.money lineCostOf), on
 * BigInts, never a float. Null while a line is not valid yet.
 */
export function expectedTotal(
  lines: readonly { quantity: string; unitCost: string }[],
): string | null {
  const DIVISOR = 10n ** 8n; // scale 10 (quantity 4 + cost 6) down to the currency's 2
  let total = 0n;
  for (const l of lines) {
    if (checkQuantity(l.quantity) || checkAmount(l.unitCost, false)) return null;
    total += (scaled(l.quantity, 4) * scaled(l.unitCost, 6) + DIVISOR / 2n) / DIVISOR;
  }
  const s = total.toString().padStart(3, "0");
  return `${s.slice(0, -2)}.${s.slice(-2)}`;
}

function checkAllocations(
  allocations: Readonly<Record<string, string>>,
  errors: Errors<PaymentField>,
  allocationErrors: Record<string, FieldError>,
): [string, string][] {
  const chosen = Object.entries(allocations).filter(([, amount]) => amount.trim() !== "");
  for (const [invoiceId, amount] of chosen) {
    const e = checkAmount(amount, true);
    if (e) allocationErrors[invoiceId] = e;
  }
  if (chosen.length === 0) errors.allocations = "purchasing.errors.noAllocations";
  else if (chosen.length > 50) errors.allocations = "purchasing.errors.tooMany";
  return chosen;
}

export function buildPayment(draft: PaymentDraft): {
  ok: boolean;
  body?: CreateSupplierPaymentRequest;
  errors: Errors<PaymentField>;
  allocationErrors: Record<string, FieldError>;
  amount: string;
} {
  const errors: Errors<PaymentField> = {};
  const allocationErrors: Record<string, FieldError> = {};
  if (!draft.supplierId) errors.supplierId = "purchasing.errors.required";
  const date = checkDate(draft.businessDate);
  if (date) errors.businessDate = date;
  if (draft.method === "cash" && !draft.storeId) errors.storeId = "purchasing.errors.required";
  if (draft.reference.trim().length > 140) errors.reference = "purchasing.errors.tooLong";
  const chosen = checkAllocations(draft.allocations, errors, allocationErrors);
  const amount = Object.keys(allocationErrors).length
    ? "0.00"
    : sumDecimals(chosen.map(([, a]) => a));
  const ok = Object.keys(errors).length === 0 && Object.keys(allocationErrors).length === 0;
  if (!ok) return { ok, errors, allocationErrors, amount };
  return {
    ok,
    errors,
    allocationErrors,
    amount,
    body: {
      supplierId: draft.supplierId,
      businessDate: draft.businessDate,
      method: draft.method,
      ...(draft.method === "cash" ? { storeId: draft.storeId } : {}),
      amount,
      ...(optional(draft.reference) ? { reference: draft.reference.trim() } : {}),
      ...(optional(draft.note) ? { note: draft.note.trim() } : {}),
      allocations: chosen.map(([invoiceId, a]) => ({ invoiceId, amount: normalizeDigits(a) })),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Returns to a supplier

export interface ReturnDraft {
  receiptId: string;
  businessDate: string;
  reason: ReturnReason | "";
  note: string;
  /** receiptLineRef → quantity typed; empty leaves the line out. */
  quantities: Readonly<Record<string, string>>;
}

export type ReturnField = "receiptId" | "businessDate" | "reason" | "lines";

export function buildReturn(draft: ReturnDraft): {
  ok: boolean;
  body?: CreateSupplierReturnRequest;
  errors: Errors<ReturnField>;
  lineErrors: Record<string, FieldError>;
} {
  const errors: Errors<ReturnField> = {};
  const lineErrors: Record<string, FieldError> = {};
  if (!draft.receiptId) errors.receiptId = "purchasing.errors.required";
  const date = checkDate(draft.businessDate);
  if (date) errors.businessDate = date;
  if (!draft.reason) errors.reason = "purchasing.errors.required";
  const chosen = Object.entries(draft.quantities).filter(([, q]) => q.trim() !== "");
  for (const [ref, q] of chosen) {
    const e = checkQuantity(q);
    if (e) lineErrors[ref] = e;
  }
  if (chosen.length === 0) errors.lines = "purchasing.errors.noLines";
  const ok = Object.keys(errors).length === 0 && Object.keys(lineErrors).length === 0;
  if (!ok || !draft.reason) return { ok: false, errors, lineErrors };
  return {
    ok,
    errors,
    lineErrors,
    body: {
      receiptId: draft.receiptId,
      businessDate: draft.businessDate,
      reason: draft.reason,
      ...(optional(draft.note) ? { note: draft.note.trim() } : {}),
      lines: chosen.map(([receiptLineRef, q]) => ({
        receiptLineRef,
        quantity: normalizeDigits(q),
      })),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Write outcomes: the status and the machine code pick the copy; the server's words never show.

export type WriteOutcome =
  | { kind: "ok" }
  | { kind: "retryable"; messageKey: MessageKey; requestId?: string }
  | { kind: "refused"; messageKey: MessageKey; requestId?: string };

const CODE_KEY: Record<string, MessageKey> = {
  supplier_name_taken: "purchasing.errors.supplier_name_taken",
  version_conflict: "purchasing.errors.version_conflict",
  duplicate_supplier_invoice: "purchasing.errors.duplicate_supplier_invoice",
  supplier_inactive: "purchasing.errors.supplier_inactive",
  item_not_mapped: "purchasing.errors.item_not_mapped",
  receipt_not_billable: "purchasing.errors.receipt_not_billable",
  invoice_not_payable: "purchasing.errors.invoice_not_payable",
  total_mismatch: "purchasing.errors.total_mismatch",
  vat_not_registered: "purchasing.errors.vat_not_registered",
  over_allocated: "purchasing.errors.over_allocated",
  receipt_not_posted: "purchasing.errors.receipt_not_posted",
  return_exceeds_received: "purchasing.errors.return_exceeds_received",
};

export function classifyWrite(
  status: number,
  code: string | undefined,
  requestId?: string,
): WriteOutcome {
  if (status >= 200 && status < 300) return { kind: "ok" };
  if (status === 401) return { kind: "refused", messageKey: "purchasing.errors.session" };
  if (status === 425 || status === 429 || status >= 500) {
    return { kind: "retryable", messageKey: "purchasing.errors.retry", requestId };
  }
  const known = code ? CODE_KEY[code] : undefined;
  if (known) return { kind: "refused", messageKey: known, requestId };
  if (status === 400)
    return { kind: "refused", messageKey: "purchasing.errors.invalid", requestId };
  if (status === 404)
    return { kind: "refused", messageKey: "purchasing.errors.notFound", requestId };
  if (status === 403) return { kind: "refused", messageKey: "purchasing.errors.origin", requestId };
  return { kind: "refused", messageKey: "purchasing.errors.generic", requestId };
}
