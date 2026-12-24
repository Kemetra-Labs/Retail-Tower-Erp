import type { Supplier } from "@/lib/purchasing-queries";
import { checkAmount, checkQuantity } from "@/lib/purchasingLogic";

/**
 * RTV-115 the Egyptian Tax Authority's electronic invoice (JSON, format 1.0), read for a goods
 * receipt. Pure: text in, facts or a reason out; nothing here is sent, stored or logged.
 * https://sdk.invoicing.eta.gov.eg/documents/invoice-v1-0/
 */

export type InvoiceRefusal = "notInvoice" | "several" | "note" | "status" | "currency" | "tooMany";

export interface InvoiceLine {
  /** Its place in the invoice, from 1. */
  number: number;
  description: string;
  code: string;
  codeType: "GS1" | "EGS" | "";
  /** The tax authority's unit code, for example `EA` or `CT`. */
  unit: string;
  /** Billed quantity in `unit`, or "" when the file has none usable. */
  quantity: string;
  /** Cost of one `unit` after the line's discount and before VAT, or "". */
  cost: string;
}

export interface EInvoice {
  number: string;
  issuerName: string;
  /** The issuer's tax number, or "" when it is not a business's 9 digits. */
  taxNumber: string;
  /** `YYYY-MM-DD`, or "". */
  date: string;
  lines: InvoiceLine[];
  extraDiscount: boolean;
  itemsDiscount: boolean;
  otherTax: boolean;
}

export type ReadInvoice = { ok: true; invoice: EInvoice } | { ok: false; why: InvoiceRefusal };

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 200): string =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

/** The format's amounts have up to 5 decimals: held as whole hundred-thousandths, never a float. */
const SCALE = 5;
function amount(v: unknown): bigint | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v >= 1e13) return null;
  return BigInt(v.toFixed(SCALE).replace(".", ""));
}
const positive = (v: unknown): boolean => (amount(v) ?? 0n) > 0n;

function decimal(units: bigint, scale: number): string {
  const s = units.toString().padStart(scale + 1, "0");
  return `${s.slice(0, -scale)}.${s.slice(-scale)}`.replace(/\.?0+$/, "");
}

/** The line's net total over its quantity, to the receipt's 6 decimals, half up. */
function costOf(net: bigint | null, quantity: bigint): string {
  if (net === null || quantity === 0n) return "";
  const cost = decimal((net * 2_000_000n + quantity) / (quantity * 2n), 6);
  return checkAmount(cost, false) ? "" : cost;
}

const taxesOf = (line: Json): Json[] =>
  Array.isArray(line.taxableItems) ? line.taxableItems.filter(isObject) : [];
/** VAT is recovered and withholding tax is not a cost; every other tax or fee is pointed out. */
const NOT_A_COST = new Set(["T1", "T4"]);
const hasOtherTax = (line: Json): boolean =>
  taxesOf(line).some((x) => !NOT_A_COST.has(text(x.taxType).toUpperCase()) && positive(x.amount));

function lineOf(line: Json, index: number): InvoiceLine {
  const quantity = amount(line.quantity) ?? 0n;
  const type = text(line.itemType).toUpperCase();
  return {
    number: index + 1,
    description: text(line.description),
    code: text(line.itemCode, 100),
    codeType: type === "GS1" || type === "EGS" ? type : "",
    unit: text(line.unitType, 20).toUpperCase(),
    quantity: quantity === 0n ? "" : decimal(quantity, SCALE),
    cost: costOf(amount(line.netTotal), quantity),
  };
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
}

/** The document itself: as it is, in the "get document" wrapper, or alone in a submission. */
function unwrap(file: unknown): { doc: Json; status: string } | InvoiceRefusal {
  if (!isObject(file)) return "notInvoice";
  if (Array.isArray(file.documents)) {
    return file.documents.length > 1 ? "several" : unwrap(file.documents[0]);
  }
  if (file.document === undefined) return { doc: file, status: text(file.status) };
  const doc = typeof file.document === "string" ? parse(file.document) : file.document;
  return isObject(doc) ? { doc, status: text(file.status) } : "notInvoice";
}

const DEAD = new Set(["invalid", "rejected", "cancelled"]);

function refusalOf(doc: Json, status: string, lines: readonly Json[]): InvoiceRefusal | undefined {
  const type = text(doc.documentType).toLowerCase();
  if (type === "c" || type === "d") return "note";
  if (type !== "i" || !isObject(doc.issuer) || lines.length === 0) return "notInvoice";
  if (DEAD.has(status.toLowerCase())) return "status";
  const egp = lines.every((l) => isObject(l.unitValue) && l.unitValue.currencySold === "EGP");
  return egp ? undefined : "currency";
}

export function readInvoice(raw: string): ReadInvoice {
  const found = unwrap(parse(raw));
  if (typeof found === "string") return { ok: false, why: found };
  const { doc, status } = found;
  const all: unknown[] = Array.isArray(doc.invoiceLines) ? doc.invoiceLines : [];
  const lines = all.filter(isObject);
  // A line that is not a line means the file is damaged: never fill in only the rest of it.
  const why = lines.length === all.length ? refusalOf(doc, status, lines) : "notInvoice";
  if (why) return { ok: false, why };
  const issuer = doc.issuer as Json;
  const taxNumber = text(issuer.id).replace(/\D/g, "");
  return {
    ok: true,
    invoice: {
      number: text(doc.internalID ?? doc.internalId, 140),
      issuerName: text(issuer.name),
      taxNumber: /^\d{9}$/.test(taxNumber) ? taxNumber : "",
      date: /^\d{4}-\d{2}-\d{2}/.exec(text(doc.dateTimeIssued))?.[0] ?? "",
      lines: lines.map(lineOf),
      extraDiscount: positive(doc.extraDiscountAmount),
      itemsDiscount: lines.some((l) => positive(l.itemsDiscount)),
      otherTax: lines.some(hasOtherTax),
    },
  };
}

/**
 * The codes to look for, best first. A GS1 code is a GTIN, which the same item may carry with or
 * without its leading zero (14, 13 or 12 digits); a carton's own GTIN never starts with one.
 */
export function codesToFind(line: Pick<InvoiceLine, "code" | "codeType">): string[] {
  const { code, codeType } = line;
  if (codeType === "EGS") return code ? [code] : [];
  if (codeType !== "GS1" || !/^\d{8,14}$/.test(code)) return [];
  if (code.length === 14 && code.startsWith("0")) return [code, code.slice(1)];
  if (code.length === 13 && code.startsWith("0")) return [code, code.slice(1)];
  return code.length === 12 ? [code, `0${code}`] : [code];
}

/** What a receipt line can take from the invoice: only pieces are certain to be the shop's unit. */
export function amountsFrom(line: InvoiceLine): { quantity: string; unitCost: string } {
  if (line.unit !== "EA" || checkQuantity(line.quantity)) return { quantity: "", unitCost: "" };
  return { quantity: line.quantity, unitCost: line.cost };
}

/** The one active supplier with this tax number, if exactly one has it. */
export function supplierByTaxNumber(
  suppliers: readonly Supplier[],
  taxNumber: string,
): Supplier | undefined {
  const same = suppliers.filter(
    (s) => s.active && taxNumber !== "" && s.taxRegistrationNumber === taxNumber,
  );
  return same.length === 1 ? same[0] : undefined;
}
