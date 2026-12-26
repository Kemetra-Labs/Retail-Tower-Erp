/**
 * RTV-167 — the pure assembly of the console sales by product
 * (`console-sales-by-product.openapi.yaml`). No DB, no clock. Money is exact: `numeric(19,4)` text,
 * added here as a BigInt of ten-thousandths, never a JS number and never across currencies.
 */
import { compareCodeUnits } from "../common/compare-code-units";
import type { ProductSalesMoneyRow, ProductSalesRow } from "../sales";
import { formatDecimal4, parseDecimal4 } from "./console-sales-summary.projections";

export const PAYMENT_METHODS = ["cash", "card_external", "voucher", "on_account", "unrecorded"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface ProductSales {
  /** The product the line was sold against; null when the line carried none. */
  readonly productRef: string | null;
  /** False: no such product in the catalog; `name` is the name it was sold under. */
  readonly inCatalog: boolean;
  readonly name: string;
  readonly unit: string;
  readonly currencyCode: string;
  readonly soldQuantity: string;
  readonly returnedQuantity: string;
  readonly netQuantity: string;
  readonly netValue: string;
}

export interface SalesByProductTotals {
  readonly currencyCode: string;
  /** The sum of `netValue` over every product row of the currency. */
  readonly productsNetValue: string;
  /**
   * What the sales totals and returns totals say beyond their lines: an offer's discount taken back
   * or given back on a return, or a sale whose lines do not add up to its total. Usually zero.
   */
  readonly otherAdjustments: string;
  /** Deprecated amount-only refunds: money given back with no product. */
  readonly legacyRefunds: string;
  /** `productsNetValue + otherAdjustments - legacyRefunds`. */
  readonly netSales: string;
}

export interface PaymentTotal {
  readonly currencyCode: string;
  readonly method: PaymentMethod;
  readonly received: string;
  readonly givenBack: string;
  readonly net: string;
}

type MoneyKind = ProductSalesMoneyRow["kind"];

/** `numeric(19,6)` line quantities and their sums keep at most six fractional digits. */
function trimmedQuantity(text: string): string {
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

export function productRow(row: ProductSalesRow, catalogNames: ReadonlyMap<string, string>): ProductSales {
  const catalogName = row.productRef === null ? undefined : catalogNames.get(row.productRef);
  return {
    productRef: row.productRef,
    inCatalog: catalogName !== undefined,
    name: catalogName ?? row.lineName,
    unit: row.unit,
    currencyCode: row.currencyCode,
    soldQuantity: trimmedQuantity(row.soldQuantity),
    returnedQuantity: trimmedQuantity(row.returnedQuantity),
    netQuantity: trimmedQuantity(row.netQuantity),
    netValue: formatDecimal4(parseDecimal4(row.netValue)),
  };
}

/** Totals and payments per currency, currencies in code order. */
export function moneyTotals(money: readonly ProductSalesMoneyRow[]): {
  totals: SalesByProductTotals[];
  payments: PaymentTotal[];
} {
  const sums = new Map<string, Map<string, bigint>>();
  for (const row of money) {
    const currency = sums.get(row.currencyCode) ?? new Map<string, bigint>();
    currency.set(keyOf(row.kind, row.method), parseDecimal4(row.amount));
    sums.set(row.currencyCode, currency);
  }
  const totals: SalesByProductTotals[] = [];
  const payments: PaymentTotal[] = [];
  for (const [currencyCode, m] of [...sums].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const at = (kind: MoneyKind, method: string | null = null): bigint => m.get(keyOf(kind, method)) ?? 0n;
    totals.push(totalsOf(currencyCode, at));
    payments.push(...paymentsOf(currencyCode, at));
  }
  return { totals, payments };
}

function keyOf(kind: MoneyKind, method: string | null): string {
  return method === null ? kind : `${kind}:${method}`;
}

type At = (kind: MoneyKind, method?: string | null) => bigint;

function totalsOf(currencyCode: string, at: At): SalesByProductTotals {
  const products = at("sold_lines") - at("returned_lines");
  const refunds = at("refunds");
  const net = at("sales") - at("returns") - refunds;
  return {
    currencyCode,
    productsNetValue: formatDecimal4(products),
    otherAdjustments: formatDecimal4(net + refunds - products),
    legacyRefunds: formatDecimal4(refunds),
    netSales: formatDecimal4(net),
  };
}

/**
 * Received: the counted sales' tenders and payer shares; what neither covers is `unrecorded` (a sale
 * with no payment record). Given back: the returns' payouts; what a return did not pay out came off
 * the customer's account. A method with nothing either way is left out.
 */
function paymentsOf(currencyCode: string, at: At): PaymentTotal[] {
  const tenders = ["cash", "card_external", "voucher"] as const;
  const received = new Map<PaymentMethod, bigint>(tenders.map((t) => [t, at("tender", t)]));
  received.set("on_account", at("on_account"));
  received.set("unrecorded", at("sales") - [...received.values()].reduce((a, b) => a + b, 0n));

  const given = new Map<PaymentMethod, bigint>(tenders.map((t) => [t, at("return_tender", t)]));
  given.set("on_account", at("returns") - [...given.values()].reduce((a, b) => a + b, 0n));

  return PAYMENT_METHODS.flatMap((method) => {
    const inAmount = received.get(method) ?? 0n;
    const outAmount = given.get(method) ?? 0n;
    if (inAmount === 0n && outAmount === 0n) return [];
    return [
      {
        currencyCode,
        method,
        received: formatDecimal4(inAmount),
        givenBack: formatDecimal4(outAmount),
        net: formatDecimal4(inAmount - outAmount),
      },
    ];
  });
}
