/**
 * RTV-167 the download of «By product»: every row as the server gave it, with the context first and
 * the totals and payment types after. Same rules as `csvExport.ts` (formula-safe text, BOM, CRLF,
 * stable English column names; the prose is in the app language).
 */
import type { PaymentTotal, SalesByProduct } from "@/lib/sales-by-product-queries";
import { CSV_BOM, csvText } from "./csvExport";

const EOL = "\r\n";
const line = (cells: readonly string[]): string => cells.join(",");

export interface ProductsCsvText {
  /** The header lines: title, scope, range, rules, as-of. */
  readonly header: readonly string[];
  /** Shown for a row sold with no catalog product. */
  readonly notInCatalog: string;
  readonly method: (m: PaymentTotal["method"]) => string;
}

export function buildProductsCsv(report: SalesByProduct, text: ProductsCsvText): string {
  const rows = [
    ...text.header.map(csvText),
    "",
    "product,in_catalog,unit,currency,quantity_sold,quantity_returned,quantity_net,value_net",
    ...report.items.map((i) =>
      line([
        csvText(i.name),
        i.productRef ? "yes" : csvText(text.notInCatalog),
        csvText(i.unit),
        i.currencyCode,
        i.soldQuantity,
        i.returnedQuantity,
        i.netQuantity,
        i.netValue,
      ]),
    ),
    "",
    "currency,products_net_value,other_adjustments,legacy_refunds,net_sales",
    ...report.totals.map((t) =>
      line([t.currencyCode, t.productsNetValue, t.otherAdjustments, t.legacyRefunds, t.netSales]),
    ),
    "",
    "payment_type,currency,received,given_back,net",
    ...report.payments.map((p) =>
      line([csvText(text.method(p.method)), p.currencyCode, p.received, p.givenBack, p.net]),
    ),
  ];
  return `${CSV_BOM}${rows.join(EOL)}${EOL}`;
}

/** `sales-by-product_2026-10-16_2026-10-23.csv`: the range, never a store name. */
export function productsCsvFilename(from: string, to: string): string {
  return `sales-by-product_${from}_${to}.csv`;
}
