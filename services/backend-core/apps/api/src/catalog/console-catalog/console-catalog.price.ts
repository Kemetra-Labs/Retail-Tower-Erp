/**
 * RTV-124 — the interim default price write of the console catalog (`consoleSetProductDefaultPrice`), for a tenant
 * whose pricing authority is still `legacy`. Runs on the caller's client, inside its open transaction and under its
 * tenant context (RLS), with an explicit `tenant_id` predicate.
 *
 *   - The database is the authority check: the 0132 freeze trigger refuses a legacy price change during and after a
 *     cutover (or with no authority row) while it holds the authority row FOR SHARE, so a race with a cutover is
 *     refused too. Its SQLSTATE 55000 is `pricing_authority_not_legacy`.
 *   - The record is the `audit_events` row. No `price_history` row is written: the Pricing import refuses a tenant that
 *     has one (spec 044 §4.5).
 *   - A price never brings in a second currency: the import refuses a tenant with two, so the allowed currency is read
 *     from the rows the import reads (`legacyPriceCurrencies`).
 *   - Money stays a decimal string; an amount that is not exact is refused, never rounded.
 */
import type { PoolClient } from "pg";

import { insertAuditRowsInTransaction } from "../../audit";
import { minorUnitExponent } from "../../common/money/iso4217-minor-units";
import { legacyPriceCurrencies } from "../legacy-price-reads";
import { isRepresentable } from "../read-down/read-down.toBody";
import { type DomainContext, type LockedProduct, lockProductsIn, requireAdvance, requireExpected } from "./console-catalog.domain";
import { type Money, money } from "./console-catalog.projections";
import { CatalogWriteRefusedError } from "./console-catalog.refusal";

/** A default price to set. `price.amount` matches the contract's `DecimalAmount`; `expectedUpdatedAt` is epoch ms. */
export interface DefaultPriceChange {
  readonly productId: string;
  readonly expectedUpdatedAt: number;
  readonly price: Money;
}

interface PriceRow {
  readonly price: string | null;
  readonly currency: string | null;
}

/**
 * Whether the POS can hold `price` exactly: above zero, no more fraction digits than the currency's ISO 4217 minor unit
 * and the read-down allow, and a safe integer in minor units (the till's own limit).
 */
export function isSellablePrice(price: Money): boolean {
  const exponent = minorUnitExponent(price.currencyCode);
  if (exponent === null || !isRepresentable(price.amount, price.currencyCode)) return false;
  const [whole = "", fraction = ""] = price.amount.split(".");
  if (/[1-9]/.test(fraction.slice(exponent))) return false;
  // The read-down and the till count an unlisted currency in hundredths, so never scale by less.
  const digits = Math.max(exponent, 2);
  const minor = BigInt(whole + fraction.slice(0, digits).padEnd(digits, "0"));
  return minor > 0n && minor <= BigInt(Number.MAX_SAFE_INTEGER);
}

/** The product's own currency, else the one currency of the tenant's live prices; null when there is none, or two. */
async function allowedCurrency(client: PoolClient, tenantId: string, current: PriceRow): Promise<string | null> {
  if (current.currency !== null) return current.currency;
  const currencies = await legacyPriceCurrencies(client, tenantId);
  return currencies.length === 1 ? (currencies[0] as string) : null;
}

/** The freeze trigger's refusal (0132): the tenant is not on `legacy` pricing. */
function isAuthorityRefusal(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const { code, message } = err as { code?: unknown; message?: unknown };
  return code === "55000" && typeof message === "string" && message.startsWith("pricing_authority_");
}

/** Writes the price; the statement returns it as stored. */
async function updatePrice(client: PoolClient, ctx: DomainContext, change: DefaultPriceChange): Promise<PriceRow> {
  try {
    const r = await client.query<PriceRow>(
      `UPDATE tenant_products
          SET default_price = $3::numeric, default_currency_code = $4, updated_by = $5::uuid, correlation_id = $6::uuid
        WHERE tenant_id = $1::uuid AND id = $2::uuid
        RETURNING default_price::text AS price, default_currency_code AS currency`,
      [ctx.tenantId, change.productId, change.price.amount, change.price.currencyCode, ctx.actorUserId, ctx.requestId],
    );
    return r.rows[0] as PriceRow;
  } catch (err) {
    if (isAuthorityRefusal(err)) throw new CatalogWriteRefusedError("pricing_authority_not_legacy");
    throw err;
  }
}

/** Sets one product's default price, audited `catalog.product.price.set`; the price it already has writes nothing. */
export async function setDefaultPriceIn(client: PoolClient, ctx: DomainContext, change: DefaultPriceChange): Promise<void> {
  const { productId, price } = change;
  const product = (await lockProductsIn(client, ctx.tenantId, [productId])).get(productId) as LockedProduct;
  if (product.retired) throw new CatalogWriteRefusedError("product_retired");
  requireExpected(product, change);

  const read = await client.query<PriceRow & { same: boolean }>(
    `SELECT default_price::text AS price, default_currency_code AS currency,
            (default_price = $3::numeric AND default_currency_code = $4) IS TRUE AS same
       FROM tenant_products WHERE tenant_id = $1::uuid AND id = $2::uuid`,
    [ctx.tenantId, productId, price.amount, price.currencyCode],
  );
  const current = read.rows[0] as PriceRow & { same: boolean };
  if ((await allowedCurrency(client, ctx.tenantId, current)) !== price.currencyCode) {
    throw new CatalogWriteRefusedError("currency_not_allowed");
  }
  if (!isSellablePrice(price)) throw new CatalogWriteRefusedError("price_not_allowed");
  if (current.same) return;

  requireAdvance(product);
  const written = await updatePrice(client, ctx, change);
  await insertAuditRowsInTransaction(client, [
    {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      requestId: ctx.requestId,
      action: "catalog.product.price.set",
      targetType: "tenant_product",
      targetId: productId,
      storeId: null,
      metadata: {
        product_id: productId,
        old: { defaultPrice: money(current.price, current.currency) },
        new: { defaultPrice: money(written.price, written.currency) },
      },
    },
  ]);
}
