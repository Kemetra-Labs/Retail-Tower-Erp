/**
 * 009-product-search-and-barcode-lookup T024/T027 — `product-repo`.
 *
 * Read-only SQL access to the `products` / `product_barcodes` read model
 * (data-model.md §"Entity: Product" / §"Entity: ProductBarcode"). 009 NEVER
 * writes these tables (AD-2) — there is no insert/update/delete here.
 *
 * Surface (exact lookup only — folded search is S3, the 005 seam is S4):
 *   • lookupByBarcode(tenant, rawBarcode) — exact barcode match (FR-4)
 *   • lookupBySku(tenant, rawSku)         — exact SKU match (FR-9)
 *
 * Both fold the raw query with the SAME `normalize()` the sourcing feature used
 * for `barcode_norm` / `sku_norm`, so matching is normalization-insensitive on
 * both sides (FR-12b). Every query is tenant-scoped IN SQL (`WHERE tenant_id = ?`,
 * P17) — a cross-tenant row never leaves the query — and restricted to active
 * products (`active = 1`, FR-18); inactive products are not-found-for-selling.
 *
 * Result discrimination (the spine of S2):
 *   • catalogue empty / missing / unreadable → `unavailable` (FR-24; the bridge
 *     maps this to `catalogue_unavailable`, DISTINCT from `not_found`).
 *   • zero active matches against a populated, readable catalogue → `not_found`.
 *   • exactly one DISTINCT active product → `one`.
 *   • > 1 DISTINCT active product for the key → `ambiguous` (FR-7; never picks one).
 *
 * Mirrors the DI'd `DatabaseHandle` repo discipline of `sales.repository.ts`:
 * the handle is injected so tests run on sql.js without the native binding.
 */

import type { DatabaseHandle } from '../db/client.js';
import type { ProductSnapshotDisplay } from '../../shared/catalogue/product-snapshot.js';
import type { LinePricing, PriceReading, Prices } from '../pricing/price-list.js';
import { normalize } from './normalize.js';
import { productSource, type ProductSource } from './product-source.js';
import { isTrackingMode, type TrackingMode } from './read-down/map-sellable-row.js';
import { buildSearchParams, buildSearchSql, SEARCH_CAP } from './search.js';

// ── Narrow better-sqlite3 statement surfaces (no native binding at test time) ──

interface PrepareGet<Row> {
  get(...params: unknown[]): Row | undefined;
}
interface PrepareAll<Row> {
  all(...params: unknown[]): Row[];
}

/** The product columns the display snapshot + the (S4) seam are built from. */
interface ProductRow {
  product_id: string;
  sku: string;
  name_ar: string;
  name_en: string | null;
  price_minor: number;
  unit_pack_label: string | null;
  // NOT NULL in the schema (D3) — always a string at runtime.
  tax_category: string;
  active: number;
  controlled_substance: number;
  prescription_required: number;
}

/** The discriminated read result. `unavailable` is the repo's infra signal. */
export type ProductLookupResult =
  | { kind: 'one'; product: ProductSnapshotDisplay }
  | { kind: 'not_found' }
  | { kind: 'ambiguous' }
  | { kind: 'unavailable' };

/** The search result. `truncated` is true when matches exceeded the cap (FR-17). */
export type ProductSearchResult =
  | { kind: 'results'; items: readonly ProductSnapshotDisplay[]; truncated: boolean }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

/**
 * The minimal seam-relevant slice of a product row, as seen by the S4 resolver.
 * Unlike the lookup/search reads this is NOT active-filtered: the resolver needs
 * the raw `active` flag to distinguish `disabled` (exists-but-inactive, FR-18)
 * from `unknown_item` (no such product). `price_minor` is carried raw — the
 * `Number.isSafeInteger` money guard lives on the resolve path (FR-19), not here.
 */
export interface SeamProductRow {
  readonly name_ar: string;
  /** Null: the price list has no price in effect for it. */
  readonly price_minor: number | null;
  /** What a price from the price list came from; absent for a catalogue price. */
  readonly pricing?: LinePricing;
  readonly active: boolean;
}

/** RT-1178 — a product's cashier-awareness flags (display only, I-17). */
export interface ProductAwarenessFlags {
  readonly controlled_substance: boolean;
  readonly prescription_required: boolean;
}

/**
 * RT-454 S1 — a product's Tracking Profile as the catalogue read-down stored it
 * (`SellableCatalogRow.tracking`; absent = `none`).
 */
interface ProductTrackingProfile {
  readonly mode: TrackingMode;
  readonly expiry_required: boolean;
}

/** The resolve read result. `unavailable` is the repo's infra signal (FR-24). */
export type ProductResolveResult =
  | { kind: 'found'; product: SeamProductRow }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

export interface ProductRepo {
  /** Exact barcode lookup (FR-4). `rawBarcode` is folded via `normalize()`. */
  lookupByBarcode(tenantId: string, rawBarcode: string): ProductLookupResult;
  /** Exact SKU lookup (FR-9). `rawSku` is folded via `normalize()`. */
  lookupBySku(tenantId: string, rawSku: string): ProductLookupResult;
  /**
   * Folded substring name/alias search (FR-11/12/14/17). `rawQuery` is folded
   * via `normalize()`; ranked (prefix > mid-string), capped at 20 with a
   * `truncated` flag. The caller (handler) enforces the min-length guard
   * (FR-16) before calling this.
   */
  search(tenantId: string, rawQuery: string): ProductSearchResult;
  /**
   * Read the seam-relevant slice of a product by its `product_id`, WITHOUT the
   * active filter (S4 / R7). Tenant-scoped in SQL (P17). The resolver
   * (`resolve-item-ref.ts`) branches the `active` flag into `ok` / `disabled`.
   * `not_found` = no such product in a populated catalogue; `unavailable` =
   * empty / missing / unreadable read model.
   * `reading`: price it from this look at the price list, not from a new one.
   */
  resolveForSeam(tenantId: string, productId: string, reading?: PriceReading): ProductResolveResult;
  /**
   * RT-1178 — the awareness flags of a product by its `product_id`, WITHOUT the
   * active filter (owner decision: a line already in the cart keeps its flags
   * when its product is deactivated). Tenant-scoped in SQL (P17). `null` when
   * there is no such product or the read model is missing / unreadable.
   */
  awarenessFlags(tenantId: string, productId: string): ProductAwarenessFlags | null;
  /**
   * RT-454 S1 — the Tracking Profile of a product by its `product_id`, WITHOUT the
   * active filter. Tenant-scoped in SQL (P17). `null` when there is no such product
   * or the read model is missing / unreadable; a caller that must not sell a tracked
   * product blindly treats `null` as unknown, never as `none`.
   */
  trackingProfile(tenantId: string, productId: string): ProductTrackingProfile | null;
  /**
   * 010 — tenant-scoped live product count (P17), for the freshness surface's
   * `is_empty` discriminator (FR-16b / SC-10). Returns 0 on a missing/unreadable
   * read model (never throws across the boundary, mirroring the lookup discipline).
   */
  countByTenant(tenantId: string): number;
  /**
   * 010 diagnostics — tenant-scoped product_barcodes (alias) count (P17). Same
   * degrade-to-0 discipline as `countByTenant`; never throws across the boundary.
   */
  countBarcodesByTenant(tenantId: string): number;
}

// Qualified with the `p.` alias: in the barcode JOIN, `products` and
// `product_barcodes` share column names (product_id, tenant_id, created_at), so
// an unqualified list raises "ambiguous column name". The SKU query aliases its
// table `p` too, so the same list serves both.
const PRODUCT_COLUMNS = `
  p.product_id, p.sku, p.name_ar, p.name_en, p.price_minor, p.unit_pack_label,
  p.tax_category, p.active, p.controlled_substance, p.prescription_required`;

/**
 * Is the read model present and non-empty? This is the discriminator between
 * `unavailable` (empty/missing) and `not_found` (populated, no match). Any
 * throw (missing table / unreadable handle) is itself an unavailable signal,
 * surfaced by the caller's try/catch.
 */
function catalogueHasRows(db: DatabaseHandle, products: string): boolean {
  const stmt = db.prepare(`SELECT 1 FROM ${products} LIMIT 1`) as PrepareGet<{ 1: number }>;
  return stmt.get() !== undefined;
}

/**
 * `prices` decides, per tenant, between the catalogue price and the price list. Leave it out only where no
 * price is read or shown: without it every price is the catalogue's.
 */
export function createProductRepo(db: DatabaseHandle, prices?: Prices): ProductRepo {
  const sourceOf = (tenantId: string, reading?: PriceReading): ProductSource =>
    productSource(tenantId, prices, reading);

  function lookupByBarcode(tenantId: string, rawBarcode: string): ProductLookupResult {
    const barcodeNorm = normalize(rawBarcode);
    try {
      const source = sourceOf(tenantId);
      if (!catalogueHasRows(db, source.products)) return { kind: 'unavailable' };

      // Join active products to the barcode mapping within tenant. Multiple rows
      // for ONE product (pack + unit) collapse via DISTINCT product_id; ≥ 2
      // distinct active products is the ambiguity block (FR-7).
      const perTable = source.tables.map(
        (table) => `
        SELECT DISTINCT ${PRODUCT_COLUMNS}, pb.barcode AS selling_barcode
        FROM product_barcodes pb
        JOIN ${table} p ON p.product_id = pb.product_id AND p.tenant_id = pb.tenant_id
        WHERE pb.tenant_id = ? AND pb.barcode_norm = ? AND p.active = 1
      `,
      );
      const stmt = db.prepare(perTable.join(' UNION ALL ')) as PrepareAll<
        ProductRow & { selling_barcode: string }
      >;
      const rows = stmt.all(...source.tables.flatMap(() => [tenantId, barcodeNorm]));

      return discriminate(rows, (r) => toSnapshot(r, priceIn(source, r), r.selling_barcode));
    } catch {
      // Missing table / unreadable handle → the catalogue is unavailable, not
      // an error echoed across the bridge (FR-24; never throws across IPC).
      return { kind: 'unavailable' };
    }
  }

  function lookupBySku(tenantId: string, rawSku: string): ProductLookupResult {
    const skuNorm = normalize(rawSku);
    try {
      const source = sourceOf(tenantId);
      if (!catalogueHasRows(db, source.products)) return { kind: 'unavailable' };

      const stmt = db.prepare(`
        SELECT ${PRODUCT_COLUMNS}
        FROM ${source.products} p
        WHERE p.tenant_id = ? AND p.sku_norm = ? AND p.active = 1
      `) as PrepareAll<ProductRow>;
      const rows = stmt.all(tenantId, skuNorm);

      return discriminate(rows, (r) => toSnapshot(r, priceIn(source, r)));
    } catch {
      return { kind: 'unavailable' };
    }
  }

  function search(tenantId: string, rawQuery: string): ProductSearchResult {
    const folded = normalize(rawQuery);
    try {
      const source = sourceOf(tenantId);
      if (!catalogueHasRows(db, source.products)) return { kind: 'unavailable' };

      const stmt = db.prepare(
        buildSearchSql(PRODUCT_COLUMNS, source.products),
      ) as PrepareAll<ProductRow>;
      const rows = stmt.all(...buildSearchParams(tenantId, folded));

      if (rows.length === 0) return { kind: 'not_found' };
      // We fetched CAP + 1: more than CAP rows means matches were truncated.
      const truncated = rows.length > SEARCH_CAP;
      const items = rows.slice(0, SEARCH_CAP).map((r) => toSnapshot(r, priceIn(source, r)));
      return { kind: 'results', items, truncated };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  function resolveForSeam(
    tenantId: string,
    productId: string,
    reading?: PriceReading,
  ): ProductResolveResult {
    try {
      const { products, priceOf } = sourceOf(tenantId, reading);
      if (!catalogueHasRows(db, products)) return { kind: 'unavailable' };

      // NOT active-filtered — the resolver needs the raw `active` flag to tell
      // `disabled` (exists, inactive) from `unknown_item` (no such product).
      const stmt = db.prepare(`
        SELECT p.name_ar, p.price_minor, p.active
        FROM ${products} p
        WHERE p.tenant_id = ? AND p.product_id = ?
      `) as PrepareGet<{ name_ar: string; price_minor: number; active: number }>;
      const row = stmt.get(tenantId, productId);
      if (row === undefined) return { kind: 'not_found' };

      return {
        kind: 'found',
        product: {
          name_ar: row.name_ar,
          active: row.active === 1,
          ...priceOf(productId, row.price_minor),
        },
      };
    } catch {
      return { kind: 'unavailable' };
    }
  }

  function awarenessFlags(tenantId: string, productId: string): ProductAwarenessFlags | null {
    try {
      const stmt = db.prepare(`
        SELECT p.controlled_substance, p.prescription_required
        FROM ${sourceOf(tenantId).products} p
        WHERE p.tenant_id = ? AND p.product_id = ?
      `) as PrepareGet<{ controlled_substance: number; prescription_required: number }>;
      const row = stmt.get(tenantId, productId);
      if (row === undefined) return null;
      return {
        controlled_substance: row.controlled_substance === 1,
        prescription_required: row.prescription_required === 1,
      };
    } catch {
      // Missing table / unreadable handle → unknown, never throw across the boundary.
      return null;
    }
  }

  function trackingProfile(tenantId: string, productId: string): ProductTrackingProfile | null {
    try {
      const stmt = db.prepare(`
        SELECT p.tracking_mode, p.expiry_required
        FROM ${sourceOf(tenantId).products} p
        WHERE p.tenant_id = ? AND p.product_id = ?
      `) as PrepareGet<{ tracking_mode: string; expiry_required: number }>;
      const row = stmt.get(tenantId, productId);
      if (row === undefined) return null;
      const mode = row.tracking_mode;
      if (!isTrackingMode(mode)) return null;
      return { mode, expiry_required: row.expiry_required === 1 };
    } catch {
      // Missing table / unreadable handle → unknown, never throw across the boundary.
      return null;
    }
  }

  function countByTenant(tenantId: string): number {
    try {
      const stmt = db.prepare(
        `SELECT COUNT(*) AS n FROM ${sourceOf(tenantId).products} WHERE tenant_id = ?`,
      ) as PrepareGet<{ n: number }>;
      return stmt.get(tenantId)?.n ?? 0;
    } catch {
      // Missing table / unreadable handle → treat as empty (is_empty=true), never
      // throw across the freshness read (FR-24 discipline).
      return 0;
    }
  }

  function countBarcodesByTenant(tenantId: string): number {
    try {
      const stmt = db.prepare(
        'SELECT COUNT(*) AS n FROM product_barcodes WHERE tenant_id = ?',
      ) as PrepareGet<{ n: number }>;
      return stmt.get(tenantId)?.n ?? 0;
    } catch {
      // Missing table / unreadable handle → 0, never throw across the boundary.
      return 0;
    }
  }

  return {
    lookupByBarcode,
    lookupBySku,
    search,
    resolveForSeam,
    awarenessFlags,
    trackingProfile,
    countByTenant,
    countBarcodesByTenant,
  };
}

/**
 * Map matched product rows to a lookup result by DISTINCT product_id count.
 * Zero → not_found; one distinct product → one; more → ambiguous (never picks).
 */
function discriminate<R extends { product_id: string }>(
  rows: R[],
  toProduct: (row: R) => ProductSnapshotDisplay,
): ProductLookupResult {
  const [first] = rows;
  if (first === undefined) return { kind: 'not_found' };
  const distinctIds = new Set(rows.map((r) => r.product_id));
  if (distinctIds.size > 1) return { kind: 'ambiguous' };
  return { kind: 'one', product: toProduct(first) };
}

function priceIn(source: ProductSource, row: ProductRow): number | null {
  return source.priceOf(row.product_id, row.price_minor).price_minor;
}

function toSnapshot(
  row: ProductRow,
  priceMinor: number | null,
  sellingBarcode?: string,
): ProductSnapshotDisplay {
  return {
    product_id: row.product_id,
    display_name_ar: row.name_ar,
    ...(row.name_en !== null ? { display_name_en: row.name_en } : {}),
    // `price_minor` is carried verbatim (AD-5). The migration's NOT NULL
    // CHECK(>= 0) guarantees a non-negative integer; the `Number.isSafeInteger`
    // refusal for a corrupt row lives on the resolve path (S4 / FR-19), not on
    // the read — surfacing a display snapshot does not commit money.
    price_minor: priceMinor,
    ...(row.unit_pack_label !== null ? { unit_pack_label: row.unit_pack_label } : {}),
    // `tax_category` is NOT NULL in the schema (D3), so it is always present.
    tax_category: row.tax_category,
    ...(sellingBarcode !== undefined ? { selling_barcode: sellingBarcode } : {}),
    sku: row.sku,
    active: row.active === 1,
    controlled_substance: row.controlled_substance === 1,
    prescription_required: row.prescription_required === 1,
  };
}
