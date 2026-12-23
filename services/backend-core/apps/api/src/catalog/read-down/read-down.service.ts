/**
 * ReadDownService — 010 US1-SNAPSHOT (T035).
 *
 * Implements `posGetCatalogSnapshot` from
 * `packages/contracts/openapi/catalog/read-down.yaml`:
 *   GET /api/pos/v1/catalog/snapshot → the Resolved Sellable Store Catalogue
 *   (Tenant Catalog ⊕ Store Override, 003 §6.4) for the device principal's
 *   (tenant_id, store_id), at a server-issued opaque cursor, cursor-paginated.
 *
 * READ-ONLY. The platform stays the catalogue authority (§IX); there is no
 * write surface. The advisory-op DELTA derivation is US2's job — NOT here.
 *
 * Resolver (`store-resolution/store-product-resolution.ts`, shared with the
 * console catalog `storeView`, RT-730): LEFT JOIN store_product_overrides on
 * (tenant_id, store_id, product_id) and COALESCE each overrideable field
 * (price, currency, is_active, tax_category) over the tenant base. Sellable filter (R5): resolved active AND not retired
 * AND price present AND currency present AND representable in the currency's
 * minor unit. Excluded rows emit the unpriced-issue signal + are absent from
 * the page.
 *
 * Cursor (FR-011, RT-1625): the opaque snapshot cursor is the change-log
 * POSITION `(pg_snapshot_xmin(pg_current_snapshot()), 0)` read before the
 * catalogue: every change written by a transaction that finished before that
 * horizon is reflected in the snapshot, and the delta read serves everything
 * after it. (Before RT-1625 it was `max(sequence)`, which could sit past a lower
 * sequence that had not committed yet.) Encoded opaque (base64) so the mechanism
 * stays invisible. All pages of one snapshot reflect the SAME cursor point
 * (FR-012).
 *
 * Pricing bundle B (spec 044 §6.1): the tenant's pricing authority decides
 * what the rows price from. `legacy` / `cutover_in_progress` serve the
 * COALESCE above unchanged; `pricing` overlays the Pricing resolver's price
 * (sell unit `each`, head revision, now) over each resolved row before
 * classification — unpriced/error becomes a null price, with NO legacy
 * fallback — while the override still governs `is_active` / `tax_category`. A missing authority row fails the read closed
 * (500), never legacy. The cursor carries the served pricing state, so a
 * flip, a publish or a passed scheduled-price boundary makes the next delta
 * read answer `snapshot_required` (see `read-down.cursor.ts`). The authority
 * is read through Catalog's inverted sell-path pricing port (Pricing
 * implements it; Catalog may not import Pricing, RT-1454), on this
 * transaction's client, once per request.
 *
 * RTV-19 A2 (spec 044 §7.2, §7.3; contract 1.3.0-draft), under `pricing` only:
 *   - an active product without a current price is LISTED, in `unpriced_items` or
 *     as a delta `unpriced_row`, so a scheduled price can reach the till before it starts;
 *   - a device that does not send `X-Pos-Pricing-Capable: 1` is refused with
 *     `409 pos_upgrade_required` before anything else is computed or compared.
 * Under `legacy` neither applies and the response is unchanged.
 *
 * Scope comes from the device principal ONLY (never the body) — the controller
 * passes the resolved (tenant_id, store_id); the service runs every query under
 * `runWithTenantContext` so RLS enforces tenant isolation, and an explicit
 * store_id predicate enforces the store boundary.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { PG_POOL } from "../../database";
import { anyJsonObject, decodeOpaque, encodeOpaque } from "../../common/cursor/opaque-cursor";
import { PosUpgradeRequiredException } from "../../common/pos-pricing-capable";
import { runWithTenantContext } from "@data-pulse-2/db";
import { recordCatalogUnpricedIssue } from "../../observability/metrics/api.metrics";
import { overlaySellPathPrices, type PricingStatus } from "../store-resolution/sell-path-pricing.overlay";
import { shadowSellPathPrices } from "../store-resolution/sell-path-pricing.shadow";
import {
  SELL_PATH_PRICING_PORT,
  type SellPathPricingPort,
  type ServedPricingAuthority,
} from "../store-resolution/sell-path-pricing.port";
import {
  classifyResolvedSellability,
  pinOverrideStore,
  RESOLVED_STORE_COLUMNS_SQL,
  storeOverrideJoinSql,
} from "../store-resolution/store-product-resolution";
import {
  authorityComponent,
  comparePositions,
  cursorAuthorityStale,
  decodeAuthorityComponent,
  decodeCursor,
  encodeCursor,
  ReadDownCursorError,
  type CursorAuthority,
  type CursorPosition,
} from "./read-down.cursor";
import {
  toSellableRow,
  toUnpricedRow,
  type ResolvedCatalogRow,
  type ResolvedUnpricedRow,
  type SellableCatalogRow,
  type UnpricedCatalogRow,
} from "./read-down.toBody";

/** One page of the resolved sellable catalogue (contract CatalogSnapshotPage). */
export interface CatalogSnapshotPage {
  readonly items: ReadonlyArray<SellableCatalogRow>;
  /** RTV-19 A2: active products without a current price; on every page priced under `pricing`, absent under `legacy`. */
  readonly unpriced_items?: ReadonlyArray<UnpricedCatalogRow>;
  /** The snapshot's opaque server cursor (same across every page — FR-012). */
  readonly cursor: string;
  /**
   * Pricing bundle B (contract 1.2.0-draft): the authority this page's prices were served
   * under, emitted on every snapshot page (`cutover_in_progress` served as `legacy`). Optional
   * in the contract for compatibility; always present from this server. Not on delta pages.
   */
  readonly pricingAuthority: ServedPricingAuthority;
  /** Opaque next-page token; null on the last page. */
  readonly next_page_token: string | null;
}

/** One ordered delta op (contract CatalogDeltaOp). */
interface CatalogDeltaOp {
  readonly op: "upsert" | "remove_from_sellable";
  readonly product_id: string;
  /** An `upsert` carries exactly one of `row` and `unpriced_row` (`pricing` only); `remove_from_sellable` neither. */
  readonly row?: SellableCatalogRow;
  readonly unpriced_row?: UnpricedCatalogRow;
  readonly row_cursor: string;
}

/** One page of ordered sellable-stream changes (contract CatalogDeltaPage). */
export interface CatalogDeltaPage {
  readonly ops: ReadonlyArray<CatalogDeltaOp>;
  /** The advanced opaque server cursor — pass as `since` next time. */
  readonly cursor: string;
  readonly next_page_token: string | null;
}

/** Outcome wrapper so the controller can map `snapshot_required` to a 409. */
export type DeltaResult =
  | { kind: "ok"; page: CatalogDeltaPage }
  | { kind: "snapshot_required" };

/** Default + max page size (contract Limit: 1..1000, default 500). */
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 1000;

interface ResolvedRow {
  product_id: string;
  sku: string | null;
  aliases: string[] | null;
  name: string;
  resolved_price: string | null;
  resolved_currency: string | null;
  resolved_tax_category: string;
  resolved_active: boolean;
  retired_at: Date | null;
  row_sequence: string | null;
  /** What Pricing answered (`overlaySellPathPrices`); absent under `legacy`. */
  pricing_status?: PricingStatus;
}

/** How a resolved row is served: priced, listed without a price, or left out. */
type ListedRow =
  | { readonly kind: "sellable"; readonly row: ResolvedCatalogRow }
  | { readonly kind: "unpriced"; readonly row: ResolvedUnpricedRow }
  | { readonly kind: "excluded" };

@Injectable()
export class ReadDownService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SELL_PATH_PRICING_PORT) private readonly pricing: SellPathPricingPort,
  ) {}

  /**
   * Resolve + page the sellable catalogue snapshot for (tenantId, storeId).
   *
   * `pageToken` (opaque) continues a prior page within the SAME cursor point;
   * `cursorToken` (opaque) pins the snapshot to a consistent change-log head so
   * concurrent mutations after it are not torn into pages (FR-012). The first
   * call (no cursorToken) reads the current head and uses it for all pages.
   */
  async getSnapshot(
    tenantId: string,
    storeId: string,
    opts: {
      limit?: number | undefined;
      pageToken?: string | null | undefined;
      cursorToken?: string | null | undefined;
      /** The device sent `X-Pos-Pricing-Capable: 1`. Required under `pricing`. */
      pricingCapable?: boolean;
    } = {},
  ): Promise<CatalogSnapshotPage> {
    const limit = clampLimit(opts.limit);
    const pricingCapable = opts.pricingCapable ?? false;

    return await runWithTenantContext(
      this.pool,
      { tenantId, isPlatformAdmin: false },
      async (client): Promise<CatalogSnapshotPage> => {
        // Establish the STORE context: store_product_overrides is RLS'd by
        // tenant_id AND store_id (0008/0009/0011), so without app.current_store
        // the override rows are RLS-hidden and the LEFT JOIN silently yields
        // NULL (falling through to the tenant price). transaction-local
        // (is_local = true) so it does not leak across pool reuse. Mirrors
        // StoreOverrideService — the legitimate way to read store-scoped rows
        // under the device principal's resolved store (NOT a SECURITY-DEFINER /
        // platform-admin bypass, which would break §II store isolation).
        await pinOverrideStore(client, storeId);

        // Page boundary: products are ordered by product_id; page_token carries
        // the last product_id SCANNED at this cursor point (sellable or not).
        const page = opts.pageToken ? decodePageToken(opts.pageToken, tenantId, storeId) : null;

        // Pricing bundle B: the authority state, read once in this transaction. A missing
        // authority row throws here (fail closed, never legacy) on every page. Only the first page
        // needs the next price boundary (for the cursor it pins); a continuation pins its own,
        // and a device about to be refused does not pay for the scan.
        const now = new Date();
        const pinned = opts.cursorToken ? null : pinnedPricing(page);
        const state = await this.pricing.readState(client, tenantId, storeId, now, {
          withBoundary: pricingCapable && pinned === null,
        });
        // The pinned state too: a continuation of a `pricing` walk still lists price-less rows
        // after a rollback to `legacy`.
        requirePricingCapable(pricingCapable, state, page?.authority);

        // Pin the snapshot cursor: reuse the caller's pinned head if continuing
        // a page set, else read the current visibility horizon (FR-011, RT-1625).
        // RT-1312 F19 (RT447-F05): the page token carries the head pinned on the
        // first page, so a catalog edit mid-walk never changes the cursor (the POS
        // rejects a walk whose cursor drifts). A token without one (issued before
        // RT-1312) continues at the current head, as before.
        // The pricing state the issued cursor labels is pinned beside the head (page token or the
        // caller's cursor), so every page of one snapshot issues the identical cursor even if
        // the authority flips, a publish lands or a boundary passes mid-walk.
        const { head, pinnedAuthority } = await pinSnapshotHead(client, opts.cursorToken, page, state, tenantId, storeId);
        // The rows price under the SAME state and instant on every page: the first page pins
        // both in the page token, and a continuation prices under them, never under the current
        // state. Pages of one snapshot therefore never mix two revisions, two zones or two sides
        // of a boundary; a move mid-walk is caught by the next delta read comparing the pinned
        // component with the current state (`snapshot_required`, a re-baseline). A page token
        // without a pinned instant (issued before this) prices under the current state, as before.
        const priceState: CursorAuthority = pinned?.state ?? state;
        const pricedAt = pinned?.at ?? now;
        const cursor = encodeCursor({ tenantId, storeId, ...head, authority: pinnedAuthority });

        const afterProductId = page?.afterProductId ?? null;

        // Resolved(store) = Tenant ⊕ Store Override (003 §6.4), paginated by
        // product_id. Over-fetch by 1 to detect a next page.
        const scannedRows = await this.resolveProducts(client, tenantId, storeId, head, {
          afterProductId,
          limit: limit + 1,
        });
        const resolved = await overlaySellPathPrices(
          this.pricing,
          client,
          tenantId,
          storeId,
          priceState,
          pricedAt,
          scannedRows,
        );
        // RTV-19 shadow: the scanned rows as legacy served them, at `now` (legacy reads current
        // rows, so a pinned earlier instant would compare against the wrong time). The +1
        // sentinel is left for the next page, so no row is counted twice. A `legacy` walk that
        // outlives the cutover is not compared: Pricing moves on without the legacy columns.
        if (state.servedAuthority === "legacy") {
          await shadowSellPathPrices(this.pricing, client, tenantId, storeId, priceState, now, scannedRows.slice(0, limit));
        }

        // Scan exactly the first `limit` products; the +1 over-fetch row is
        // only the next-page sentinel and is never consumed here. Continuation
        // follows the SCANNED products, not the emitted ones (RT-394): a page
        // may hold fewer than `limit` items — even none, when every scanned
        // product is excluded — yet still carry a token, so excluded products
        // can never end the snapshot before later sellable ones.
        const scanned = resolved.slice(0, limit);
        const items: SellableCatalogRow[] = [];
        const unpriced: UnpricedCatalogRow[] = [];
        for (const row of scanned) {
          const listed = listRow(row);
          if (listed.kind === "sellable") items.push(toSellableRow(listed.row, cursor));
          else if (listed.kind === "unpriced") unpriced.push(toUnpricedRow(listed.row, cursor));
        }

        // A next page exists iff the over-fetch returned a row beyond the scan.
        const lastScanned = scanned.at(-1);
        const next_page_token =
          resolved.length > limit && lastScanned
            ? encodePageToken({
                tenantId,
                storeId,
                afterProductId: lastScanned.product_id,
                head,
                authority: pinnedAuthority,
                pricedAtMs: pricedAt.getTime(),
              })
            : null;

        return {
          items,
          ...(priceState.servedAuthority === "pricing" ? { unpriced_items: unpriced } : {}),
          cursor,
          pricingAuthority: priceState.servedAuthority,
          next_page_token,
        };
      },
    );
  }

  /**
   * Advance a terminal's replica from the opaque `since` cursor (US2 / T044).
   *
   * COMMIT-SAFE (RT-1625). `catalog_change_log.sequence` is allocated before the
   * catalog write commits, so sequences become visible out of order. The read
   * therefore takes the visibility horizon `xmin = pg_snapshot_xmin(
   * pg_current_snapshot())` first and serves only rows whose writer transaction
   * id is below it: every such transaction has finished, so no row can still
   * appear below the horizon. Rows are ordered by the position
   * `(writer_xid, sequence)`; the cursor is a position, and positions below the
   * horizon are final. A change whose writer is still running (or started after
   * the oldest running transaction) waits for a later read; it is never skipped.
   *
   * Reads `catalog_change_log` with the R9 union filter
   *   `tenant_id = T AND (store_id = S OR store_id IS NULL)
   *    AND (writer_xid, sequence) > C AND writer_xid < xmin`
   * to get the changed product_ids after C (the stored `op` is ADVISORY — a
   * change-signal, NOT the wire verdict — data-model §3/§4). For each changed
   * product it RE-RESOLVES Tenant ⊕ Override at read time and DERIVES the wire
   * op from CURRENT sellability: sellable → `upsert` + the resolved row, active but
   * price-less under `pricing` → `upsert` + `unpriced_row`, else → `remove_from_sellable`. This is what makes override-masking a harmless
   * idempotent re-upsert (FR-021) and correctly handles override DELETE (reverts
   * to a still-sellable tenant base → upsert) / override deactivate (→ remove).
   *
   * Idempotent replay (FR-021): the same `since` yields the same logical set
   * (plus any change that finished in between). `snapshot_required` (FR-023): a
   * legacy sequence-only cursor (issued before RT-1625, possibly already past a
   * late commit), or a cursor ahead of the current horizon (a restored or
   * different database), cannot be trusted → re-baseline directive. Nothing is
   * pruned from the change log yet; a future retention job must refuse cursors
   * below the position it pruned to. Foreign-scope cursor → ReadDownCursorError
   * (the controller maps it to a non-disclosing 404, FR-024). `pos_upgrade_required`
   * (RTV-19 A2) is answered before any `snapshot_required`: a till that cannot take the
   * snapshot must not be told to fetch one.
   */
  async getDeltas(
    tenantId: string,
    storeId: string,
    sinceToken: string,
    opts: { limit?: number | undefined; pricingCapable?: boolean } = {},
  ): Promise<DeltaResult> {
    const limit = clampLimit(opts.limit);
    const pricingCapable = opts.pricingCapable ?? false;
    // Decode + scope-validate the opaque since cursor (throws on foreign scope).
    const decoded = decodeCursor(sinceToken, tenantId, storeId);

    return await runWithTenantContext(
      this.pool,
      { tenantId, isPlatformAdmin: false },
      async (client): Promise<DeltaResult> => {
        await pinOverrideStore(client, storeId);

        // Pricing bundle B: a cursor served under another pricing state (flip either way, a
        // publish advancing the head revision, a scheduled-price boundary passed) cannot be
        // advanced — the replica's prices came from that state, and no change-log row announces
        // the move. Re-baseline instead. A pre-bundle-B cursor is legacy-served: it advances
        // under legacy and re-baselines under pricing. A missing authority row throws (500).
        const instant = new Date();
        const state = await this.pricing.readState(client, tenantId, storeId, instant, { withBoundary: pricingCapable });
        requirePricingCapable(pricingCapable, state);
        if (decoded.xid === null) return { kind: "snapshot_required" };
        const since: CursorPosition = { xid: decoded.xid, sequence: decoded.sequence };
        if (cursorAuthorityStale(decoded.authority, state, instant.getTime())) {
          return { kind: "snapshot_required" };
        }

        // The horizon, read BEFORE the change rows. A later statement's snapshot
        // has an xmin at least as high, so every row below this horizon is
        // committed-and-visible (or rolled back and gone) when the rows are read.
        const horizon = await readHorizon(client);
        if (comparePositions(since, horizon) > 0) {
          return { kind: "snapshot_required" };
        }

        // R9 union: distinct product_ids changed after C and below the horizon,
        // in position order, bounded to one page. The stored op is ignored — we
        // re-resolve below.
        const changed = await client.query<{ product_id: string; max_xid: string; max_seq: string }>(
          `SELECT product_id, max_xid, max_seq
             FROM (
               SELECT DISTINCT ON (product_id)
                      product_id, writer_xid, sequence,
                      writer_xid::text AS max_xid, sequence::text AS max_seq
                 FROM catalog_change_log
                WHERE tenant_id = $1
                  AND (store_id = $2 OR store_id IS NULL)
                  AND (writer_xid, sequence) > ($3::xid8, $4::bigint)
                  AND writer_xid < $5::xid8
                ORDER BY product_id, writer_xid DESC, sequence DESC
             ) latest
            ORDER BY writer_xid, sequence
            LIMIT $6`,
          [tenantId, storeId, since.xid, since.sequence, horizon.xid, limit + 1],
        );

        const pageRows = changed.rows.slice(0, limit);
        const hasMore = changed.rows.length > limit;
        const last = pageRows.at(-1);

        // Advance the cursor: the last emitted position when more remain (the
        // next `since` resumes exactly after this page), else the horizon —
        // everything below it has been served.
        const advanced: CursorPosition =
          hasMore && last ? { xid: last.max_xid, sequence: last.max_seq } : horizon;

        // Re-resolve the changed products IDENTICALLY to the snapshot.
        const changedRows = await this.resolveProducts(client, tenantId, storeId, advanced, {
          productIds: pageRows.map((r) => r.product_id),
        });
        const resolved = await overlaySellPathPrices(this.pricing, client, tenantId, storeId, state, instant, changedRows);
        await shadowSellPathPrices(this.pricing, client, tenantId, storeId, state, instant, changedRows);
        const byId = new Map(resolved.map((r) => [r.product_id, r]));
        const ops = pageRows.map((ch) => toDeltaOp(ch, byId, { tenantId, storeId, authority: state }));

        const cursor = encodeCursor({ tenantId, storeId, ...advanced, authority: state });
        const next_page_token = hasMore ? cursor : null;

        return { kind: "ok", page: { ops, cursor, next_page_token } };
      },
    );
  }

  /**
   * Resolve `Tenant ⊕ Store Override` (003 §6.4) for products under the current
   * tenant + store GUC. Two modes (mutually exclusive):
   *   - paginated: `{ afterProductId, limit }` — products ordered by id (snapshot);
   *   - targeted:  `{ productIds }` — exactly these products (delta re-resolution).
   * `head` bounds the per-row `row_sequence` to change-log rows at or before the
   * response cursor position `(writer_xid, sequence)`. Returns
   * the raw resolved rows; the caller classifies sellability + projects toBody.
   *
   * Shared by getSnapshot (US1) and getDeltas (US2) — single source of the
   * resolution SQL so the delta op derivation re-resolves IDENTICALLY to the
   * snapshot (the advisory-op model in data-model §3/§4 depends on this).
   */
  private async resolveProducts(
    client: PoolClient,
    tenantId: string,
    storeId: string,
    head: CursorPosition,
    mode:
      | { afterProductId: string | null; limit: number; productIds?: undefined }
      | { productIds: string[]; afterProductId?: undefined; limit?: undefined },
  ): Promise<ResolvedRow[]> {
    const targeted = mode.productIds !== undefined;
    if (targeted && mode.productIds.length === 0) return [];
    const r = await client.query<ResolvedRow>(
      `
      SELECT
        tp.id AS product_id,
        tp.name AS name,
        ${RESOLVED_STORE_COLUMNS_SQL},
        tp.retired_at AS retired_at,
        (
          SELECT pa.value FROM product_aliases pa
          WHERE pa.tenant_id = tp.tenant_id AND pa.product_id = tp.id
            AND pa.identifier_type = 'sku' AND pa.retired_at IS NULL
            AND (pa.store_id IS NULL OR pa.store_id = $2)
          ORDER BY pa.store_id NULLS LAST LIMIT 1
        ) AS sku,
        (
          SELECT array_agg(pa.value ORDER BY pa.value) FROM product_aliases pa
          WHERE pa.tenant_id = tp.tenant_id AND pa.product_id = tp.id
            AND pa.identifier_type <> 'sku' AND pa.retired_at IS NULL
            AND (pa.store_id IS NULL OR pa.store_id = $2)
        ) AS aliases,
        (
          SELECT max(ccl.sequence)::text FROM catalog_change_log ccl
          WHERE ccl.tenant_id = tp.tenant_id AND ccl.product_id = tp.id
            AND (ccl.store_id = $2 OR ccl.store_id IS NULL)
            AND (ccl.writer_xid, ccl.sequence) <= ($3::xid8, $4::bigint)
        ) AS row_sequence
      FROM tenant_products tp
      ${storeOverrideJoinSql("$2")}
      WHERE tp.tenant_id = $1
        AND (
          ($5::uuid[] IS NOT NULL AND tp.id = ANY($5::uuid[]))         -- targeted
          OR ($5::uuid[] IS NULL AND ($6::uuid IS NULL OR tp.id > $6::uuid)) -- paginated
        )
      ORDER BY tp.id
      ${targeted ? "" : "LIMIT $7"}
      `,
      targeted
        ? // targeted mode omits `LIMIT $7` → the statement references $1–$6
          // only; supplying a 7th param makes Postgres reject the Bind (→ 500).
          [tenantId, storeId, head.xid, head.sequence, mode.productIds, null]
        : [tenantId, storeId, head.xid, head.sequence, null, mode.afterProductId, mode.limit],
    );
    return r.rows;
  }
}

/**
 * How a resolved row is served (R5). Under `legacy` a row that is active but unpriced or not
 * representable is left out and counted as an unpriced issue (R6: never on the sellable stream,
 * FR-043/044). Under `pricing` it is listed without a price, which is ordinary (a scheduled price)
 * unless a data defect kept Pricing from answering: that is still counted.
 */
function listRow(row: ResolvedRow): ListedRow {
  // RT-1577: the one predicate, shared with the POS availability snapshot.
  const verdict = classifyResolvedSellability(row);
  const base: ResolvedUnpricedRow = {
    product_id: row.product_id,
    sku: row.sku ?? row.product_id,
    name: row.name,
    aliases: row.aliases ?? [],
    tax_category: row.resolved_tax_category,
    row_sequence: row.row_sequence,
  };
  if (verdict.kind === "sellable") {
    return {
      kind: "sellable",
      row: { ...base, amount: row.resolved_price as string, currency_code: row.resolved_currency as string },
    };
  }
  if (!verdict.priceRelated) return { kind: "excluded" }; // retired / deactivated
  if (row.pricing_status !== "unpriced") recordCatalogUnpricedIssue();
  return row.pricing_status === undefined ? { kind: "excluded" } : { kind: "unpriced", row: base };
}

/** Refuse a device without the pricing capability when any of `states` is `pricing` (spec 044 §7.3). */
function requirePricingCapable(capable: boolean, ...states: ReadonlyArray<CursorAuthority | null | undefined>): void {
  if (!capable && states.some((state) => state?.servedAuthority === "pricing")) throw new PosUpgradeRequiredException();
}

/**
 * One changed product → its advisory delta op: an upsert when it is still
 * listed, else a tombstone (retired / deactivated / hard-deleted, or unpriced
 * under `legacy`; the consumer drops it by product_id). A product deleted
 * entirely is not in `byId`, so it is left out.
 */
function toDeltaOp(
  ch: { product_id: string; max_xid: string; max_seq: string },
  byId: ReadonlyMap<string, ResolvedRow>,
  scope: { tenantId: string; storeId: string; authority: CursorAuthority },
): CatalogDeltaOp {
  const rowCursor = encodeCursor({
    tenantId: scope.tenantId,
    storeId: scope.storeId,
    xid: ch.max_xid,
    sequence: ch.max_seq,
    authority: scope.authority,
  });
  const resolvedRow = byId.get(ch.product_id);
  const listed: ListedRow = resolvedRow ? listRow(resolvedRow) : { kind: "excluded" };
  if (listed.kind === "excluded") {
    return { op: "remove_from_sellable", product_id: ch.product_id, row_cursor: rowCursor };
  }
  return {
    op: "upsert",
    product_id: ch.product_id,
    ...(listed.kind === "sellable"
      ? { row: toSellableRow(listed.row, rowCursor) }
      : { unpriced_row: toUnpricedRow(listed.row, rowCursor) }),
    row_cursor: rowCursor,
  };
}

function clampLimit(limit?: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  const n = Math.floor(limit);
  if (n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

/**
 * The pricing state and instant a snapshot continuation prices under: the ones its page token
 * pinned on the first page, or null for a first page or a token issued before they were pinned.
 */
function pinnedPricing(page: DecodedPageToken | null): { state: CursorAuthority; at: Date } | null {
  if (!page?.sequence || page.authority === null || page.pricedAtMs === null) return null;
  return { state: page.authority, at: new Date(page.pricedAtMs) };
}

/**
 * The snapshot's head position and the pricing state its cursor labels: the caller's cursor's,
 * else the page token's (a continuation), else the current horizon and `state` (a first page).
 */
async function pinSnapshotHead(
  client: PoolClient,
  cursorToken: string | null | undefined,
  page: DecodedPageToken | null,
  state: CursorAuthority,
  tenantId: string,
  storeId: string,
): Promise<{ head: CursorPosition; pinnedAuthority: CursorAuthority }> {
  if (cursorToken) {
    const fromCursor = decodeCursor(cursorToken, tenantId, storeId);
    return { head: trustedOrOrigin(fromCursor), pinnedAuthority: fromCursor.authority ?? state };
  }
  if (page?.sequence) {
    const head = page.xid === null ? ORIGIN : { xid: page.xid, sequence: page.sequence };
    return { head, pinnedAuthority: page.authority ?? state };
  }
  return { head: await readHorizon(client), pinnedAuthority: state };
}

// ---------------------------------------------------------------------------
// Page token — opaque, scope-bound (distinct from the snapshot cursor)
// ---------------------------------------------------------------------------

interface PageTokenPayload {
  tenantId: string;
  storeId: string;
  afterProductId: string;
  /** RT-1312 F19 / RT-1625: the cursor position pinned on the first page. */
  head: CursorPosition;
  /** Pricing bundle B: the pricing state pinned on the first page, beside the head. */
  authority: CursorAuthority;
  /** The instant (epoch ms) every page of the snapshot prices at, pinned on the first page. */
  pricedAtMs: number;
}

function encodePageToken(p: PageTokenPayload): string {
  // The authority component's keys are `pa`/`pr`/`pb`, distinct from `a` (afterProductId)
  // above, so spreading it beside the page position cannot overwrite the product id. A
  // pre-bundle-B token has no component: decode yields authority null, `a` preserved.
  return encodeOpaque({
    t: p.tenantId,
    s: p.storeId,
    a: p.afterProductId,
    x: p.head.xid,
    q: p.head.sequence,
    ...authorityComponent(p.authority),
    pi: p.pricedAtMs,
  });
}

interface DecodedPageToken {
  afterProductId: string;
  xid: string | null;
  sequence: string | null;
  authority: CursorAuthority | null;
  /** The pinned pricing instant, or null for a token issued before it was pinned. */
  pricedAtMs: number | null;
}

/** The page token's pinned pricing instant (`pi`), null when absent; a malformed one throws. */
function decodePricedAt(value: unknown): number | null {
  if (value === undefined) return null;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  throw new ReadDownCursorError("malformed page_token");
}

/**
 * The page position plus the pinned head. `sequence` is null for a token issued
 * before RT-1312; `xid` is null for one issued before RT-1625 (sequence only).
 */
function decodePageToken(
  token: string,
  tenantId: string,
  storeId: string,
): DecodedPageToken {
  const payload = decodeOpaque(token, anyJsonObject, () => new ReadDownCursorError("malformed page_token"));
  if (
    payload.t !== tenantId ||
    payload.s !== storeId ||
    typeof payload.a !== "string" ||
    payload.a === ""
  ) {
    // Scope-bound: a page token from another scope is non-disclosingly rejected.
    throw new ReadDownCursorError("page_token scope mismatch");
  }
  if (payload.q !== undefined && !isBigintSequence(payload.q)) {
    throw new ReadDownCursorError("malformed page_token");
  }
  if (payload.x !== undefined && (payload.q === undefined || !isXid8(payload.x))) {
    throw new ReadDownCursorError("malformed page_token");
  }
  const authority = decodeAuthorityComponent(payload);
  if (authority === undefined) {
    throw new ReadDownCursorError("malformed page_token");
  }
  return {
    afterProductId: payload.a,
    xid: typeof payload.x === "string" ? payload.x : null,
    sequence: payload.q ?? null,
    authority,
    pricedAtMs: decodePricedAt(payload.pi),
  };
}

/** Postgres bigint max: a larger pinned head would reach `$n::bigint` as a database error (a 500). */
const BIGINT_MAX = 9223372036854775807n;

/** RT-1312: a decimal-digit string that fits a Postgres bigint (the change-log `sequence`). */
function isBigintSequence(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,19}$/.test(value) && BigInt(value) <= BIGINT_MAX;
}

/** xid8 max: an unsigned 64-bit transaction id. */
const XID8_MAX = 18446744073709551615n;

/** RT-1625: a decimal-digit string that fits an xid8 (the change-log `writer_xid`). */
function isXid8(value: unknown): value is string {
  return typeof value === "string" && /^\d{1,20}$/.test(value) && BigInt(value) <= XID8_MAX;
}

// ---------------------------------------------------------------------------
// Visibility horizon (RT-1625)
// ---------------------------------------------------------------------------

/**
 * The position before every change log row that could still appear. Used for a
 * snapshot head pinned by a legacy (pre-RT-1625) token, which carries no horizon:
 * the deltas after it replay the whole retained log, which is idempotent (FR-021)
 * and never skips.
 */
const ORIGIN: CursorPosition = { xid: "0", sequence: "0" };

/** A decoded cursor's position, or ORIGIN for a legacy (sequence-only) cursor. */
function trustedOrOrigin(c: { xid: string | null; sequence: string }): CursorPosition {
  return c.xid === null ? ORIGIN : { xid: c.xid, sequence: c.sequence };
}

/**
 * The current visibility horizon `(pg_snapshot_xmin(pg_current_snapshot()), 0)`.
 * Every transaction with an id below xmin has finished (committed or rolled
 * back), so every change-log row it wrote is visible to this and any later
 * statement, and no new row can appear below the horizon. Rows of a transaction
 * still running (or that started after the oldest running one) sit at or above
 * it and are served by a later read.
 */
async function readHorizon(client: PoolClient): Promise<CursorPosition> {
  const r = await client.query<{ xmin: string }>(
    `SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xmin`,
  );
  const xmin = r.rows[0]?.xmin;
  if (xmin === undefined) throw new Error("visibility horizon unavailable");
  return { xid: xmin, sequence: "0" };
}
