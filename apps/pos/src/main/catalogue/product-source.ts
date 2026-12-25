/**
 * RTV-20 — the catalogue a tenant's till holds: which tables have its products, and what they cost.
 *
 * Under the price list a product needs no catalogue price, so `products` and `products_unpriced` together
 * are the catalogue (migration 0081), and `price_minor` is not read from either: there it is only a
 * compatibility value.
 */
import type { LinePricing, PriceReading, Prices } from '../pricing/price-list.js';

const COLUMNS_OF_BOTH = `product_id, tenant_id, sku, sku_norm, name_ar, name_en, name_fold, alias_fold,
  0 AS price_minor, unit_pack_label, tax_category, active, controlled_substance, prescription_required,
  tracking_mode, expiry_required`;
const BOTH_TABLES = ['products', 'products_unpriced'].map(
  (table) => `(SELECT ${COLUMNS_OF_BOTH} FROM ${table})`,
);

export interface ProductSource {
  /** One entry for each table. A join must read them one by one: only so does it use an index. */
  readonly tables: readonly string[];
  /** All of them as one. */
  readonly products: string;
  /** The price now, null for a product without one. All calls answer for the same instant. */
  readonly priceOf: (productId: string, cataloguePrice: number) => ProductPrice;
}

interface ProductPrice {
  readonly price_minor: number | null;
  /** What a price from the price list came from; absent for a catalogue price. */
  readonly pricing?: LinePricing;
}

const CATALOGUE: ProductSource = {
  tables: ['products'],
  products: 'products',
  priceOf: (_productId, cataloguePrice) => ({ price_minor: cataloguePrice }),
};

/**
 * Without `prices` every price is the catalogue's. `reading` shares one look at the price list between
 * several calls; a look writes the clock's marks to disk, so none is taken before a price is asked for.
 */
export function productSource(
  tenantId: string,
  prices: Prices | undefined,
  reading?: PriceReading,
): ProductSource {
  if (prices?.authority(tenantId) !== 'pricing') return CATALOGUE;
  let look = reading;
  return {
    tables: BOTH_TABLES,
    products: `(${BOTH_TABLES.map((rows) => `SELECT * FROM ${rows}`).join(' UNION ALL ')})`,
    priceOf: (productId) => {
      look ??= prices.reading(tenantId);
      const price = look.priceOf(productId);
      return price === null
        ? { price_minor: null }
        : { price_minor: price.unitPriceMinor, pricing: price.pricing };
    },
  };
}
