import { buildPickerQuery } from "@/catalog-core/productPickerLogic";
import {
  type CatalogProduct,
  consoleGetCatalogProduct,
  consoleListCatalogProducts,
} from "@/lib/catalog-queries";
import {
  type EInvoice,
  type InvoiceLine,
  amountsFrom,
  codesToFind,
  supplierByTaxNumber,
} from "@/lib/einvoiceLogic";
import type { Supplier } from "@/lib/purchasing-queries";
import { type GoodsLineDraft, MAX_GOODS_LINES } from "@/lib/purchasingLogic";
import type { ReceiptSheetDraft } from "./ReceiptSheet";

/**
 * RTV-115 what an e-invoice does to the "Receive goods" draft. A product is matched only by the
 * line's code, held by exactly one active product for every store; never by its name. What was
 * typed is never replaced, and every line that could not be placed stays listed.
 */

export type OpenReason = "notFound" | "unsure" | "already" | "unchecked";
type Found = CatalogProduct | Exclude<OpenReason, "already">;

/** What the draft keeps of the invoice, so it survives Back with the rest of the sheet. */
export interface ReceiptInvoice {
  about: Omit<EInvoice, "lines">;
  /** The supplier this invoice chose; "" when the person had chosen one, or none matched. */
  supplierFilled: string;
  noteKept: boolean;
  /** Invoice lines that are not on the receipt. */
  open: { line: InvoiceLine; why: OpenReason }[];
  /** Receipt line key to the invoice line it came from. */
  from: Record<string, InvoiceLine>;
}

/** Whether a product holds the code, and for every store rather than one. */
async function holds(p: CatalogProduct, code: string): Promise<"no" | "store" | "all"> {
  if (p.primaryBarcode === code || p.primarySku === code) return "all";
  const res = await consoleGetCatalogProduct(p.productId);
  if (res.status !== 200 || !res.data) throw new Error("product read failed");
  const same = (res.data.identifiers ?? []).filter(
    (i) => i.value === code && ["barcode", "sku", "plu"].includes(i.identifierType),
  );
  if (same.length === 0) return "no";
  return same.some((i) => i.storeId === null) ? "all" : "store";
}

async function findCode(code: string): Promise<CatalogProduct | "notFound" | "unsure"> {
  const res = await consoleListCatalogProducts(buildPickerQuery(code));
  if (res.status !== 200 || !res.data) throw new Error("product search failed");
  // The search also matches names, but it puts products that hold the exact code first.
  const [first, second] = res.data.items ?? [];
  const held = first ? await holds(first, code) : "no";
  if (!first || held === "no") return "notFound";
  if (held === "store") return "unsure";
  return second && (await holds(second, code)) !== "no" ? "unsure" : first;
}

async function findLine(line: InvoiceLine): Promise<Found> {
  for (const code of codesToFind(line)) {
    const found = await findCode(code);
    if (found !== "notFound") return found;
  }
  return "notFound";
}

const AT_ONCE = 4;

/** Every line's product. After one failed read the rest stay unchecked: no storm of requests. */
export async function findProducts(lines: readonly InvoiceLine[]): Promise<Map<number, Found>> {
  const found = new Map<number, Found>(lines.map((l) => [l.number, "unchecked"]));
  let failed = false;
  for (let i = 0; i < lines.length && !failed; i += AT_ONCE) {
    await Promise.all(
      lines.slice(i, i + AT_ONCE).map(async (line) => {
        try {
          found.set(line.number, await findLine(line));
        } catch {
          failed = true;
        }
      }),
    );
  }
  return found;
}

const lineFrom = (id: number, p: CatalogProduct, line: InvoiceLine): GoodsLineDraft => ({
  key: `line-${id}`,
  productId: p.productId,
  productName: p.name,
  unit: "",
  ...amountsFrom(line),
});

const leaveOpen = (
  v: ReceiptSheetDraft,
  held: ReceiptInvoice,
  line: InvoiceLine,
  why: OpenReason,
): ReceiptSheetDraft => ({
  ...v,
  invoice: { ...held, open: [...held.open, { line, why }] },
});

/** Put one invoice line on the receipt as this product, or say why it stays open. */
function place(v: ReceiptSheetDraft, line: InvoiceLine, found: Found): ReceiptSheetDraft {
  const held = v.invoice;
  if (!held) return v;
  if (typeof found === "string") return leaveOpen(v, held, line, found);
  if (v.lines.some((l) => l.productId === found.productId)) {
    return leaveOpen(v, held, line, "already");
  }
  const added = lineFrom(v.nextId, found, line);
  return {
    ...v,
    lines: [...v.lines, added],
    nextId: v.nextId + 1,
    invoice: { ...held, from: { ...held.from, [added.key]: line } },
  };
}

/** Whether every line of the invoice could still fit on the receipt. */
export const invoiceFits = (v: ReceiptSheetDraft, invoice: EInvoice): boolean =>
  v.lines.length + invoice.lines.length <= MAX_GOODS_LINES;

export function fillFromInvoice(
  v: ReceiptSheetDraft,
  invoice: EInvoice,
  found: ReadonlyMap<number, Found>,
  suppliers: readonly Supplier[],
): ReceiptSheetDraft {
  const { lines, ...about } = invoice;
  const typedNote = v.deliveryNote.trim();
  const supplierFilled = v.supplierId
    ? ""
    : (supplierByTaxNumber(suppliers, about.taxNumber)?.supplierId ?? "");
  const start: ReceiptSheetDraft = {
    ...v,
    supplierId: v.supplierId || supplierFilled,
    deliveryNote: typedNote ? v.deliveryNote : about.number,
    invoice: {
      about,
      supplierFilled,
      noteKept: typedNote !== "" && typedNote !== about.number,
      open: [],
      from: {},
    },
  };
  return lines.reduce((d, l) => place(d, l, found.get(l.number) ?? "unchecked"), start);
}

/** Take the invoice and what it filled in off the draft; what the person typed stays. */
export function removeInvoice(v: ReceiptSheetDraft): ReceiptSheetDraft {
  const { invoice, ...rest } = v;
  if (!invoice) return v;
  const { about, from, supplierFilled } = invoice;
  return {
    ...rest,
    supplierId: v.supplierId === supplierFilled ? "" : v.supplierId,
    deliveryNote: !invoice.noteKept && v.deliveryNote === about.number ? "" : v.deliveryNote,
    lines: v.lines.filter((l) => !from[l.key]),
  };
}

/** Take a line off the open list: left out, or about to be placed again. */
export function closeLine(v: ReceiptSheetDraft, number: number): ReceiptSheetDraft {
  if (!v.invoice) return v;
  const open = v.invoice.open.filter((o) => o.line.number !== number);
  return { ...v, invoice: { ...v.invoice, open } };
}

/** The person chose the product of an open line. */
export const placeOpen = (
  v: ReceiptSheetDraft,
  line: InvoiceLine,
  p: CatalogProduct,
): ReceiptSheetDraft => place(closeLine(v, line.number), line, p);

/** A second check of the lines that could not be checked. */
export function placeChecked(
  v: ReceiptSheetDraft,
  found: ReadonlyMap<number, Found>,
): ReceiptSheetDraft {
  const again = (v.invoice?.open ?? []).filter(
    (o) => o.why === "unchecked" && found.has(o.line.number),
  );
  return again.reduce(
    (d, { line }) => place(closeLine(d, line.number), line, found.get(line.number) ?? "unchecked"),
    v,
  );
}
