/**
 * posting-work-item.projection.ts — the 012 work-item WIRE SHAPE (PULL side).
 *
 * The DP2 posting pipeline resolves item/warehouse identity at TWO moments,
 * deliberately split (the 012 contract's idempotent-replay obligation forbids a
 * write side-effect on the GET feed):
 *
 *   1. ELIGIBILITY — at row CREATION. Owned by the worker
 *      `PostingRequestedConsumer.resolveEligibility` (apps/worker): it joins each
 *      line → a CONFIRMED `erpnext_item_map` + the store → `erpnext_warehouse_map`
 *      and inserts a `pending` (resolvable) or `permanently_rejected` row BEFORE
 *      the work-item is offered (rider R2). That logic lives THERE, not here — the
 *      worker cannot import api code, and only one live copy must exist.
 *
 *   2. WIRE ASSEMBLY — at PULL (this file, `buildWorkItem()`). A pure read: it
 *      re-joins an already-`pending` row's sale + frozen lines and takes each
 *      line's `erpnextItemRef` from the row's FROZEN resolution
 *      (`erpnext_posting_resolution`, RT-330) when it has one, else from the
 *      live confirmed item-map (pre-0037 rows only). NO status mutation →
 *      re-pulling the same cursor yields the same logical set (012 idempotent
 *      replay).
 *
 * All queries run under the caller's tenant GUC (the caller wraps in
 * `runWithTenantContext`); RLS does the tenant scoping.
 */
import type { PoolClient } from "pg";

import { loadTransferLeg, transferDispatchBody, transferReceiveBody } from "../../inventory";
import { SaleTendersNotVisibleError } from "../sales";
import type { OpeningWorkItem } from "../books-cutover/opening-work-item";
import type { PurchaseFeedPort, PurchasePostingKind } from "./purchase-posting.port";
import { loadReturnPromotionShares } from "./return-promotion-shares";
import { SaleResponsibilitiesNotVisibleError } from "../sales";

// RT-77: shared with the sale read path; re-exported for existing importers.
export { SaleTendersNotVisibleError } from "../sales";

/**
 * RT-330: a row names a frozen resolution version that does not cover every
 * one of its sale lines. Every writer inserts all lines in one statement, so
 * this is an invariant breach: the build fails loudly rather than omit the row
 * and let the cursor pass it (the RT-316 strand). Since RT-1325 the feed
 * re-offers that row under the retry budget instead of failing the whole pull.
 */
export class PostingResolutionIncompleteError extends Error {
  constructor(workItemRef: string, version: number) {
    super(
      `posting ${workItemRef}: resolution v${version} does not cover every sale line`,
    );
    this.name = "PostingResolutionIncompleteError";
  }
}

/**
 * RT-451 S6: a frozen tracked (`batch`) line that cannot be posted: it has no
 * frozen ERPNext Batch, or its intent is held (G7-9 row 3). The feed filters
 * such rows out before the build (`pullPostings`), so reaching this is an
 * invariant breach. The build fails rather than offer a batch Item without
 * its Batch; the feed then re-offers the row under the retry budget and
 * dead-letters it visibly, never posting it.
 */
export class TrackedLineNotPostableError extends Error {
  constructor(workItemRef: string, version: number) {
    super(`posting ${workItemRef}: resolution v${version} has a tracked line that is held or has no ERPNext Batch`);
    this.name = "TrackedLineNotPostableError";
  }
}

// ---------------------------------------------------------------------------
// Wire shape — the 012 PostingWorkItem (subset 015 populates in the interim mode)
// ---------------------------------------------------------------------------

/** A 012 SaleLine projection line. */
export interface WorkItemLine {
  /** RT-73: stable line identity (= sale_lines.id); return lines point at it (RT-14 D6). */
  readonly lineRef: string;
  readonly lineName: string;
  readonly unitPrice: string;
  readonly currencyCode: string;
  readonly quantity: string;
  readonly lineAmount: string;
  readonly taxAmount: string | null;
  readonly unit: string;
  /**
   * The DP2-resolved ERPNext Item identity (required on every OFFERED line). The 012
   * `ErpnextItemRef` is an OBJECT `{ doctype: "Item", name }` (generic doctype+name addressing,
   * O-6), NOT a bare string — `name` is the Item code. (Issue #506: this previously emitted the
   * raw `erpnext_item_ref` string, which a conforming consumer cannot parse.)
   */
  readonly erpnextItemRef: { readonly doctype: "Item"; readonly name: string };
  readonly tenantProductRef: string | null;
  /**
   * RT-451 S6 (posting-feed.yaml 1.10.0-draft, G7-11): the ERPNext Batch frozen
   * with the resolution; null on an untracked line. OMITTED unless tracked
   * selling is in effect for the tenant (the contract's per-tenant flag), and
   * on a line whose tracking was not frozen (a version written before 0095) or
   * that has no identity although its product is batch- or serial-profiled (a
   * line captured while tracked selling was off).
   */
  readonly erpnextBatchRef?: { readonly doctype: "Batch"; readonly name: string } | null;
  /** RT-451 S6: the frozen Tracking Profile mode, `none` or `batch` (never `serial`); omitted with `erpnextBatchRef`. */
  readonly trackingMode?: "none" | "batch";
}

/** RT-73: one returned line, a non-negative magnitude priced by Backend-Core. */
export interface ReturnWorkLine {
  readonly lineRef: string;
  readonly quantity: string;
  readonly lineAmount: string;
  readonly taxAmount: string | null;
  /**
   * posting-feed 1.13.0-draft (spec 048 §9, OD-11 option A): the part of the offer clawback this returned
   * line carries, a non-negative magnitude the Connector takes off the credit-note rate. Omitted when 0.
   */
  readonly promotionClawbackAmount?: string;
  /**
   * posting-feed 1.13.0-draft (OD-11 Hybrid): the discount of an EARLIER clawback this returned reward unit
   * gives back, posted as a non-stock give-back row. Omitted when 0.
   */
  readonly promotionGiveBackAmount?: string;
}

/**
 * RT-86: a `return` whose recorded refund tenders are not visible to the feed. Capture always
 * stores >= 1 (RT-73), so this is a visibility fault (e.g. an RLS policy mismatch), not data.
 * Thrown rather than omitting the item, so the return is neither offered without its tenders nor
 * skipped past (Codex P1/P2, PR #652). Since RT-1325 the feed re-offers that one row under the
 * retry budget instead of failing the whole pull.
 */
export class ReturnTendersNotVisibleError extends Error {
  constructor(returnId: string) {
    super(`return ${returnId} has no visible refund tenders; refusing to offer it without them (RT-86)`);
    this.name = "ReturnTendersNotVisibleError";
  }
}

/**
 * RT-77: one way the sale was paid (RT-10 D1/D2), net of change, a non-negative magnitude.
 * RT-1114 (RT-1098 decision 4A): `voucher` is a tender too, carrying its `redemptionId`.
 */
export interface SaleWorkTender {
  readonly method: "cash" | "card_external" | "voucher";
  readonly amount: string;
  /** card_external only — the card terminal's short reference. */
  readonly reference?: string;
  /** RT-360: the tender line's identity; omitted for a legacy tender. */
  readonly tenderRef?: string;
  /** RT-360: the tender's 1-based apply order; omitted for a legacy tender. */
  readonly sequence?: number;
  /** RT-1114: `voucher` only — the redemption that paid it (V-A `redemption_id`). */
  readonly redemptionId?: string;
}

/**
 * RT-418 (posting-feed.yaml 1.8.0 `SaleResponsibility`): one payer's share,
 * keyed by the payer's ERPNext Customer link instead of the Backend-Core
 * payer id. `payerExternalRef` null (or blank) is an unmapped payer: the
 * Connector fails closed, never the store Customer.
 */
export interface SaleWorkResponsibility {
  readonly payerExternalRef: string | null;
  readonly amount: string;
  readonly sequence: number;
}

/** RT-86: one recorded payout of a return (RT-14 D3, cash only), a non-negative magnitude. */
export interface RefundWorkTender {
  readonly method: "cash";
  readonly amount: string;
}

/**
 * The 012 ReversalRef — present only on a `reversal` work-item. Carries the
 * ORIGINAL sale's provenance so the connector locates the document to reverse
 * (O-4), the reversal kind, and (RT-63) the reversal's OWN server time and
 * business date. A legacy refund has no persisted business date (RT-63 P2),
 * so `businessDate` is omitted for it; `returnLines` and (RT-86)
 * `refundTenders` are present only for a return (RT-14 D1 / D3).
 */
export interface ReversalRef {
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly reversalKind: "void" | "refund" | "return";
  readonly recordedAt: string;
  readonly businessDate?: string;
  readonly returnLines?: readonly ReturnWorkLine[];
  readonly refundTenders?: readonly RefundWorkTender[];
}

/** A 012 PostingWorkItem (sale_post; a reversal additionally carries reversalOf). */
export interface PostingWorkItem {
  readonly workItemRef: string;
  readonly kind: "sale_post" | "reversal";
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  readonly businessDate: string;
  /** Present only when kind=reversal (the original sale''s provenance, O-4). */
  readonly reversalOf: ReversalRef | null;
  readonly sale: {
    readonly saleRef: string;
    readonly storeId: string;
    readonly currencyCode: string;
    readonly posTotal: string;
    readonly occurredAt: string;
    readonly businessDate: string;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly lines: readonly WorkItemLine[];
    /**
     * RT-77: the ORIGINAL sale's recorded tenders on every item — a sale_post settles with them
     * and a void mirrors them (RT-10 D6); a return pays `reversalOf.refundTenders` instead.
     * OMITTED for a tender-unknown sale (posted unpaid, RT-10 D8): the contract treats absent
     * and empty alike, and omitting keeps every pre-RT-77 work item byte-identical for a
     * Connector that predates settlement (posting-feed.yaml ROLLOUT ORDER).
     */
    readonly tenders?: readonly SaleWorkTender[];
    /**
     * RT-418: the sale's payer responsibility lines. OMITTED for a sale
     * without them (every pre-RT-418 work item is byte-identical). Each
     * `payerExternalRef` is frozen with the resolution version; it is not part
     * of `payloadHash`, which covers the captured `payerRef` values.
     */
    readonly responsibilities?: readonly SaleWorkResponsibility[];
    /**
     * RT-332: the ERP warehouse frozen with the intent's resolution. OMITTED for
     * a row without a frozen resolution (pre-0037); the connector then keeps its
     * local warehouse configuration.
     */
    readonly warehouseRef?: { readonly doctype: "Warehouse"; readonly name: string };
  };
  readonly itemCursor: string;
  /**
   * RT-332: the frozen resolution version this work item was built from. Echo it
   * on the outcome ack; OMITTED for a row without a frozen resolution.
   */
  readonly resolutionVersion?: number;
}

/**
 * Build the 012 wire work-item for one ALREADY-`pending` status row (pull-time,
 * read-only). Re-joins the sale + frozen lines + confirmed item-map to populate
 * each line's `erpnextItemRef`. Money is emitted as the exact-decimal strings the
 * DB holds (no float, §III). Returns null if the row's sale/lines are not found
 * under the current tenant (defensive; the feed filters those out).
 */
export async function buildWorkItem(
  client: PoolClient,
  row: {
    readonly id: string;
    readonly kind: "sale_post" | "reversal";
    readonly saleId: string;
    readonly sourceRefId: string;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly payloadHash: string;
    readonly sequence: string;
    /** RT-330: the frozen resolution version to read; null/absent = live map join. */
    readonly currentResolutionVersion?: number | null;
  },
  /**
   * RT-451 S6: emit the frozen `trackingMode` / `erpnextBatchRef` on each line.
   * True only while tracked selling is in effect for the tenant (the
   * posting-feed.yaml per-tenant flag); absent or false keeps every line
   * byte-identical to the feed before S6.
   */
  emitTracking = false,
): Promise<PostingWorkItem | null> {
  const sale = await client.query<{
    id: string;
    store_id: string;
    currency_code: string;
    pos_total: string;
    occurred_at: Date;
    business_date: string;
    source_system: string;
    external_id: string;
    tender_count: number;
    responsibility_count: number;
  }>(
    `SELECT id, store_id, currency_code, pos_total::text AS pos_total,
            occurred_at, business_date::text AS business_date,
            source_system, external_id, tender_count, responsibility_count
       FROM sales WHERE id = $1`,
    [row.saleId],
  );
  const s = sale.rows[0];
  if (!s) return null;

  // RT-330: a row with a frozen resolution reads ONLY that version, so a later
  // retire / re-point of the item map can neither omit nor retarget it.
  const frozenVersion = row.currentResolutionVersion ?? null;
  const lines = await client.query<{
    line_ref: string;
    line_name: string;
    unit_price: string;
    currency_code: string;
    quantity: string;
    line_amount: string;
    tax_amount: string | null;
    unit: string;
    erpnext_item_ref: string | null;
    tenant_product_ref: string | null;
    warehouse_ref: string | null;
    tracking_mode: string | null;
    tracking_identity_id: string | null;
    erpnext_batch_ref: string | null;
    erp_hold_cause: string | null;
  }>(
    `SELECT sl.id::text AS line_ref, sl.line_name,
            sl.unit_price::text AS unit_price, sl.currency_code,
            sl.quantity::text AS quantity, sl.line_amount::text AS line_amount,
            sl.tax_amount::text AS tax_amount, sl.unit,
            COALESCE(r.erpnext_item_ref, m.erpnext_item_ref) AS erpnext_item_ref,
            sl.tenant_product_ref::text AS tenant_product_ref,
            r.warehouse_ref,
            r.tracking_mode, r.tracking_identity_id::text AS tracking_identity_id,
            r.erpnext_batch_ref, r.erp_hold_cause
       FROM sale_lines sl
       LEFT JOIN erpnext_posting_resolution r
         ON $2::int IS NOT NULL
        AND r.intent_id = $3::uuid
        AND r.resolution_version = $2::int
        AND r.sale_line_id = sl.id
       LEFT JOIN erpnext_item_map m
         ON $2::int IS NULL
        AND m.tenant_product_id = sl.tenant_product_ref
        AND m.state = 'confirmed'
        AND m.retired_at IS NULL
      WHERE sl.sale_id = $1
      ORDER BY sl.id`,
    [row.saleId, frozenVersion, row.id],
  );

  // A FROZEN row (RT-330) always resolves every line; a gap is an invariant
  // breach and fails this build loudly rather than stranding the row (the feed
  // then re-offers it under the retry budget, RT-1325).
  //
  // A pre-0037 row WITHOUT a frozen resolution keeps the live join. If its item
  // map was retired since creation, a line's `erpnext_item_ref` is NULL; we MUST
  // NOT ship an empty `erpnextItemRef` (012 O-1), so the work-item is omitted
  // (the service's `if (item)` filter). Such a row is the RT-316 strand; the
  // 0037 backfill froze every row that still resolved, and every writer since
  // freezes at creation or repair, so only rows unresolvable at backfill remain.
  const wireLines: WorkItemLine[] = [];
  for (const l of lines.rows) {
    if (l.erpnext_item_ref === null || l.erpnext_item_ref.length === 0) {
      if (frozenVersion !== null) {
        throw new PostingResolutionIncompleteError(row.id, frozenVersion);
      }
      return null; // pre-0037 row, stale/retired map → omit rather than ship "".
    }
    wireLines.push({
      lineRef: l.line_ref,
      lineName: l.line_name,
      unitPrice: l.unit_price,
      currencyCode: l.currency_code,
      quantity: l.quantity,
      lineAmount: l.line_amount,
      taxAmount: l.tax_amount,
      unit: l.unit,
      // 012 ErpnextItemRef object shape (issue #506) — doctype fixed to "Item", name = Item code.
      erpnextItemRef: { doctype: "Item", name: l.erpnext_item_ref },
      tenantProductRef: l.tenant_product_ref,
      ...lineTracking(l, { workItemRef: row.id, version: frozenVersion, emit: emitTracking }),
    });
  }

  // For a reversal, carry the ORIGINAL sale's provenance (so the connector
  // locates the document to reverse, O-4), the kind — derived from which
  // terminal table holds `source_ref_id` — and the reversal's own immutable
  // time / business date (RT-63). The reversal posts a NEW reversing document;
  // the original sale_post row is never touched (§IX). A reversal whose
  // terminal row cannot be classified is omitted (defensive — should not
  // happen, the consumer only inserts for real events).
  let reversalOf: ReversalRef | null = null;
  if (row.kind === "reversal") {
    reversalOf = await buildReversalRef(client, row.sourceRefId, s);
    if (!reversalOf) return null;
  }

  const tenders = await loadSaleTenders(client, s.id, s.tender_count);
  const responsibilities = await loadSaleResponsibilities(client, {
    saleId: s.id,
    expected: s.responsibility_count,
    intentId: row.id,
    frozenVersion,
  });

  return {
    workItemRef: row.id,
    kind: row.kind,
    sourceSystem: row.sourceSystem,
    externalId: row.externalId,
    payloadHash: row.payloadHash,
    businessDate: s.business_date,
    reversalOf,
    sale: {
      saleRef: s.id,
      storeId: s.store_id,
      currencyCode: s.currency_code,
      posTotal: s.pos_total,
      occurredAt: s.occurred_at.toISOString(),
      businessDate: s.business_date,
      sourceSystem: s.source_system,
      externalId: s.external_id,
      lines: wireLines,
      ...(tenders.length === 0 ? {} : { tenders }),
      ...(responsibilities.length === 0 ? {} : { responsibilities }),
      ...frozenWarehouse(frozenVersion, lines.rows),
    },
    itemCursor: row.sequence,
    ...frozenVersionField(frozenVersion),
  };
}

/**
 * RT-451 S6: a line's `trackingMode` / `erpnextBatchRef` (posting-feed.yaml
 * 1.10.0-draft). Nothing unless `emit` (tracked selling in effect for the
 * tenant) and the row has a frozen version whose line froze its tracking
 * (0095). Then:
 *   - an untracked product's line: `trackingMode: none`, `erpnextBatchRef: null`;
 *   - a line sold from an identity: `trackingMode: batch` and its frozen
 *     Batch. One without a Batch, or held (G7-9 row 3), is never offered: the
 *     feed filters its row out, and reaching it here throws
 *     {@link TrackedLineNotPostableError};
 *   - a batch- or serial-profiled line with no identity (captured while
 *     tracked selling was off, comment 16269): nothing, as before S6. The
 *     contract never lets `batch` go out without its Batch, and never
 *     `serial`; how the switched-off case should post is the open owner
 *     question RT-451 comment 16538 item 3, so it keeps today's wire.
 */
function lineTracking(
  l: {
    readonly tracking_mode: string | null;
    readonly tracking_identity_id: string | null;
    readonly erpnext_batch_ref: string | null;
    readonly erp_hold_cause: string | null;
  },
  ctx: { readonly workItemRef: string; readonly version: number | null; readonly emit: boolean },
): Pick<WorkItemLine, "trackingMode" | "erpnextBatchRef"> {
  if (!ctx.emit || ctx.version === null || l.tracking_mode === null) return {};
  if (l.tracking_identity_id !== null) {
    if (l.erpnext_batch_ref === null || l.erp_hold_cause !== null) {
      throw new TrackedLineNotPostableError(ctx.workItemRef, ctx.version);
    }
    return { trackingMode: "batch", erpnextBatchRef: { doctype: "Batch", name: l.erpnext_batch_ref } };
  }
  if (l.tracking_mode === "none") return { trackingMode: "none", erpnextBatchRef: null };
  return {};
}

/** RT-332: `sale.warehouseRef` for a frozen row; nothing for a pre-0037 row. */
function frozenWarehouse(
  version: number | null,
  lines: ReadonlyArray<{ warehouse_ref: string | null }>,
): { warehouseRef?: { doctype: "Warehouse"; name: string } } {
  // Every line of one resolution version carries the same store warehouse.
  const warehouseRef = lines[0]?.warehouse_ref;
  if (version === null || !warehouseRef) return {};
  return { warehouseRef: { doctype: "Warehouse", name: warehouseRef } };
}

/** RT-332: `resolutionVersion` for a frozen row; nothing for a pre-0037 row. */
function frozenVersionField(version: number | null): { resolutionVersion?: number } {
  return version === null ? {} : { resolutionVersion: version };
}

/** Classify the reversal row and project its RT-63 time + (return) lines. */
async function buildReversalRef(
  client: PoolClient,
  sourceRefId: string,
  sale: { source_system: string; external_id: string },
): Promise<ReversalRef | null> {
  const kindRow = await client.query<{
    reversal_kind: "void" | "refund" | "return";
    recorded_at: Date;
    business_date: string | null;
    /** RT-787 (R-7): a return deferred to its settlement at acceptance. */
    posting_deferred?: boolean;
  }>(
    `SELECT 'void'::text AS reversal_kind, voided_at AS recorded_at,
            business_date::text AS business_date, false AS posting_deferred
       FROM sale_voids WHERE id = $1
     UNION ALL
     SELECT 'refund'::text, refunded_at, NULL::text, false
       FROM sale_refunds WHERE id = $1
     UNION ALL
     SELECT 'return'::text, returned_at, business_date::text, posting_deferred
       FROM sale_returns WHERE id = $1
     LIMIT 1`,
    [sourceRefId],
  );
  const rk = kindRow.rows[0];
  if (!rk) return null;

  let returnLines: ReturnWorkLine[] | undefined;
  let refundTenders: RefundWorkTender[] | undefined;
  if (rk.reversal_kind === "return") {
    // Fixed order so every re-pull of the feed is byte-identical.
    const rl = await client.query<{
      line_ref: string;
      quantity: string;
      line_amount: string;
      tax_amount: string | null;
    }>(
      `SELECT sale_line_id::text AS line_ref, quantity::text AS quantity,
              line_amount::text AS line_amount, tax_amount::text AS tax_amount
         FROM sale_return_lines WHERE return_id = $1 ORDER BY sale_line_id`,
      [sourceRefId],
    );
    refundTenders = await loadRefundTenders(client, sourceRefId, rk.posting_deferred === true);
    // OD-11 (posting-feed 1.13.0-draft): the per-line clawback and give-back, derived from stored rows; none for a
    // return without an offer clawback, whose lines stay byte-identical.
    const promotionShares = await loadReturnPromotionShares(client, sourceRefId);
    returnLines = rl.rows.map((l) => ({
      lineRef: l.line_ref,
      quantity: l.quantity,
      lineAmount: l.line_amount,
      taxAmount: l.tax_amount,
      ...promotionShares.get(l.line_ref),
    }));
  }

  return {
    sourceSystem: sale.source_system,
    externalId: sale.external_id,
    reversalKind: rk.reversal_kind,
    recordedAt: rk.recorded_at.toISOString(),
    ...(rk.business_date === null ? {} : { businessDate: rk.business_date }),
    ...(returnLines === undefined ? {} : { returnLines }),
    ...(refundTenders === undefined ? {} : { refundTenders }),
  };
}

/**
 * RT-77: the sale's recorded tenders in a fixed order so every re-pull is byte-identical:
 * RT-360 `sequence` first (the Connector builds payment rows in that order), then `method`
 * (unique per sale for legacy tenders, which carry no sequence), then `tender_ref`. The visible row count must equal `sales.tender_count`, else
 * {@link SaleTendersNotVisibleError}: zero visible rows is otherwise indistinguishable from a
 * tender-unknown sale, and offering a tender-bearing sale without its tenders posts it unpaid.
 */
async function loadSaleTenders(
  client: PoolClient,
  saleId: string,
  expected: number,
): Promise<SaleWorkTender[]> {
  // A tender-unknown sale never touches sale_tenders (capture writes the rows and the count in
  // one transaction), so the pre-RT-77 feed does not depend on the new table's grant.
  if (expected === 0) return [];
  const st = await client.query<{
    method: "cash" | "card_external" | "voucher";
    amount: string;
    reference: string | null;
    tender_ref: string | null;
    sequence: number | null;
    redemption_id: string | null;
  }>(
    `SELECT method, amount::text AS amount, reference, tender_ref, sequence, redemption_id
       FROM sale_tenders WHERE sale_id = $1
      ORDER BY sequence NULLS LAST, method, tender_ref`,
    [saleId],
  );
  if (st.rows.length !== expected) {
    throw new SaleTendersNotVisibleError(saleId, expected, st.rows.length);
  }
  return st.rows.map((t) => ({
    method: t.method,
    amount: t.amount,
    ...(t.reference === null ? {} : { reference: t.reference }),
    ...(t.tender_ref === null ? {} : { tenderRef: t.tender_ref }),
    ...(t.sequence === null ? {} : { sequence: t.sequence }),
    ...(t.redemption_id === null ? {} : { redemptionId: t.redemption_id }),
  }));
}

/**
 * RT-418: the sale's responsibility lines in `sequence` order (byte-identical
 * re-pulls). `payerExternalRef` comes from the frozen resolution version when
 * the row has one (RT-332: a later edit of the payer cannot retarget the work
 * item), else from the live payer row (a row without a frozen resolution). The
 * visible count must equal `sales.responsibility_count`, else
 * {@link SaleResponsibilitiesNotVisibleError}: a credit sale offered without
 * its responsibilities would post the payer's share to the store Customer.
 */
async function loadSaleResponsibilities(
  client: PoolClient,
  input: {
    readonly saleId: string;
    readonly expected: number | undefined;
    readonly intentId: string;
    readonly frozenVersion: number | null;
  },
): Promise<SaleWorkResponsibility[]> {
  // A sale without responsibilities never touches the table (every legacy sale).
  const expected = input.expected ?? 0;
  if (expected === 0) return [];
  const r = await client.query<{ payer_external_ref: string | null; amount: string; sequence: number }>(
    `SELECT CASE WHEN $2::int IS NULL THEN p.external_ref
                 ELSE (SELECT fr.payer_external_ref FROM erpnext_posting_resolution fr
                        WHERE fr.intent_id = $3::uuid AND fr.resolution_version = $2::int
                        LIMIT 1)
            END AS payer_external_ref,
            sr.amount::text AS amount, sr.sequence
       FROM sale_responsibilities sr
       JOIN payer_account p ON p.id = sr.payer_id
      WHERE sr.sale_id = $1
      ORDER BY sr.sequence`,
    [input.saleId, input.frozenVersion, input.intentId],
  );
  if (r.rows.length !== expected) {
    throw new SaleResponsibilitiesNotVisibleError(input.saleId, expected, r.rows.length);
  }
  return r.rows.map((x) => ({ payerExternalRef: x.payer_external_ref, amount: x.amount, sequence: x.sequence }));
}

/**
 * RT-86: the return's recorded refund payouts (`sale_return_tenders`), in request order
 * (`ordinal`, unique per return) so every re-pull is byte-identical. Capture guarantees at
 * least one row summing to the return total (RT-73), so zero VISIBLE rows throws
 * {@link ReturnTendersNotVisibleError}: the contract INVARIANT forbids offering a return
 * without its tenders (the field is optional on the wire, and a credit note posted without its
 * cash is terminal), and omitting the item would let the page cursor skip a still-pending row.
 *
 * RT-787 (RT-271 R-7): a return deferred to its settlement at acceptance is emitted only once
 * its settled cash executions sum to its total, so its tenders are those executions, one
 * `{method: cash, amount}` entry each, in execution order (`recordedAt`, then `executionRef`).
 */
const SETTLED_EXECUTIONS_SQL = `SELECT 'cash'::text AS method, amount::text AS amount
   FROM refund_executions WHERE return_id = $1 ORDER BY recorded_at, execution_ref`;
const RECORDED_ALLOCATIONS_SQL = `SELECT method, amount::text AS amount
   FROM sale_return_tenders WHERE return_id = $1 ORDER BY ordinal`;

async function loadRefundTenders(
  client: PoolClient,
  returnId: string,
  settledOnly: boolean,
): Promise<RefundWorkTender[]> {
  const source = settledOnly ? SETTLED_EXECUTIONS_SQL : RECORDED_ALLOCATIONS_SQL;
  const rt = await client.query<{ method: "cash"; amount: string }>(source, [returnId]);
  if (rt.rows.length === 0) throw new ReturnTendersNotVisibleError(returnId);
  return rt.rows.map((t) => ({ method: t.method, amount: t.amount }));
}

/**
 * RT-1423 (posting-feed.yaml 1.15.0-draft): one `inventory_count` work item. The Connector posts it as ONE
 * native ERPNext Stock Reconciliation. Flat and kind-specific: no `sale`, no `reversalOf`.
 */
export interface CountWorkItem {
  readonly workItemRef: string;
  readonly kind: "inventory_count";
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  /** The Count Cut's UTC calendar day. Informational: the ERP posting datetime is `count.postingDatetime`. */
  readonly businessDate: string;
  readonly count: {
    readonly countSessionRef: string;
    readonly chunk: number;
    readonly chunkCount: number;
    readonly storeId: string;
    readonly mappingBucketRef: string;
    readonly postingDatetime: string;
    readonly lines: ReadonlyArray<{
      readonly lineSeq: number;
      readonly erpnextItemRef: { readonly doctype: "Item"; readonly name: string };
      readonly warehouseRef: { readonly doctype: "Warehouse"; readonly name: string };
      readonly countedQuantity: string;
      readonly unit: string;
    }>;
  };
  readonly itemCursor: string;
}

/**
 * RT-1513 (posting-feed.yaml 1.17.0-draft): one `transfer_dispatch` work item. The Connector posts it as ONE native
 * ERPNext Stock Entry (Material Transfer, `add_to_transit`). Flat and kind-specific, as `CountWorkItem`.
 */
export interface TransferDispatchWorkItem {
  readonly workItemRef: string;
  readonly kind: "transfer_dispatch";
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  /** The dispatch's business date in the source store timezone. Informational. */
  readonly businessDate: string;
  readonly transfer: Record<string, unknown>;
  readonly itemCursor: string;
}

/** RT-1513: one `transfer_receive` work item (one receipt, against the confirmed dispatch Stock Entry). */
export interface TransferReceiveWorkItem {
  readonly workItemRef: string;
  readonly kind: "transfer_receive";
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  /** The receipt's business date in the destination store timezone. Informational. */
  readonly businessDate: string;
  readonly receipt: Record<string, unknown>;
  readonly itemCursor: string;
}

/** What the feed offers: a sale/reversal item, a count chunk or a transfer leg. */
/**
 * RT-1691: one purchase work item (posting-feed.yaml 1.19.0-draft): flat and kind-specific, its one body the
 * document's frozen RT-1690 shape under `purchaseReceipt`, `purchaseInvoice`, `supplierPayment` or `purchaseReturn`.
 */
export type PurchaseWorkItem = {
  readonly workItemRef: string;
  readonly kind: PurchasePostingKind;
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly payloadHash: string;
  /** The document's business date (an invoice's invoice date). */
  readonly businessDate: string;
  readonly itemCursor: string;
} & { readonly [body in (typeof PURCHASE_BODY_KEY)[PurchasePostingKind]]?: object };

const PURCHASE_BODY_KEY = {
  purchase_receipt: "purchaseReceipt",
  purchase_invoice: "purchaseInvoice",
  supplier_payment: "supplierPayment",
  purchase_return: "purchaseReturn",
} as const;

/**
 * RT-1691: a purchase posting row whose work item cannot be offered: the purchasing side is not bound, the document
 * or one of its frozen references is not visible, or the rebuilt body no longer hashes to the stored `payloadHash`.
 * The feed re-offers the row under the retry budget and dead-letters it visibly, never offering a drifted body.
 */
export class PurchaseWorkItemNotBuildableError extends Error {
  constructor(workItemRef: string, reason: "unbound" | "not_visible" | "payload_drift") {
    super(`posting ${workItemRef}: purchase work item not buildable (${reason})`);
    this.name = "PurchaseWorkItemNotBuildableError";
  }
}

/** Build a purchase work item from its document's frozen rows, through the purchasing side's port. */
export async function buildPurchaseWorkItem(
  port: PurchaseFeedPort | undefined,
  client: PoolClient,
  row: {
    readonly id: string;
    readonly kind: PurchasePostingKind;
    readonly sourceRefId: string | null;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly payloadHash: string;
    readonly sequence: string;
  },
): Promise<PurchaseWorkItem> {
  if (port === undefined) throw new PurchaseWorkItemNotBuildableError(row.id, "unbound");
  const source = row.sourceRefId === null ? null : await port.postingSource(client, row.kind, row.sourceRefId);
  if (source === null) throw new PurchaseWorkItemNotBuildableError(row.id, "not_visible");
  if (source.payloadHash !== row.payloadHash) throw new PurchaseWorkItemNotBuildableError(row.id, "payload_drift");
  return {
    workItemRef: row.id,
    kind: row.kind,
    sourceSystem: row.sourceSystem,
    externalId: row.externalId,
    payloadHash: row.payloadHash,
    businessDate: source.businessDate,
    itemCursor: row.sequence,
    [PURCHASE_BODY_KEY[row.kind]]: source.body,
  };
}

export type FeedWorkItem =
  | PostingWorkItem
  | CountWorkItem
  | TransferDispatchWorkItem
  | TransferReceiveWorkItem
  | PurchaseWorkItem
  | OpeningWorkItem;

/**
 * Build the work item of a transfer leg from its FROZEN rows only (`transfer_postings`, `transfer_posting_lines`): the live
 * item, batch and warehouse maps are never read, so a later re-map can neither retarget nor omit a leg. Returns null when
 * the leg or its lines are not visible under the current tenant (the feed keeps its historical omission-with-report).
 */
export async function buildTransferWorkItem(
  client: PoolClient,
  row: {
    readonly id: string;
    readonly kind: "transfer_dispatch" | "transfer_receive";
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly payloadHash: string;
    readonly sequence: string;
  },
): Promise<TransferDispatchWorkItem | TransferReceiveWorkItem | null> {
  const leg = await loadTransferLeg(client, row.id, row.kind);
  if (!leg) return null;
  const { head: h } = leg;
  const mapped = leg.lines.map((l) => ({
    lineSeq: l.lineSeq,
    transferLineRef: l.transferLineRef,
    erpnextItemRef: l.erpnextItemRef,
    erpnextBatchRef: l.erpnextBatchRef,
    quantity: l.quantity,
    unit: l.unit,
    dispatchLineSeq: l.dispatchLineSeq ?? 0,
  }));
  const common = {
    workItemRef: row.id,
    sourceSystem: row.sourceSystem,
    externalId: row.externalId,
    payloadHash: row.payloadHash,
    businessDate: h.businessDate,
    itemCursor: row.sequence,
  };
  if (row.kind === "transfer_dispatch") {
    if (h.sourceWarehouseRef === null) return null;
    return {
      ...common,
      kind: "transfer_dispatch",
      transfer: transferDispatchBody({
        transferRef: h.transferId,
        sourceStoreId: h.sourceStoreId,
        destinationStoreId: h.destinationStoreId,
        sourceWarehouseRef: h.sourceWarehouseRef,
        transitWarehouseRef: h.transitWarehouseRef,
        postingDatetime: h.postingDatetime,
        lines: mapped,
      }),
    };
  }
  if (h.receiptId === null || h.destinationWarehouseRef === null || h.dispatchDocumentRef === null) return null;
  const doc = JSON.parse(h.dispatchDocumentRef) as { doctype: string; name: string };
  return {
    ...common,
    kind: "transfer_receive",
    receipt: transferReceiveBody({
      transferRef: h.transferId,
      receiptRef: h.receiptId,
      destinationStoreId: h.destinationStoreId,
      transitWarehouseRef: h.transitWarehouseRef,
      destinationWarehouseRef: h.destinationWarehouseRef,
      dispatchDocument: doc,
      postingDatetime: h.postingDatetime,
      lines: mapped,
    }),
  };
}

/**
 * Build the work item of a count chunk from its FROZEN rows only (`count_posting_lines`): the live item and
 * warehouse maps are never read, so a later re-map can neither retarget nor omit a chunk (RT-330 style).
 * Returns null when the chunk or its lines are not visible under the current tenant (the feed keeps its
 * historical omission-with-report for that).
 */
export async function buildCountWorkItem(
  client: PoolClient,
  row: {
    readonly id: string;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly payloadHash: string;
    readonly sequence: string;
  },
): Promise<CountWorkItem | null> {
  const head = await client.query<{
    session_id: string;
    store_id: string;
    chunk: number;
    chunk_total: number;
    posting_datetime: string;
    business_date: string;
  }>(
    `SELECT p.count_session_id AS session_id, p.store_id, p.count_chunk AS chunk,
            p.count_chunk_total AS chunk_total, p.count_posting_datetime AS posting_datetime,
            to_char(s.cut_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS business_date
       FROM erpnext_posting_status p
       JOIN count_sessions s ON s.id = p.count_session_id AND s.tenant_id = p.tenant_id
      WHERE p.id = $1 AND p.kind = 'inventory_count'`,
    [row.id],
  );
  const h = head.rows[0];
  if (!h) return null;
  const lines = await client.query<{
    line_seq: number;
    erpnext_item_ref: string;
    warehouse_ref: string;
    counted_quantity: string;
    unit: string;
  }>(
    `SELECT line_seq, erpnext_item_ref, warehouse_ref, counted_quantity::text AS counted_quantity, unit
       FROM count_posting_lines WHERE intent_id = $1 ORDER BY line_seq`,
    [row.id],
  );
  if (lines.rows.length === 0) return null;
  return {
    workItemRef: row.id,
    kind: "inventory_count",
    sourceSystem: row.sourceSystem,
    externalId: row.externalId,
    payloadHash: row.payloadHash,
    businessDate: h.business_date,
    count: {
      countSessionRef: h.session_id,
      chunk: h.chunk,
      chunkCount: h.chunk_total,
      storeId: h.store_id,
      mappingBucketRef: `${h.store_id}:stock`,
      postingDatetime: h.posting_datetime,
      lines: lines.rows.map((l) => ({
        lineSeq: l.line_seq,
        erpnextItemRef: { doctype: "Item" as const, name: l.erpnext_item_ref },
        warehouseRef: { doctype: "Warehouse" as const, name: l.warehouse_ref },
        countedQuantity: l.counted_quantity,
        unit: l.unit,
      })),
    },
    itemCursor: row.sequence,
  };
}
