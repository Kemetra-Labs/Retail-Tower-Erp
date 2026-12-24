/**
 * Sale-effects activation with the Inventory Anchor, and the read-only
 * anchor-vs-Bin comparison (Jira RT-427; RT-289 Q3, Q4, DC-8; decisions
 * 778–787, 977, 980; owner decisions 3, 4 and 6 of 2026-10-21).
 *
 * Both run on the CALLER's client inside one transaction with the tenant's
 * `app.current_tenant` set (RLS); the CLI (`src/cli/inventory-effects.ts`)
 * opens it.
 *
 * Activation (tenant-wide, decision 6), all or nothing:
 *   1. takes the tenant settings key EXCLUSIVE, so it waits for every
 *      in-flight sale / void / return writer (they hold it SHARED) and every
 *      later writer sees the committed flag;
 *   2. refuses (decision 3) unless every live store has an active `stock`
 *      warehouse map and a complete Bin snapshot of THAT warehouse, read after
 *      the store's last posted ERP document, with no posting row still
 *      `pending` / `failed_transient` and no `erpnext.posting.requested`
 *      intent undelivered — so no sale processed before activation can reach
 *      ERPNext after the snapshot without an effect;
 *      A tenant with a books start date (RTV-92) must also have finished its
 *      opening balances, with nothing of the whole tenant still waiting for
 *      ERPNext and no open Transfer from before the start;
 *   3. writes, per store, the next-generation Inventory Anchor from that
 *      snapshot: one line per Bin item that maps to exactly one confirmed
 *      Retail product, the Bin quantity exactly as reported. Its coverage
 *      records the pre-activation movements it absorbs (Q3) and the Bin items
 *      with no Retail product;
 *   4. sets `sale_effects_activated_at` / `_by`. No sale is backfilled (DC-8)
 *      and no movement is written: the anchor is metadata (779).
 *
 * Comparison (decision 4): per store and product, the latest anchor plus every
 * effect recorded since activation, against the latest complete Bin snapshot.
 * It is NOT pending-aware (effects not yet confirmed by ERPNext are listed,
 * not subtracted) — the pending-aware reconciliation is RT-428.
 */
import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";

import { readBooksWait } from "../books-opening";
import { INVENTORY_SETTINGS_LOCK_NAMESPACE } from "./sale-effects";
import { SINCE_ANCHOR, switchDifferenceCtes } from "./settled-by-count";
import { unitsMatchSql } from "./unit-map";

export type ActivationRefusalCode =
  | "already_active"
  | "no_stores"
  | "store_unmapped"
  | "no_snapshot"
  | "snapshot_remapped"
  | "snapshot_stale"
  | "postings_in_flight"
  | "posting_intents_undelivered"
  | "books_opening_unfinished"
  | "transfers_across_start_open";

export interface ActivationRefusal {
  readonly code: ActivationRefusalCode;
  /** The stores that fail the precondition (empty for tenant-wide codes). */
  readonly storeIds: readonly string[];
}

export interface AnchoredStore {
  readonly storeId: string;
  readonly anchorId: string;
  readonly generation: number;
  readonly sourceRunId: string;
  readonly lines: number;
  readonly unmappedBinItems: number;
  readonly absorbedMovements: number;
}

export type ActivationOutcome =
  | { readonly kind: "activated"; readonly activatedAt: string; readonly stores: readonly AnchoredStore[] }
  | { readonly kind: "refused"; readonly refusal: ActivationRefusal };

export interface ActivateSaleEffectsInput {
  readonly tenantId: string;
  /** The operator who activates (a user id; recorded on the flag and anchors). */
  readonly actorId: string;
}

/** A Bin report usable as a snapshot (the RT-177 negative-on-hand rule). */
export const USABLE_REPORT = `(jsonb_typeof(r.summary->'bin_view_report') = 'object'
       AND jsonb_typeof(r.summary->'bin_view_report'->'recordedAt') = 'string'
       AND (r.summary->'bin_view_report'->'complete') IS DISTINCT FROM 'false'::jsonb)`;

/**
 * An intent the posting consumer has not turned into a posting row yet. It is
 * a sub-select of STORE_FACTS_SQL, so it and the `in_flight` posting rows are
 * read from ONE statement snapshot: a consumer that inserts the posting row and
 * then marks the event delivered cannot slip between two separate checks.
 */
const UNDELIVERED_INTENTS_SQL = `
SELECT count(*)::int FROM outbox_events o
 WHERE o.event_type = 'erpnext.posting.requested'
   AND (o.delivery_state IN ('pending', 'claimed', 'failed')
        OR (o.delivery_state = 'dead_lettered'
            AND NOT EXISTS (SELECT 1 FROM erpnext_posting_status p
                             WHERE p.tenant_id = o.tenant_id
                               AND p.source_ref_id::text = o.payload->>'source_ref_id')))`;

/** Per live store: its stock map, primary location and newest usable snapshot. */
export const STORE_FACTS_SQL = `
WITH snap AS (
  SELECT DISTINCT ON (r.store_id) r.store_id, r.id, r.summary->'bin_view_report' AS report
    FROM erpnext_reconciliation_run r
   WHERE r.kind = 'stock' AND ${USABLE_REPORT}
   ORDER BY r.store_id, (r.summary->'bin_view_report'->>'recordedAt')::timestamptz DESC, r.id DESC
)
SELECT s.id AS store_id,
       whm.erpnext_warehouse_ref AS mapped_ref,
       loc.id AS primary_location_id,
       snap.id AS run_id,
       snap.report->>'erpnextWarehouseRef' AS snap_ref,
       (snap.report->>'readAt')::timestamptz AS read_at,
       (snap.report->>'recordedAt')::timestamptz AS recorded_at,
       (SELECT max(COALESCE(p.posted_at, p.updated_at)) FROM erpnext_posting_status p
         WHERE p.store_id = s.id AND p.status = 'posted') AS last_posted_at,
       EXISTS (SELECT 1 FROM erpnext_posting_status p
                WHERE p.store_id = s.id AND p.status IN ('pending', 'failed_transient')) AS in_flight,
       (${UNDELIVERED_INTENTS_SQL}) AS undelivered
  FROM stores s
  LEFT JOIN erpnext_warehouse_map whm
         ON whm.store_id = s.id AND whm.purpose = 'stock' AND whm.retired_at IS NULL
  LEFT JOIN stock_locations loc ON loc.store_id = s.id AND loc.kind = 'primary'
  LEFT JOIN snap ON snap.store_id = s.id
 WHERE s.deleted_at IS NULL
 ORDER BY s.id`;

export interface StoreFactsRow {
  store_id: string;
  mapped_ref: string | null;
  primary_location_id: string;
  run_id: string | null;
  snap_ref: string | null;
  read_at: Date | null;
  recorded_at: Date | null;
  last_posted_at: Date | null;
  in_flight: boolean;
  /** Tenant-wide; read in the same statement (one snapshot) as `in_flight`. */
  undelivered: number;
}

function refused(code: ActivationRefusalCode, storeIds: readonly string[] = []): ActivationOutcome {
  return { kind: "refused", refusal: { code, storeIds } };
}

/**
 * The first failing store precondition, in decision-3 order, or null. Shared
 * with the per-identity anchor (RT-453), which is taken under the same rules.
 */
export function storePreconditionRefusal(stores: readonly StoreFactsRow[]): ActivationRefusal | null {
  if (stores.length === 0) return { code: "no_stores", storeIds: [] };
  const failing = (test: (s: StoreFactsRow) => boolean): string[] => stores.filter(test).map((s) => s.store_id);
  const checks: Array<[ActivationRefusalCode, (s: StoreFactsRow) => boolean]> = [
    ["store_unmapped", (s) => s.mapped_ref === null],
    ["no_snapshot", (s) => s.run_id === null],
    ["snapshot_remapped", (s) => s.snap_ref !== s.mapped_ref],
    ["postings_in_flight", (s) => s.in_flight],
    ["snapshot_stale", (s) => s.last_posted_at !== null && s.read_at! <= s.last_posted_at],
  ];
  for (const [code, test] of checks) {
    const ids = failing(test);
    if (ids.length > 0) return { code, storeIds: ids };
  }
  return stores[0]!.undelivered > 0 ? { code: "posting_intents_undelivered", storeIds: [] } : null;
}

/** The first failing precondition, in decision-3 order, or null. */
function preconditionRefusal(stores: readonly StoreFactsRow[]): ActivationOutcome | null {
  const refusal = storePreconditionRefusal(stores);
  return refusal === null ? null : refused(refusal.code, refusal.storeIds);
}

/**
 * RTV-92: a tenant with a books start date switches sale effects on only after its opening has posted and its whole queue
 * is empty: a row without a store, such as a supplier payment, counts here, unlike in the store preconditions. A Transfer
 * dispatched before the start must be finished too: a count taken before its goods arrive would leave ERPNext short.
 */
async function booksOpeningRefusal(client: Pick<PoolClient, "query">, tenantId: string): Promise<ActivationRefusalCode | null> {
  const wait = await readBooksWait(client, tenantId);
  if (wait === null) return null;
  if (wait.waiting) return "books_opening_unfinished";
  const r = await client.query<{ in_flight: boolean; across: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM erpnext_posting_status
                     WHERE tenant_id = $1::uuid AND status IN ('pending', 'failed_transient')) AS in_flight,
            EXISTS (SELECT 1 FROM shipment_transfers t
                      JOIN transfer_postings d ON d.transfer_id = t.id AND d.receipt_id IS NULL
                     WHERE t.tenant_id = $1::uuid AND t.state IN ('in_transit', 'partially_received')
                       AND d.business_date < $2::date) AS across`,
    [tenantId, wait.startDate],
  );
  if (r.rows[0]!.in_flight) return "postings_in_flight";
  return r.rows[0]!.across ? "transfers_across_start_open" : null;
}

/**
 * Take the tenant settings key EXCLUSIVE (waits for every in-flight effect
 * writer, which holds it SHARED) and read whether sale effects are ON.
 */
async function lockSettingsAndReadActive(client: Pick<PoolClient, "query">, tenantId: string): Promise<boolean> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2::text, 0))`, [
    INVENTORY_SETTINGS_LOCK_NAMESPACE,
    tenantId,
  ]);
  const current = await client.query<{ active: boolean }>(
    `SELECT sale_effects_activated_at IS NOT NULL AS active FROM tenant_inventory_settings
      WHERE tenant_id = $1 FOR UPDATE`,
    [tenantId],
  );
  return current.rows[0]?.active === true;
}

/**
 * Activate sale effects for the tenant (see the file header). On refusal
 * nothing is written; the caller should still roll back.
 */
export async function activateSaleEffects(
  client: Pick<PoolClient, "query">,
  input: ActivateSaleEffectsInput,
): Promise<ActivationOutcome> {
  if (await lockSettingsAndReadActive(client, input.tenantId)) return refused("already_active");
  const opening = await booksOpeningRefusal(client, input.tenantId);
  if (opening !== null) return refused(opening);

  const stores = (await client.query<StoreFactsRow>(STORE_FACTS_SQL)).rows;
  const refusal = preconditionRefusal(stores);
  if (refusal !== null) return refusal;

  // Only the reported string comes from this JS Date (millisecond precision). The stored cut
  // is the database transaction timestamp itself (below): a JS Date truncates to the
  // millisecond, which let an effect committed just before activation count again (RT-1447).
  const now = (await client.query<{ now: Date }>(`SELECT now() AS now`)).rows[0]!.now;
  const anchored: AnchoredStore[] = [];
  // sequential: anchors are written on the activation transaction's one pg client (it runs its queries one at a time).
  for (const store of stores) anchored.push(await writeAnchor(client, input, store));
  await client.query(
    `INSERT INTO tenant_inventory_settings
       (tenant_id, updated_by, sale_effects_activated_at, sale_effects_activated_by)
     VALUES ($1, $2, transaction_timestamp(), $2)
     ON CONFLICT (tenant_id) DO UPDATE
       SET sale_effects_activated_at = EXCLUDED.sale_effects_activated_at,
           sale_effects_activated_by = EXCLUDED.sale_effects_activated_by,
           updated_by = EXCLUDED.updated_by`,
    [input.tenantId, input.actorId],
  );
  return { kind: "activated", activatedAt: now.toISOString(), stores: anchored };
}

export type StoreAnchorRefusalCode =
  | Exclude<ActivationRefusalCode, "already_active" | "no_stores" | "books_opening_unfinished" | "transfers_across_start_open">
  | "not_active"
  | "store_not_found"
  | "already_anchored"
  | "store_has_movements";

export interface StoreAnchorRefusal {
  readonly code: StoreAnchorRefusalCode;
  /** The store, or empty for tenant-wide codes. */
  readonly storeIds: readonly string[];
}

export type StoreAnchorOutcome =
  | { readonly kind: "anchored"; readonly anchoredAt: string; readonly store: AnchoredStore }
  | { readonly kind: "refused"; readonly refusal: StoreAnchorRefusal };

export interface AnchorStoreInput extends ActivateSaleEffectsInput {
  readonly storeId: string;
}

/**
 * RT-1649: anchor ONE store of a tenant whose sale effects are already ON — a
 * store created (or first mapped) after activation, which `activateSaleEffects`
 * can no longer reach (it refuses `already_active`). Without an anchor the
 * store gets no ERP stock import run and blocks the Count Cut.
 *
 * Same lock and the same decision-3 store preconditions as activation, on that
 * store alone, plus:
 *   - the tenant must be active (`not_active` otherwise: use `activate`);
 *   - the store has no anchor yet (`already_anchored`);
 *   - the store has NO stock movement (`store_has_movements`). SINCE_ANCHOR
 *     counts every sale / void / return effect of a store whatever its time,
 *     because activation anchors every store before the first effect. A store
 *     anchored late keeps that rule only if it has none yet; a store that
 *     already moved needs an owner decision, not this command.
 * Writes one generation-1 anchor (`writeAnchor`), nothing else. On refusal
 * nothing is written; the caller should still roll back.
 */
export async function anchorStoreAfterActivation(
  client: Pick<PoolClient, "query">,
  input: AnchorStoreInput,
): Promise<StoreAnchorOutcome> {
  const refuse = (code: StoreAnchorRefusalCode, storeIds: readonly string[] = [input.storeId]): StoreAnchorOutcome => ({
    kind: "refused",
    refusal: { code, storeIds },
  });
  if (!(await lockSettingsAndReadActive(client, input.tenantId))) return refuse("not_active", []);

  const store = (await client.query<StoreFactsRow>(STORE_FACTS_SQL)).rows.find((s) => s.store_id === input.storeId);
  if (store === undefined) return refuse("store_not_found");
  const state = await client.query<{ anchored: boolean; moved: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM inventory_anchors WHERE store_id = $1) AS anchored,
            EXISTS (SELECT 1 FROM stock_movements WHERE store_id = $1) AS moved`,
    [input.storeId],
  );
  if (state.rows[0]!.anchored) return refuse("already_anchored");
  if (state.rows[0]!.moved) return refuse("store_has_movements");
  const refusal = storePreconditionRefusal([store]);
  if (refusal !== null) return { kind: "refused", refusal: refusal as StoreAnchorRefusal };

  const now = (await client.query<{ now: Date }>(`SELECT now() AS now`)).rows[0]!.now;
  const anchored = await writeAnchor(client, input, store);
  return { kind: "anchored", anchoredAt: now.toISOString(), store: anchored };
}

/** What a store's anchor covers (781): the absorbed movements and the snapshot's Items. */
interface AnchorCoverage {
  readonly absorbedMovements: number;
  readonly lastReceivedAt: string | null;
  readonly binEntries: number;
  readonly mappedItems: number;
  readonly generation: number;
}

/** Read the coverage and the next generation of one store's anchor. */
async function readAnchorCoverage(client: Pick<PoolClient, "query">, store: StoreFactsRow): Promise<AnchorCoverage> {
  const r = await client.query<{ n: number; last_received_at: Date | null; entries: number; mapped: number; g: number }>(
    `${SNAPSHOT_ITEMS_CTE}
     SELECT (SELECT count(*)::int FROM stock_movements WHERE store_id = $2) AS n,
            (SELECT max(received_at) FROM stock_movements WHERE store_id = $2) AS last_received_at,
            (SELECT count(*)::int FROM entries) AS entries,
            (SELECT count(*)::int FROM mapped) AS mapped,
            (SELECT COALESCE(max(generation), 0) + 1 FROM inventory_anchors WHERE store_id = $2) AS g`,
    [store.run_id, store.store_id],
  );
  const row = r.rows[0]!;
  return {
    absorbedMovements: row.n,
    lastReceivedAt: row.last_received_at?.toISOString() ?? null,
    binEntries: row.entries,
    mappedItems: row.mapped,
    generation: row.g,
  };
}

/** One store's next-generation anchor and its lines, from its snapshot. */
async function writeAnchor(
  client: Pick<PoolClient, "query">,
  input: ActivateSaleEffectsInput,
  store: StoreFactsRow,
): Promise<AnchoredStore> {
  const c = await readAnchorCoverage(client, store);
  const anchorId = randomUUID();
  const coverage = {
    preActivationMovements: { count: c.absorbedMovements, lastReceivedAt: c.lastReceivedAt },
    binEntries: c.binEntries,
    unmappedBinItems: c.binEntries - c.mappedItems,
  };
  await client.query(
    `INSERT INTO inventory_anchors
       (id, tenant_id, store_id, stock_location_id, inventory_status, generation, source_run_id,
        snapshot_read_at, snapshot_recorded_at, erpnext_warehouse_ref, activated_at, coverage, created_by)
     VALUES ($1, $2, $3, $4, 'sellable', $5, $6, $7, $8, $9, transaction_timestamp(), $10::jsonb, $11)`,
    [
      anchorId,
      input.tenantId,
      store.store_id,
      store.primary_location_id,
      c.generation,
      store.run_id,
      store.read_at,
      store.recorded_at,
      store.snap_ref,
      JSON.stringify(coverage),
      input.actorId,
    ],
  );
  await client.query(
    `${SNAPSHOT_ITEMS_CTE}
     INSERT INTO inventory_anchor_lines
       (id, anchor_id, tenant_id, tenant_product_ref, quantity, erp_stock_uom, erpnext_item_ref)
     SELECT gen_random_uuid(), $2, $3, mapped.product, mapped.quantity, mapped.uom, mapped.item
       FROM mapped`,
    [store.run_id, anchorId, input.tenantId],
  );
  return {
    storeId: store.store_id,
    anchorId,
    generation: c.generation,
    sourceRunId: store.run_id!,
    lines: c.mappedItems,
    unmappedBinItems: c.binEntries - c.mappedItems,
    absorbedMovements: c.absorbedMovements,
  };
}

/**
 * `entries`: the snapshot's Bin entries of run $1 (first entry per Item);
 * `mapped`: those whose Item maps to exactly one confirmed, active Retail
 * product (an ambiguous or unmapped Item has no operational position), carries
 * a stock UOM and whose quantity fits `inventory_anchor_lines.quantity`
 * (NUMERIC(21,6)) exactly. An entry that would be rounded is left out of the
 * anchor, like an effect line that cannot be written exactly, and counts as
 * unmapped in the coverage.
 */
const SNAPSHOT_ITEMS_CTE = `
WITH entries AS (
  SELECT DISTINCT ON (item) item, quantity, uom FROM (
    SELECT COALESCE(e.value->'erpnextItemRef'->>'name', e.value->>'erpnextItemRef') AS item,
           (e.value->>'quantity')::numeric AS quantity, e.value->>'stockUom' AS uom, e.ordinality
      FROM erpnext_reconciliation_run r,
           jsonb_array_elements(r.summary->'bin_view_report'->'entries') WITH ORDINALITY AS e(value, ordinality)
     WHERE r.id = $1) x
   ORDER BY item, ordinality
),
mapped AS (
  SELECT e.item, e.quantity, e.uom, min(m.tenant_product_id::text)::uuid AS product
    FROM entries e
    JOIN erpnext_item_map m
      ON m.erpnext_item_ref = e.item AND m.state = 'confirmed' AND m.retired_at IS NULL
   WHERE e.uom IS NOT NULL AND e.quantity = round(e.quantity, 6)
   GROUP BY e.item, e.quantity, e.uom
  HAVING count(*) = 1
)`;

// ---------------------------------------------------------------------------
// Read-only comparison (decision 4)
// ---------------------------------------------------------------------------

export interface AnchorComparisonRow {
  readonly storeId: string;
  readonly tenantProductRef: string;
  readonly anchorGeneration: number;
  /** The anchor's Bin quantity (0 when the product had no Bin entry). */
  readonly anchorQuantity: string;
  /** Every effect recorded at the store since activation. */
  readonly effectsSinceAnchor: string;
  /** Of those, the ones ERPNext has not confirmed yet (listed, not subtracted). */
  readonly unconfirmedEffects: string;
  /** Anchor plus effects; on hand once a count settled the product (RTV-40). */
  readonly expectedQuantity: string;
  /** The latest complete Bin snapshot's quantity; null when it has no entry. */
  readonly latestBinQuantity: string | null;
  readonly latestSnapshotRecordedAt: string | null;
  /** latestBin − expected; null without a Bin entry. */
  readonly difference: string | null;
  /** The effects' unit does not match the ERP stock UOM (`unitsMatch`; M-6: a finding, not a divergence). */
  readonly uomMismatch: boolean;
}

/**
 * `snap`: each store's latest complete Bin snapshot; `unique_map`: Items that
 * map to exactly one confirmed product (the anchor's rule: an ambiguous Item is
 * attributed to none); `bin`: the snapshot's first entry per such Item, as
 * SNAPSHOT_ITEMS_CTE keeps for the anchor. CTE bodies only (no WITH).
 */
export const LATEST_BIN_CTES = `
snap AS (
  SELECT DISTINCT ON (r.store_id) r.store_id, r.id,
         (r.summary->'bin_view_report'->>'recordedAt')::timestamptz AS recorded_at,
         (r.summary->'bin_view_report'->>'readAt')::timestamptz AS read_at,
         r.summary->'bin_view_report'->'unitMap' AS unit_map
    FROM erpnext_reconciliation_run r
   WHERE r.kind = 'stock' AND ${USABLE_REPORT}
   ORDER BY r.store_id, (r.summary->'bin_view_report'->>'recordedAt')::timestamptz DESC, r.id DESC
),
unique_map AS (
  SELECT m.erpnext_item_ref AS item, min(m.tenant_product_id::text)::uuid AS product
    FROM erpnext_item_map m
   WHERE m.state = 'confirmed' AND m.retired_at IS NULL
   GROUP BY m.erpnext_item_ref
  HAVING count(*) = 1
),
bin AS (
  SELECT DISTINCT ON (snap.store_id, um.item) snap.store_id, snap.recorded_at, snap.read_at, snap.unit_map, um.product,
         (e.value->>'quantity')::numeric AS quantity, e.value->>'stockUom' AS uom
    FROM snap
    JOIN erpnext_reconciliation_run r ON r.id = snap.id
    CROSS JOIN LATERAL jsonb_array_elements(r.summary->'bin_view_report'->'entries')
         WITH ORDINALITY AS e(value, ordinality)
    JOIN unique_map um
      ON um.item = COALESCE(e.value->'erpnextItemRef'->>'name', e.value->>'erpnextItemRef')
   ORDER BY snap.store_id, um.item, e.ordinality
)`;

const COMPARISON_SQL = `
WITH anchor AS (
  SELECT DISTINCT ON (a.store_id) a.id, a.store_id, a.generation, a.activated_at
    FROM inventory_anchors a ORDER BY a.store_id, a.generation DESC
),
${LATEST_BIN_CTES},
moves AS (
  SELECT anchor.store_id, mv.tenant_product_ref AS product,
         sum(mv.quantity) AS total,
         sum(mv.quantity) FILTER (WHERE i.state IS DISTINCT FROM 'confirmed'
                                    AND i.state IS DISTINCT FROM 'erp_neutral'
                                    -- RT-1424: ERP book already holds it (named absorbing document).
                                    AND i.state IS DISTINCT FROM 'erp_absorbed') AS unconfirmed,
         min(mv.stocking_unit) AS unit
    FROM anchor
    -- SINCE_ANCHOR: every sale / void / return effect, other movements from the watermark.
    JOIN stock_movements mv ON mv.store_id = anchor.store_id AND ${SINCE_ANCHOR}
    LEFT JOIN inventory_effect_integration i ON i.effect_id = mv.id
   WHERE mv.tenant_product_ref IS NOT NULL
   GROUP BY anchor.store_id, mv.tenant_product_ref
),
${switchDifferenceCtes("NULL::uuid[]")},
keys AS (
  SELECT anchor.store_id, l.tenant_product_ref AS product FROM anchor
    JOIN inventory_anchor_lines l ON l.anchor_id = anchor.id
  UNION SELECT store_id, product FROM moves
  UNION SELECT store_id, product FROM bin
)
SELECT k.store_id, k.product AS tenant_product_ref, anchor.generation,
       COALESCE(l.quantity, 0)::text AS anchor_quantity,
       COALESCE(moves.total, 0)::text AS effects_since_anchor,
       COALESCE(moves.unconfirmed, 0)::text AS unconfirmed_effects,
       (COALESCE(l.quantity, 0) + COALESCE(moves.total, 0) + COALESCE(by_count.difference, 0))::text AS expected_quantity,
       bin.quantity::text AS latest_bin_quantity,
       bin.recorded_at AS latest_snapshot_recorded_at,
       (bin.quantity - COALESCE(l.quantity, 0) - COALESCE(moves.total, 0) - COALESCE(by_count.difference, 0))::text AS difference,
       COALESCE(moves.unit IS NOT NULL AND COALESCE(bin.uom, l.erp_stock_uom) IS NOT NULL
                AND NOT ${unitsMatchSql("moves.unit", "COALESCE(bin.uom, l.erp_stock_uom)", "snap.unit_map")}, false) AS uom_mismatch
  FROM keys k
  JOIN anchor ON anchor.store_id = k.store_id
  LEFT JOIN inventory_anchor_lines l ON l.anchor_id = anchor.id AND l.tenant_product_ref = k.product
  LEFT JOIN moves ON moves.store_id = k.store_id AND moves.product = k.product
  LEFT JOIN bin ON bin.store_id = k.store_id AND bin.product = k.product
  LEFT JOIN snap ON snap.store_id = k.store_id
  -- RTV-40: once a count settled the product, on hand is what ERPNext is expected to hold.
  LEFT JOIN (SELECT d.* FROM differs d JOIN settled USING (store_id, product)) by_count
         ON by_count.store_id = k.store_id AND by_count.product = k.product
 ORDER BY k.store_id, k.product`;

interface ComparisonDbRow {
  store_id: string;
  tenant_product_ref: string;
  generation: number;
  anchor_quantity: string;
  effects_since_anchor: string;
  unconfirmed_effects: string;
  expected_quantity: string;
  latest_bin_quantity: string | null;
  latest_snapshot_recorded_at: Date | null;
  difference: string | null;
  uom_mismatch: boolean;
}

/** The read-only anchor-plus-effects vs latest-Bin comparison of every anchored store. */
export async function compareAnchorsToBin(client: Pick<PoolClient, "query">): Promise<AnchorComparisonRow[]> {
  const r = await client.query<ComparisonDbRow>(COMPARISON_SQL);
  return r.rows.map((row) => ({
    storeId: row.store_id,
    tenantProductRef: row.tenant_product_ref,
    anchorGeneration: row.generation,
    anchorQuantity: row.anchor_quantity,
    effectsSinceAnchor: row.effects_since_anchor,
    unconfirmedEffects: row.unconfirmed_effects,
    expectedQuantity: row.expected_quantity,
    latestBinQuantity: row.latest_bin_quantity,
    latestSnapshotRecordedAt: row.latest_snapshot_recorded_at?.toISOString() ?? null,
    difference: row.difference,
    uomMismatch: row.uom_mismatch,
  }));
}
