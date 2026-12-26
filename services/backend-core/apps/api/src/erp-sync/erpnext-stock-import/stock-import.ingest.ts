/**
 * Ingestion of one reported page of ERP Stock Ledger facts (RT-1288): every row
 * is recorded once and classified (DC-4); an ERP-owned voucher without Retail
 * provenance becomes exactly one `erp_external` effect; everything else is a
 * visible finding or a recorded non-import, never a silent merge (898-904).
 *
 * Called by `ErpnextStockImportService.reportRows` inside the report's
 * transaction, which has already taken the tenant inventory settings lock
 * SHARED (`readSaleEffectsActivation`) and read the store's anchor: activation
 * (EXCLUSIVE) cannot write a new anchor between that read and these effects,
 * so the anchor watermark and the effects come from one consistent read (DC-8).
 *
 * Per row, in report order:
 *   0. A row already recorded at the same (warehouse, ledgerEntryRef,
 *      entryIndex) is a re-read (cursor overlap): skipped, before any key or
 *      pairing, never classified twice.
 *      Then the row's key (DC-4, `stock-import.yaml` 1.1.0-draft): its own key
 *      is the base tuple plus `ledgerEntryRef` and `entryIndex`; a cancelled row
 *      that is the reverse of an earlier recorded original (CANCELLATION
 *      PAIRING, DC-6) takes that original's key plus `cancel`. Every outcome
 *      below records that key.
 *   1. Retail provenance → `retail_provenance` (899; Retail Tower already knows it).
 *   2. `creation` at or before the anchor's `snapshot_read_at` minus the run's
 *      `settleSeconds` → `covered`: the anchor's Bin already contains it (DC-8;
 *      otherwise it would count twice). `creation` in (`snapshot_read_at` −
 *      `settleSeconds`, `snapshot_read_at`] → finding `anchor_boundary` (RT-1630,
 *      RT-1384 Option B): commit order is not creation order, so such a row may
 *      have committed after the Bin read and be missing from it. It is left for
 *      manual review: no effect, and the anchor is unchanged.
 *   3. No `voucherDetailNo` → finding `unkeyable_row` (no DC-4 key).
 *   4. Not an ERP-owned family → finding `unattributed_erp_movement` (901).
 *   5. The Item maps to no single confirmed product → finding `unknown_item`.
 *   6. Zero quantity → `zero_quantity`; more than 4 fractional digits → finding
 *      `quantity_precision` (the journal keeps 4; never rounded silently).
 *   7. `stockUom` neither equals the product's established unit at the store nor
 *      is what the Connector's unit list maps it to → finding `uom_mismatch`.
 *      The effect is written in the product's own unit (RTV-108): one product has
 *      one stocking unit per store (0016).
 *   8. Tracking: a batch-tracked product needs a Batch whose edge-map identity
 *      is of the same product. An unknown Batch births its identity from this
 *      row (RT-453, G7-3) with the Batch's date the row carries (RTV-131); a
 *      row without one (an older Connector), or with no date for a product that
 *      requires one, waits for the tracking master read
 *      (`awaiting_identity`, no effect). A Batch of another product, a missing
 *      Batch, a Batch name that is not a valid lot code or whose code another
 *      identity holds, or a serial product is a finding `tracking_mismatch`.
 *      An untracked product imports at the product grain.
 *   9. Compensation (DC-6): a paired reverse row compensates its original only
 *      when the original moved stock in Retail Tower's books; otherwise it is a
 *      finding `duplicate_effect_key` (never swallowed by the unique index, which
 *      also guards a repeated key).
 *  10. Import: the effect at the store's primary location (the bucket inbound
 *      position, M-8), `sellable`, or the identity's hold status when it has an
 *      active hold (recall over quality, G7-4); integration `external` with
 *      `erp_confirmed_at` = `creation`. `received_at` is `clock_timestamp()`,
 *      read after the settings lock, so a committed activation's anchor never
 *      counts the effect as covered (`SINCE_ANCHOR`).
 *
 * Before the page's rows (RT-453): every `awaiting_identity` row of this store
 * and warehouse whose Batch now has an identity of its product is resolved, in
 * the order it was recorded: covered by the store's current anchor (the same
 * settle margin as step 2), imported (steps 9 and 10 at that identity), or a
 * finding. Its resolution is recorded
 * once (`erp_stock_import_row_resolutions`); the 0096 row record stays as it
 * was. Identity births of the tenant serialize on `lockIdentityBirth`, taken
 * here (when the page can birth or resolve) after the settings lock and before
 * any identity row lock.
 */
import type { PoolClient } from "pg";
import {
  birthBatchIdentity,
  emit,
  listMapsUnit,
  lockIdentityBirth,
  OUTBOX_EVENT_TYPES,
  recordIdentityBirth,
  type UnitMap,
} from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";

import {
  trackingModesOfProducts,
  tenantProductsRelationSql,
} from "../../catalog";
import type { StockImportRowInput } from "./dto/stock-import.dto";
import {
  cancelKey,
  effectKey,
  ERP_IMPORT_SOURCE_SYSTEM,
  erpOwnedEventType,
  type ErpInventoryEventType,
  isNegativeQuantity,
  isZeroQuantity,
  journalQuantity,
  originalKeyOf,
} from "./stock-import.rules";

/** The effect journal's `external_id` bound (0096 `effect_key` CHECK). */
const MAX_EFFECT_KEY_LENGTH = 2000;

type Outcome = "imported" | "covered" | "retail_provenance" | "zero_quantity" | "awaiting_identity" | "finding";
type FindingKind =
  | "unattributed_erp_movement"
  | "unknown_item"
  | "uom_mismatch"
  | "unkeyable_row"
  | "quantity_precision"
  | "duplicate_effect_key"
  | "tracking_mismatch"
  | "anchor_boundary";

export interface IngestContext {
  readonly tenantId: string;
  readonly storeId: string;
  readonly pageId: string;
  readonly erpnextWarehouseRef: string;
  /** The anchor's `snapshot_read_at`, as Postgres text (exact microseconds). */
  readonly anchorReadAt: string;
  /**
   * The run's `settle_seconds` (RT-1630): a row created less than this before
   * `anchorReadAt` may have committed after the Bin read, so it is never
   * `covered` (an `anchor_boundary` finding instead).
   */
  readonly settleSeconds: number;
  readonly primaryLocationId: string;
  /** `stock_movements.created_by`: the connector registration that reported. */
  readonly actorId: string;
  /** RTV-108: the unit list the Connector sent with this page; undefined from an older Connector. */
  readonly unitMap: UnitMap | undefined;
  /** When the Connector read ERPNext for this page (the report's `readAt`). */
  readonly readAt: string;
}

export interface IngestSummary {
  readonly recorded: number;
  readonly replayed: number;
  readonly imported: readonly string[];
  readonly findings: number;
  /** RT-453: `awaiting_identity` rows resolved before this page's rows. */
  readonly resolved: number;
}

interface Decision {
  readonly outcome: Outcome;
  readonly finding?: { readonly kind: FindingKind; readonly detail?: Record<string, unknown> };
  readonly effectKey: string | null;
  readonly productId: string | null;
  readonly identityId: string | null;
  readonly eventType?: ErpInventoryEventType;
  readonly quantity?: string;
  /** The unit the effect is written in (`importUnit`). */
  readonly stockingUnit?: string;
  /** The original effect a cancellation's reverse row compensates (DC-6). */
  readonly compensates?: string | null;
  /** RT-453: the identity this row birthed (its birth is recorded after the row). */
  readonly born?: { readonly identityId: string; readonly batchName: string };
}

const finding = (
  kind: FindingKind,
  rest: Partial<Pick<Decision, "effectKey" | "productId" | "identityId">> = {},
  detail?: Record<string, unknown>,
): Decision => ({
  outcome: "finding",
  finding: detail === undefined ? { kind } : { kind, detail },
  effectKey: rest.effectKey ?? null,
  productId: rest.productId ?? null,
  identityId: rest.identityId ?? null,
});

/** Ingest the page's rows in report order. */
export async function ingestRows(
  client: PoolClient,
  ctx: IngestContext,
  rows: readonly StockImportRowInput[],
): Promise<IngestSummary> {
  // Births of the tenant serialize on this lock, taken before any identity
  // row lock. Only a page that can birth or resolve takes it (a Batch row, or
  // a row of this store still awaiting its identity): a row without a Batch
  // never locks an identity, so other pages do not queue behind births.
  if (rows.some((r) => r.erpnextBatchRef !== null) || (await hasAwaitingRows(client, ctx))) {
    await lockIdentityBirth(client, ctx.tenantId);
  }
  const redrive = await resolveAwaitingRows(client, ctx);
  const watermarks = await watermarkOf(client, ctx, rows);
  const imported: string[] = [...redrive.imported];
  let replayed = 0;
  let findings = redrive.findings;
  for (const [i, row] of rows.entries()) {
    // sequential: each row's key and duplicate checks read the records the rows before it wrote.
    if (await alreadyRecorded(client, ctx, row)) {
      replayed += 1;
      continue;
    }
    const rowId = newId();
    const watermark = watermarks[i];
    // One watermark per row by construction; a missing one must never fall through to an import.
    if (watermark === undefined) throw new Error(`stock import: no anchor watermark for row ${i}`);
    const decision = await decide(client, ctx, row, watermark);
    let final = decision;
    let effectId: string | null = null;
    if (decision.outcome === "imported") {
      effectId = await writeEffect(client, ctx, row, rowId, decision);
      if (effectId === null) {
        // Keep the birth: the identity and its edge map exist whatever the row became.
        const dup = finding("duplicate_effect_key", decision, { reason: "key_exists" });
        final = decision.born === undefined ? dup : { ...dup, born: decision.born };
      }
      else imported.push(effectId);
    }
    await recordRow(client, ctx, row, rowId, final, effectId);
    if (final.born !== undefined) {
      await recordIdentityBirth(client, {
        tenantId: ctx.tenantId,
        identityId: final.born.identityId,
        productId: final.productId!,
        erpnextItemRef: row.erpnextItemRef.name,
        batchName: final.born.batchName,
        evidence: { source: "stock_import", importRowId: rowId },
      });
    }
    if (final.finding !== undefined) {
      findings += 1;
      await recordFinding(client, ctx, rowId, final.finding.kind, {
        voucherType: row.voucherType,
        voucherNo: row.voucherNo,
        ...final.finding.detail,
      });
    }
  }
  if (imported.length > 0) {
    await emit(client, {
      eventType: OUTBOX_EVENT_TYPES.INVENTORY_MOVEMENT_CREATED,
      tenantId: ctx.tenantId,
      storeId: ctx.storeId,
      payload: { movementIds: imported, movementType: "erp_import", tenantProductRef: null, pageId: ctx.pageId },
      correlationId: null,
    });
  }
  return { recorded: rows.length - replayed, replayed, imported, findings, resolved: redrive.resolved };
}

/**
 * Where a row's `creation` falls against the store anchor (DC-8, RT-1630):
 * `covered` at or before `snapshot_read_at` − `settleSeconds`, `boundary` in
 * (`snapshot_read_at` − `settleSeconds`, `snapshot_read_at`], `after` later.
 */
type Watermark = "covered" | "boundary" | "after";

/**
 * The settled anchor watermark in SQL: `$anchor` minus `$settle` seconds. A row
 * at or before it is in the anchor's Bin whatever its commit order.
 */
const settledWatermark = (anchorParam: string, settleParam: string): string =>
  `(${anchorParam}::timestamptz - ${settleParam}::int * interval '1 second')`;

/** For each row, where its `creation` falls against the anchor (exact, in SQL). */
async function watermarkOf(
  client: PoolClient,
  ctx: Pick<IngestContext, "anchorReadAt" | "settleSeconds">,
  rows: readonly StockImportRowInput[],
): Promise<Watermark[]> {
  if (rows.length === 0) return [];
  const r = await client.query<{ watermark: Watermark }>(
    `SELECT CASE WHEN c::timestamptz <= ${settledWatermark("$2", "$3")} THEN 'covered'
                 WHEN c::timestamptz <= $2::timestamptz THEN 'boundary'
                 ELSE 'after' END AS watermark
       FROM unnest($1::text[]) WITH ORDINALITY AS t(c, ord)
      ORDER BY ord`,
    [rows.map((row) => row.creation), ctx.anchorReadAt, ctx.settleSeconds],
  );
  return r.rows.map((x) => x.watermark);
}

/** The `anchor_boundary` finding's detail: what a reviewer needs to place the row against the anchor. */
const boundaryDetail = (ctx: Pick<IngestContext, "anchorReadAt" | "settleSeconds">, creation: string) => ({
  creation,
  snapshotReadAt: ctx.anchorReadAt,
  settleSeconds: ctx.settleSeconds,
});

async function alreadyRecorded(client: PoolClient, ctx: IngestContext, row: StockImportRowInput): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM erp_stock_import_rows
      WHERE erpnext_warehouse_ref = $1 AND ledger_entry_ref = $2 AND entry_index = $3`,
    [ctx.erpnextWarehouseRef, row.ledgerEntryRef, row.entryIndex],
  );
  return (r.rowCount ?? 0) > 0;
}

/** The row's own DC-4 key (base tuple, `ledgerEntryRef`, `entryIndex`), or null without a `voucherDetailNo`. */
function ownKey(ctx: IngestContext, row: StockImportRowInput): string | null {
  if (row.voucherDetailNo === null) return null;
  return effectKey({
    voucherType: row.voucherType,
    voucherNo: row.voucherNo,
    voucherDetailNo: row.voucherDetailNo,
    erpnextWarehouseRef: ctx.erpnextWarehouseRef,
    batch: row.erpnextBatchRef?.name ?? null,
    ledgerEntryRef: row.ledgerEntryRef,
    entryIndex: row.entryIndex,
  });
}

// eslint-disable-next-line complexity -- the DC-4 precedence is one ordered list; splitting it hides the order.
async function decide(
  client: PoolClient,
  ctx: IngestContext,
  row: StockImportRowInput,
  watermark: Watermark,
): Promise<Decision> {
  const own = ownKey(ctx, row);
  // Percent-encoded non-ASCII names can exceed the journal's key bound: such a
  // row records no key and cannot pair (a finding below, never a 500 that
  // stalls the warehouse's feed).
  const tooLong = own !== null && cancelKey(own).length > MAX_EFFECT_KEY_LENGTH;
  const paired = own === null || tooLong ? null : await pairKey(client, ctx, row, own);
  const key = paired === null ? null : paired.key;
  const none = { effectKey: key, productId: null, identityId: null };
  if (row.hasRetailProvenance) return { outcome: "retail_provenance", ...none };
  if (watermark === "covered") return { outcome: "covered", ...none };
  if (watermark === "boundary") return finding("anchor_boundary", none, boundaryDetail(ctx, row.creation));
  if (own === null) return finding("unkeyable_row");
  if (tooLong) return finding("unkeyable_row", {}, { reason: "key_too_long", length: own.length });
  const eventType = erpOwnedEventType(row);
  if (eventType === null) return finding("unattributed_erp_movement", { effectKey: key }, { purpose: row.purpose });
  const product = await resolveProduct(client, row.erpnextItemRef.name);
  if (product === null) return finding("unknown_item", { effectKey: key }, { erpnextItemRef: row.erpnextItemRef.name });
  const withProduct = { effectKey: key, productId: product.id };
  if (isZeroQuantity(row.actualQty)) return { outcome: "zero_quantity", ...withProduct, identityId: null };
  const quantity = journalQuantity(row.actualQty);
  if (quantity === null) return finding("quantity_precision", withProduct, { actualQty: row.actualQty });
  const unit = await importUnit(client, ctx, product.id, row.stockUom);
  if (unit.mismatch) {
    return finding("uom_mismatch", withProduct, { stockUom: row.stockUom, establishedUnit: unit.established });
  }
  const tracking = await resolveTracking(client, ctx, product, row);
  if (tracking.kind === "mismatch") return finding("tracking_mismatch", withProduct, { reason: tracking.reason });
  if (tracking.kind === "awaiting") return { outcome: "awaiting_identity", ...withProduct, identityId: null, eventType };
  const born = tracking.born ? { identityId: tracking.identityId!, batchName: row.erpnextBatchRef!.name } : undefined;
  const original = paired?.original ?? null;
  const refusal = original === null ? null : compensationRefusal(original);
  if (refusal !== null) {
    return {
      ...finding("duplicate_effect_key", { ...withProduct, identityId: tracking.identityId }, { reason: refusal }),
      ...(born === undefined ? {} : { born }),
    };
  }
  return {
    outcome: "imported",
    effectKey: key,
    productId: product.id,
    identityId: tracking.identityId,
    eventType,
    quantity,
    stockingUnit: unit.stockingUnit,
    compensates: original?.effectId ?? null,
    ...(born === undefined ? {} : { born }),
  };
}

interface ProductFacts {
  readonly id: string;
  readonly trackingMode: string;
}

/**
 * The single confirmed, active product the Item maps to (the anchor's rule), or null. RT-1463: the item map is read
 * here and the product's tracking mode through the catalog port, as the former join of the one mapped product to
 * `tenant_products` (a product the caller cannot see reads null).
 */
async function resolveProduct(client: PoolClient, item: string): Promise<ProductFacts | null> {
  const r = await client.query<{ product: string }>(
    `SELECT min(m.tenant_product_id::text) AS product
       FROM erpnext_item_map m
      WHERE m.erpnext_item_ref = $1 AND m.state = 'confirmed' AND m.retired_at IS NULL
     HAVING count(*) = 1`,
    [item],
  );
  const productId = r.rows[0]?.product;
  if (productId === undefined) return null;
  const trackingMode = (await trackingModesOfProducts(client, [productId])).get(productId);
  return trackingMode === undefined ? null : { id: productId, trackingMode };
}

/**
 * The unit the product's quantity at the store is already counted in: its
 * movements' unit (`ledger`, 0016) and the ERP stock UOM of the store's current
 * anchor line (`anchor`, the quantity the first effect adds to). The anchor's
 * counts only before any movement. Null where there is none.
 */
async function establishedUnit(
  client: PoolClient,
  storeId: string,
  productId: string,
): Promise<{ readonly ledger: string | null; readonly anchor: string | null }> {
  const r = await client.query<{ ledger: string | null; anchor: string | null }>(
    `SELECT (SELECT stocking_unit FROM stock_movements
              WHERE store_id = $1 AND tenant_product_ref = $2
              LIMIT 1) AS ledger,
            (SELECT l.erp_stock_uom
               FROM inventory_anchor_lines l
              WHERE l.tenant_product_ref = $2
                AND l.anchor_id = (SELECT a.id FROM inventory_anchors a
                                    WHERE a.store_id = $1
                                    ORDER BY a.generation DESC LIMIT 1)) AS anchor`,
    [storeId, productId],
  );
  return r.rows[0] ?? { ledger: null, anchor: null };
}

type ImportUnit =
  | { readonly mismatch: false; readonly stockingUnit: string }
  | { readonly mismatch: true; readonly established: string };

/**
 * Step 7: the unit an imported quantity is written in, or the established unit
 * it does not match. Only a unit from Retail Tower's own movements is looked up
 * in the Connector's list: the anchor's is already an ERPNext name.
 */
async function importUnit(
  client: PoolClient,
  ctx: Pick<IngestContext, "storeId" | "unitMap">,
  productId: string,
  stockUom: string,
): Promise<ImportUnit> {
  const { ledger, anchor } = await establishedUnit(client, ctx.storeId, productId);
  if (ledger !== null && listMapsUnit(ctx.unitMap, ledger, stockUom)) return { mismatch: false, stockingUnit: ledger };
  const established = ledger ?? anchor ?? stockUom;
  return established === stockUom ? { mismatch: false, stockingUnit: stockUom } : { mismatch: true, established };
}

type Tracking =
  | { readonly kind: "ok"; readonly identityId: string | null; readonly born?: boolean }
  | { readonly kind: "awaiting" }
  | { readonly kind: "mismatch"; readonly reason: string };

async function resolveTracking(
  client: PoolClient,
  ctx: IngestContext,
  product: ProductFacts,
  row: StockImportRowInput,
): Promise<Tracking> {
  if (product.trackingMode === "none") return { kind: "ok", identityId: null };
  if (product.trackingMode !== "batch") return { kind: "mismatch", reason: "serial_not_supported" };
  const batch = row.erpnextBatchRef?.name ?? null;
  if (batch === null) return { kind: "mismatch", reason: "batch_missing" };
  const r = await client.query<{ id: string; tenant_product_ref: string }>(
    `SELECT i.id, i.tenant_product_ref
       FROM erpnext_tracking_map m
       JOIN tracking_identities i ON i.id = m.tracking_identity_id AND i.tenant_id = m.tenant_id
      WHERE m.kind = 'batch' AND m.erpnext_ref = $1`,
    [batch],
  );
  const identity = r.rows[0];
  if (identity === undefined) return birthFromRow(client, ctx, product, row, batch);
  if (identity.tenant_product_ref !== product.id) return { kind: "mismatch", reason: "batch_of_other_product" };
  return { kind: "ok", identityId: identity.id };
}

/**
 * RT-453 (G7-3): birth the identity of an unknown Batch from this ERP-origin
 * row, with the Batch's date it carries (RTV-131). A row that says nothing about
 * the date never births: a till sells a batch without a date, so a batch already
 * expired in ERPNext would be sold. It waits for the tracking master read
 * (`awaiting_identity`), as does an expiry-required product's Batch without one.
 */
async function birthFromRow(
  client: PoolClient,
  ctx: IngestContext,
  product: ProductFacts,
  row: StockImportRowInput,
  batch: string,
): Promise<Tracking> {
  if (row.batchExpiryDate === undefined) return { kind: "awaiting" };
  const outcome = await birthBatchIdentity(client, {
    tenantId: ctx.tenantId,
    productId: product.id,
    erpnextItemRef: row.erpnextItemRef.name,
    batchName: batch,
    expiryDate: row.batchExpiryDate,
    erpRead: { readAt: ctx.readAt, storeId: ctx.storeId },
  });
  switch (outcome.kind) {
    case "born":
      return { kind: "ok", identityId: outcome.identityId, born: true };
    case "existing":
      return { kind: "ok", identityId: outcome.identityId };
    default:
      if (outcome.reason === "expiry_required") return { kind: "awaiting" };
      return { kind: "mismatch", reason: outcome.reason };
  }
}

/** A recorded row as the compensation rule sees it: its EFFECTIVE outcome (RT-453 resolution included). */
interface RecordedOriginal {
  readonly outcome: string;
  readonly effectId: string | null;
  /** Whether the row's `creation` is at or before the store's CURRENT settled anchor watermark (RT-1630). */
  readonly inAnchor: boolean;
}

interface Pairing {
  /** The key the row is recorded and imported under. */
  readonly key: string;
  /** The original a reverse row pairs with; null for any row that keys itself. */
  readonly original: RecordedOriginal | null;
}

interface CandidateRow {
  ledger_entry_ref: string;
  entry_index: number;
  effect_key: string | null;
  outcome: string;
  effect_id: string | null;
  in_anchor: boolean;
}

/**
 * The key this row is recorded under (DC-4, DC-6; CANCELLATION PAIRING of
 * `stock-import.yaml` 1.1.0-draft). Only a cancelled row can pair, and only a
 * row not yet recorded at its position gets here (step 0). It is the reverse of
 * the EARLIEST recorded original that (a) keyed with its own key, whatever its
 * outcome, (b) has the same base tuple, (c) has a `creation` strictly before
 * this row's, (d) has the exact-decimal negated `actualQty`, and (e) no reverse
 * has compensated yet (no recorded row holds its `cancel` key). It then takes
 * that original's key plus `cancel`. Any other row keys itself.
 *
 * "Earliest recorded" is (`recorded_at`, `id`): the rows of one page share a
 * transaction time, and their UUIDv7 ids follow the ingest order.
 */
async function pairKey(client: PoolClient, ctx: IngestContext, row: StockImportRowInput, own: string): Promise<Pairing> {
  if (!row.isCancelled || row.voucherDetailNo === null) return { key: own, original: null };
  const detail = row.voucherDetailNo;
  const batch = row.erpnextBatchRef?.name ?? null;
  const r = await client.query<CandidateRow>(
    `SELECT row.ledger_entry_ref, row.entry_index, row.effect_key,
            COALESCE(res.outcome, row.outcome) AS outcome,
            COALESCE(res.effect_id, row.effect_id) AS effect_id,
            (row.creation <= ${settledWatermark("$8", "$10")}) AS in_anchor
       FROM erp_stock_import_rows row
       LEFT JOIN erp_stock_import_row_resolutions res ON res.row_id = row.id
      WHERE row.tenant_id = $1
        AND row.voucher_type = $2 AND row.voucher_no = $3 AND row.voucher_detail_no = $4
        AND row.erpnext_warehouse_ref = $5
        AND row.erpnext_batch_ref IS NOT DISTINCT FROM $6::text
        AND row.creation < $7::timestamptz
        AND row.actual_qty = -($9::numeric)
      ORDER BY row.recorded_at, row.id`,
    [
      ctx.tenantId,
      row.voucherType,
      row.voucherNo,
      detail,
      ctx.erpnextWarehouseRef,
      batch,
      row.creation,
      ctx.anchorReadAt,
      row.actualQty,
      ctx.settleSeconds,
    ],
  );
  // (a): a row that keyed itself; a paired reverse row holds its original's `cancel` key instead.
  const originals = r.rows
    .map((c) => ({
      c,
      key: effectKey({
        voucherType: row.voucherType,
        voucherNo: row.voucherNo,
        voucherDetailNo: detail,
        erpnextWarehouseRef: ctx.erpnextWarehouseRef,
        batch,
        ledgerEntryRef: c.ledger_entry_ref,
        entryIndex: c.entry_index,
      }),
    }))
    .filter((o) => o.c.effect_key === o.key);
  if (originals.length === 0) return { key: own, original: null };
  // (e): the originals a reverse row already compensated, at any outcome.
  const taken = await client.query<{ effect_key: string }>(
    `SELECT effect_key FROM erp_stock_import_rows WHERE tenant_id = $1 AND effect_key = ANY($2::text[])`,
    [ctx.tenantId, originals.map((o) => cancelKey(o.key))],
  );
  const used = new Set(taken.rows.map((x) => x.effect_key));
  const pick = originals.find((o) => !used.has(cancelKey(o.key)));
  if (pick === undefined) return { key: own, original: null };
  return {
    key: cancelKey(pick.key),
    original: { outcome: pick.c.outcome, effectId: pick.c.effect_id, inAnchor: pick.c.in_anchor },
  };
}

/**
 * Why a reverse row may not compensate its original, or null when it may. The
 * reverse row compensates only an original that moved stock in Retail Tower's
 * books: an imported one (its effect) or one the current anchor's Bin holds
 * (covered then, or by a later anchor generation). An original that was a
 * finding, awaited its identity or moved nothing gave no stock to take back,
 * so its reverse row is a finding too, never a stock-out of a receipt that was
 * never imported.
 */
function compensationRefusal(original: RecordedOriginal): string | null {
  if (original.outcome === "imported" || original.outcome === "covered" || original.inAnchor) return null;
  return `original_${original.outcome}`;
}

/** The recorded original behind a `cancel` key, as the compensation rule sees it now. */
async function recordedOriginal(client: PoolClient, ctx: IngestContext, originalKey: string): Promise<RecordedOriginal | null> {
  const r = await client.query<{ outcome: string; effect_id: string | null; in_anchor: boolean }>(
    `SELECT COALESCE(res.outcome, row.outcome) AS outcome,
            COALESCE(res.effect_id, row.effect_id) AS effect_id,
            (row.creation <= ${settledWatermark("$3", "$4")}) AS in_anchor
       FROM erp_stock_import_rows row
       LEFT JOIN erp_stock_import_row_resolutions res ON res.row_id = row.id
      WHERE row.tenant_id = $1 AND row.effect_key = $2
      ORDER BY row.recorded_at, row.id
      LIMIT 1`,
    [ctx.tenantId, originalKey, ctx.anchorReadAt, ctx.settleSeconds],
  );
  const x = r.rows[0];
  return x === undefined ? null : { outcome: x.outcome, effectId: x.effect_id, inAnchor: x.in_anchor };
}

// ---------------------------------------------------------------------------
// RT-453: resolving `awaiting_identity` rows once their Batch has an identity
// ---------------------------------------------------------------------------

interface AwaitingRow {
  id: string;
  page_id: string;
  voucher_type: string;
  voucher_no: string;
  creation: string;
  is_cancelled: boolean;
  actual_qty: string;
  stock_uom: string;
  effect_key: string | null;
  tenant_product_ref: string;
  identity_id: string;
  event_type: ErpInventoryEventType;
  watermark: Watermark;
}

/** Whether the page's store and warehouse has an unresolved `awaiting_identity` row. */
async function hasAwaitingRows(client: PoolClient, ctx: IngestContext): Promise<boolean> {
  const r = await client.query(
    `SELECT 1 FROM erp_stock_import_rows row
      WHERE row.outcome = 'awaiting_identity' AND row.store_id = $1 AND row.erpnext_warehouse_ref = $2
        AND NOT EXISTS (SELECT 1 FROM erp_stock_import_row_resolutions res WHERE res.row_id = row.id)
      LIMIT 1`,
    [ctx.storeId, ctx.erpnextWarehouseRef],
  );
  return (r.rowCount ?? 0) > 0;
}

interface RedriveSummary {
  readonly imported: readonly string[];
  readonly findings: number;
  readonly resolved: number;
}

/**
 * Resolve, in recording order, every unresolved `awaiting_identity` row of the
 * page's store and warehouse whose Batch now maps to an identity of the row's
 * product: `covered` when the store's current anchor snapshot holds it (DC-8),
 * an `anchor_boundary` finding when it was created within the settle margin
 * before that snapshot (RT-1630), else imported at that identity under the key it was recorded with (DC-4 /
 * DC-6), else a finding (a repeated key, or a reverse row whose original moved
 * nothing).
 */
async function resolveAwaitingRows(client: PoolClient, ctx: IngestContext): Promise<RedriveSummary> {
  const r = await client.query<AwaitingRow>(
    `SELECT row.id, row.page_id, row.voucher_type, row.voucher_no, row.creation::text AS creation,
            row.is_cancelled, row.actual_qty::text AS actual_qty, row.stock_uom, row.effect_key,
            row.tenant_product_ref, i.id AS identity_id, row.event_type,
            CASE WHEN row.creation <= ${settledWatermark("$3", "$4")} THEN 'covered'
                 WHEN row.creation <= $3::timestamptz THEN 'boundary'
                 ELSE 'after' END AS watermark
       FROM erp_stock_import_rows row
       JOIN erpnext_tracking_map m ON m.kind = 'batch' AND m.erpnext_ref = row.erpnext_batch_ref
       JOIN tracking_identities i
         ON i.id = m.tracking_identity_id AND i.tenant_product_ref = row.tenant_product_ref
       -- Still batch-tracked now (a profile can change while a product has no effect).
       JOIN ${tenantProductsRelationSql("p")} ON p.id = row.tenant_product_ref AND p.tracking_mode = 'batch'
      WHERE row.outcome = 'awaiting_identity'
        -- Recorded with its event type (0103); 0096 was applied nowhere before it.
        AND row.event_type IS NOT NULL
        AND row.store_id = $1 AND row.erpnext_warehouse_ref = $2
        AND NOT EXISTS (SELECT 1 FROM erp_stock_import_row_resolutions res WHERE res.row_id = row.id)
      ORDER BY row.recorded_at, row.id`,
    [ctx.storeId, ctx.erpnextWarehouseRef, ctx.anchorReadAt, ctx.settleSeconds],
  );
  const imported: string[] = [];
  let findings = 0;
  // sequential: each resolution's key check reads the resolutions written before it.
  for (const row of r.rows) {
    const outcome = await resolveOne(client, ctx, row);
    if (outcome.effectId !== null) imported.push(outcome.effectId);
    if (outcome.outcome === "finding") findings += 1;
  }
  return { imported, findings, resolved: r.rows.length };
}

async function resolveOne(
  client: PoolClient,
  ctx: IngestContext,
  row: AwaitingRow,
): Promise<{ outcome: "imported" | "covered" | "finding"; effectId: string | null }> {
  const record = (outcome: "imported" | "covered" | "finding", effectKey: string | null, effectId: string | null) =>
    client.query(
      `INSERT INTO erp_stock_import_row_resolutions
         (id, tenant_id, row_id, tracking_identity_id, tenant_product_ref, outcome, effect_key, effect_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [newId(), ctx.tenantId, row.id, row.identity_id, row.tenant_product_ref, outcome, effectKey, effectId],
    );
  const findingOf = async (
    kind: "duplicate_effect_key" | "uom_mismatch" | "anchor_boundary",
    detail: Record<string, unknown>,
  ): Promise<{ outcome: "finding"; effectId: null }> => {
    await record("finding", null, null);
    await recordFinding(client, { ...ctx, pageId: row.page_id }, row.id, kind, {
      voucherType: row.voucher_type,
      voucherNo: row.voucher_no,
      ...detail,
      resolution: "awaiting_identity",
    });
    return { outcome: "finding", effectId: null };
  };
  const quantity = journalQuantity(row.actual_qty);
  if (row.watermark === "covered" || row.effect_key === null || quantity === null) {
    // An awaiting row passed the key and precision checks when it was recorded;
    // only the anchor can have moved since.
    await record("covered", null, null);
    return { outcome: "covered", effectId: null };
  }
  // A newer anchor whose Bin read may or may not hold it (RT-1630): left for review, never imported.
  if (row.watermark === "boundary") return findingOf("anchor_boundary", boundaryDetail(ctx, row.creation));
  // The unit may have been established since the row was recorded (step 7 again).
  const unit = await importUnit(client, ctx, row.tenant_product_ref, row.stock_uom);
  if (unit.mismatch) {
    return findingOf("uom_mismatch", { stockUom: row.stock_uom, establishedUnit: unit.established });
  }
  // The key was fixed when the row was recorded (its own key, or its original's `cancel` key); what
  // is left is whether the original it pairs with moved stock in Retail Tower's books by now.
  const originalKey = originalKeyOf(row.effect_key);
  let compensates: string | null = null;
  if (originalKey !== null) {
    const original = await recordedOriginal(client, ctx, originalKey);
    const refusal = original === null ? "original_missing" : compensationRefusal(original);
    if (refusal !== null) return findingOf("duplicate_effect_key", { reason: refusal });
    compensates = original!.effectId;
  }
  const effectId = await writeEffect(
    client,
    ctx,
    { voucherType: row.voucher_type, voucherNo: row.voucher_no, creation: row.creation },
    row.id,
    {
      outcome: "imported",
      effectKey: row.effect_key,
      productId: row.tenant_product_ref,
      identityId: row.identity_id,
      eventType: row.event_type,
      quantity,
      stockingUnit: unit.stockingUnit,
      compensates,
    },
  );
  if (effectId === null) return findingOf("duplicate_effect_key", { reason: "key_exists" });
  await record("imported", row.effect_key, effectId);
  return { outcome: "imported", effectId };
}

/** The landing status of an identity-grain effect: its active hold, recall over quality (G7-4). */
async function landingStatus(client: PoolClient, identityId: string | null): Promise<string> {
  if (identityId === null) return "sellable";
  const r = await client.query<{ kind: string }>(
    `SELECT kind FROM tracking_holds WHERE tracking_identity_id = $1 AND released_at IS NULL`,
    [identityId],
  );
  const kinds = new Set(r.rows.map((x) => x.kind));
  if (kinds.has("recall_hold")) return "recall_hold";
  if (kinds.has("quality_hold")) return "quality_hold";
  return "sellable";
}

/** Append the `erp_external` effect and its `external` integration record; null when the key exists. */
async function writeEffect(
  client: PoolClient,
  ctx: IngestContext,
  row: Pick<StockImportRowInput, "voucherType" | "voucherNo" | "creation">,
  rowId: string,
  d: Decision,
): Promise<string | null> {
  if (d.identityId !== null) {
    // The safety commands' lock order (sale-effects `lockIdentitiesForKeyShare`).
    await client.query(`SELECT id FROM tracking_identities WHERE id = $1 FOR KEY SHARE`, [d.identityId]);
  }
  const status = await landingStatus(client, d.identityId);
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason,
        occurred_at, received_at, source_system, external_id, created_by, origin, event_type, event_ref_id,
        stock_location_id, inventory_status, tracking_identity_id, compensates_effect_id)
     VALUES ($1, $2, $3, $4, $5::numeric, $6, $7, $8,
             $9::timestamptz, clock_timestamp(), $10, $11, $12, 'erp_external', $13, $14,
             $15, $16, $17, $18)
     ON CONFLICT (tenant_id, source_system, external_id)
       WHERE source_system IS NOT NULL AND external_id IS NOT NULL
       DO NOTHING
     RETURNING id`,
    [
      newId(),
      ctx.tenantId,
      ctx.storeId,
      isNegativeQuantity(d.quantity!) ? "outbound" : "inbound",
      d.quantity,
      d.stockingUnit!,
      d.productId,
      `ERP ${row.voucherType} ${row.voucherNo}`.slice(0, 500),
      row.creation,
      ERP_IMPORT_SOURCE_SYSTEM,
      d.effectKey,
      ctx.actorId,
      d.eventType,
      rowId,
      ctx.primaryLocationId,
      status,
      d.identityId,
      d.compensates ?? null,
    ],
  );
  const effectId = inserted.rows[0]?.id ?? null;
  if (effectId === null) return null;
  await client.query(
    `INSERT INTO inventory_effect_integration (effect_id, tenant_id, state, erp_document_ref, erp_confirmed_at)
     VALUES ($1, $2, 'external', $3, $4::timestamptz)`,
    // {doctype, name} JSON text, as erpnext_posting_status writes it.
    [effectId, ctx.tenantId, JSON.stringify({ doctype: row.voucherType, name: row.voucherNo }), row.creation],
  );
  return effectId;
}

async function recordRow(
  client: PoolClient,
  ctx: IngestContext,
  row: StockImportRowInput,
  rowId: string,
  d: Decision,
  effectId: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO erp_stock_import_rows
       (id, tenant_id, store_id, page_id, erpnext_warehouse_ref, ledger_entry_ref, entry_index,
        voucher_type, voucher_no, voucher_detail_no, erpnext_item_ref, erpnext_batch_ref, creation,
        is_cancelled, actual_qty, stock_uom, outcome, effect_key, tenant_product_ref,
        tracking_identity_id, effect_id, event_type, posting_date, posting_time)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::timestamptz,
             $14, $15::numeric, $16, $17, $18, $19, $20, $21, $22, $23::date, $24::time)`,
    [
      rowId,
      ctx.tenantId,
      ctx.storeId,
      ctx.pageId,
      ctx.erpnextWarehouseRef,
      row.ledgerEntryRef,
      row.entryIndex,
      row.voucherType,
      row.voucherNo,
      row.voucherDetailNo,
      row.erpnextItemRef.name,
      row.erpnextBatchRef?.name ?? null,
      row.creation,
      row.isCancelled,
      row.actualQty,
      row.stockUom,
      d.outcome,
      d.effectKey !== null && d.effectKey.length <= MAX_EFFECT_KEY_LENGTH ? d.effectKey : null,
      d.productId,
      d.identityId,
      effectId,
      d.eventType ?? null,
      row.postingDate,
      row.postingTime,
    ],
  );
}

export async function recordFinding(
  client: PoolClient,
  ctx: Pick<IngestContext, "tenantId" | "storeId" | "pageId" | "erpnextWarehouseRef">,
  rowId: string | null,
  kind: FindingKind | "unmapped_warehouse",
  detail: Record<string, unknown>,
): Promise<void> {
  await client.query(
    `INSERT INTO erp_stock_import_findings (id, tenant_id, store_id, page_id, row_id, erpnext_warehouse_ref, kind, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [newId(), ctx.tenantId, ctx.storeId, ctx.pageId, rowId, ctx.erpnextWarehouseRef, kind, JSON.stringify(detail)],
  );
}
