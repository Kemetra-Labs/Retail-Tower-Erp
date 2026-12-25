/**
 * Structural transport-boundary guard for one `SellableCatalogRow`, shared by
 * the snapshot page (010) and the delta `upsert` op (RT-1487). Per-row money and
 * shape mapping (`mapSellableRow`) still guards downstream in the writer.
 */

import type { SellableCatalogRow, UnpricedCatalogRow } from './map-sellable-row.js';

/** Narrow an unknown value to a `SellableCatalogRow` (structural; never throws). */
export function isSellableCatalogRow(value: unknown): value is SellableCatalogRow {
  if (!isUnpricedCatalogRow(value)) return false;
  const price = (value as unknown as Record<string, unknown>)['price'];
  if (typeof price !== 'object' || price === null) return false;
  const priceObj = price as Record<string, unknown>;
  return typeof priceObj['amount'] === 'string' && typeof priceObj['currency_code'] === 'string';
}

/** RTV-20: the same row without `price`. */
export function isUnpricedCatalogRow(value: unknown): value is UnpricedCatalogRow {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row['product_id'] === 'string' &&
    typeof row['sku'] === 'string' &&
    typeof row['name'] === 'string' &&
    typeof row['tax_category'] === 'string' &&
    typeof row['active'] === 'boolean' &&
    typeof row['row_cursor'] === 'string'
  );
}
