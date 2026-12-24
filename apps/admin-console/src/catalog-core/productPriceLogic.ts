import { CURRENCY, type MessageKey, formatMoney } from "@/i18n";
import type { CatalogMoney, CatalogProductDetail } from "@/lib/catalog-queries";
import { normalizeLevel } from "@/lib/levelInput";
import {
  type ProductWriteFailure,
  type ProductWriteRender,
  canWriteCatalog,
  mapProductWriteError,
} from "./productFormLogic";

/**
 * RTV-124 pure rules of the default price form (`consoleSetProductDefaultPrice`), for an
 * organization still on the current pricing. No React, no fetch.
 *
 * A price is an exact decimal string: never parsed to a number, never rounded. Only what is certain
 * is checked here (a number, above zero, EGP piastres); the server judges the currency and the rest,
 * and its answer returns to the field.
 */

/**
 * Who is offered the write: an owner or tenant admin with access to every store, because the price
 * applies in all of them. Mirrors the API; not an authorization decision.
 */
export function canSetProductPrice(
  role: string | null | undefined,
  storeAccess: "all" | "specific" | undefined,
): boolean {
  return canWriteCatalog(role) && storeAccess === "all";
}

/** The product's own currency; a first price is in the console's currency (the server checks it). */
export function priceCurrencyOf(product: CatalogProductDetail): string {
  return product.summary.defaultPrice?.currencyCode ?? CURRENCY;
}

/** The contract's `DecimalAmount`. */
const AMOUNT = /^\d{1,15}(\.\d{1,4})?$/;

/** What was typed as a wire amount: ends trimmed, Arabic digits as 0-9, no leading zeros. */
export function priceAmountOf(typed: string): string {
  return normalizeLevel(typed).replace(/^0+(?=\d)/, "");
}

/** Why the typed price cannot be sent, or undefined. */
export function priceProblem(typed: string, currency: string): MessageKey | undefined {
  const amount = priceAmountOf(typed);
  if (amount === "") return "catalog.price.error.required";
  if (!AMOUNT.test(amount)) return "catalog.price.error.format";
  if (!/[1-9]/.test(amount)) return "catalog.price.error.positive";
  const fraction = amount.split(".")[1] ?? "";
  if (currency === CURRENCY && /[1-9]/.test(fraction.slice(2))) {
    return "catalog.price.error.precision";
  }
  return undefined;
}

/** The same exact price (`120.5` and `120.5000` are); compared as text, nothing is rounded. */
export function isSamePrice(a: CatalogMoney | null, b: CatalogMoney): boolean {
  return (
    a !== null && formatMoney(a.amount, a.currencyCode) === formatMoney(b.amount, b.currencyCode)
  );
}

export type PriceWriteRender =
  | Exclude<ProductWriteRender, { kind: "field" }>
  /** The price itself was refused: it returns to the field. */
  | { kind: "price"; messageKey: MessageKey }
  /** A server or gateway failure: the price may or may not have been written. */
  | { kind: "unsure"; requestId?: string };

/** The price write has codes of its own; every other failure reads as the product writes' do. */
export function mapPriceWriteError(failure: ProductWriteFailure): PriceWriteRender {
  const { status, code, requestId } = failure;
  const banner = (messageKey: MessageKey): PriceWriteRender => ({
    kind: "banner",
    variant: "danger",
    messageKey,
    requestId,
  });
  if (status >= 500) return { kind: "unsure", requestId };
  if (code === "price_not_allowed") {
    return { kind: "price", messageKey: "catalog.price.error.refused" };
  }
  // The amount was checked before it was sent, so a 400 is about the request, not the price.
  if (status === 400) return banner("catalog.price.error.rejected");
  if (code === "currency_not_allowed") return banner("catalog.price.error.currency");
  if (code === "pricing_authority_not_legacy") return banner("catalog.price.error.movedToPricing");
  const render = mapProductWriteError(failure);
  // A 422 this console does not know belongs to no field here.
  return render.kind === "field" ? banner("catalog.write.error.conflict") : render;
}
