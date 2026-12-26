/**
 * ErpnextPostingService — 015-US1-FEED (T031).
 *
 * The DP2-side read of the fixed 012 posting-feed contract:
 *   - `pullPostings()` — a PURE READ of `pending` `erpnext_posting_status` rows
 *     for the connector principal's tenant, cursor-ordered by the row `sequence`,
 *     each projected into a 012 `PostingWorkItem` (lines carry the DP2-resolved
 *     `erpnextItemRef`). No status mutation of an offered row → re-pulling the
 *     same `since` cursor yields the same logical set (012 idempotent replay).
 *     RT-1325: a row whose work item cannot be built is never offered; it is
 *     re-offered under the retry budget instead of failing the whole page.
 *
 * The COMPLEMENTARY write — resolving eligibility and inserting the `pending` /
 * `permanently_rejected` row — happens at row CREATION in the worker-side
 * `erpnext.posting.requested` consumer (NOT here, NOT at pull). See
 * `posting-work-item.projection.ts` for the two-moment split.
 *
 * All queries run under the caller's tenant GUC via `runWithTenantContext`
 * (tenant from the connector principal, never the body — §XII); RLS scopes rows.
 */
import { Inject, Injectable, Optional } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { PG_POOL } from "../../database";
import { booksWaitSql, lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";
import {
  applyCountLineResults,
  CountAckLinesError,
  countLinesContradict,
  recomputeCountSession,
  type AckLine,
} from "../../inventory/count-sessions/count-posting-ack";
import { applyPostingSignalToEffects } from "../../inventory/effect-integration/effect-integration.transitions";
import { isTrackedSellingEnabled, releaseTransferReceiptLegs } from "../../inventory";
import { parseDocRef, sameDocument, serializeDocRef } from "./document-ref";
import { transferErpAdapter } from "./transfer-erp.adapter";
import { recordErpnextPostingReconciliation } from "../../observability/metrics/api.metrics";
import {
  SaleResponsibilitiesNotVisibleError,
  saleLinesRelationSql,
  saleResponsibilityHoldSql,
  salesRelationSql,
} from "../../sales";
import {
  PostingResolutionIncompleteError,
  ReturnTendersNotVisibleError,
  SaleTendersNotVisibleError,
  PurchaseWorkItemNotBuildableError,
  TrackedLineNotPostableError,
  buildPurchaseWorkItem,
  buildWorkItem,
  buildCountWorkItem,
  buildTransferWorkItem,
  type FeedWorkItem,
  type PostingWorkItem,
} from "./posting-work-item.projection";
import { buildOpeningWorkItem, OpeningWorkItemNotBuildableError } from "../books-cutover/opening-work-item";
import { isOpeningPostingKind, releaseAfterOpeningPosted, type OpeningPostingKind } from "../books-cutover/books-cutover.store";
import { buildDrawerCashWorkItem, DRAWER_CASH_KIND, DrawerCashWorkItemNotBuildableError, saysDrawerCashPosted } from "../drawer-cash/drawer-cash-work-item";
import { PostingFeedReporter } from "./posting-feed-reporter";
import {
  PURCHASE_FEED_PORT,
  isPurchasePostingKind,
  moveWaitsToArrivals,
  releasePostingWaits,
  type PurchaseFeedPort,
  type PurchasePostingKind,
} from "./purchase-posting.port";
import { sanitizeRejectionMessage } from "../../common/rejection-message";
import { closeCreditReversalsOfSale, releaseCreditReversalsOfSale } from "./credit-reversal-release";
import { isFeedCreditReversalsEnabled, isFeedResponsibilitiesEnabled } from "./responsibilities-feed-gate";
import { isVatLineTreatmentEnabled } from "./vat-line-treatment-gate";

/**
 * Hard ceiling on a single pull page — the 012 contract `Limit.maximum` (500),
 * aligning with the 009 backfill ceiling. The contract `default` is 100; the
 * controller applies that default, this caps the upper bound.
 */
export const POSTING_FEED_MAX_PAGE = 500;

/**
 * DP2-side retry budget for `failed_transient` re-offers (012: "bounded by a
 * retry budget"). A `failed_transient` ack re-heads the row's `sequence` so it
 * re-appears on the feed past the connector's advanced cursor; once `retry_count`
 * reaches this ceiling, a further `failed_transient` flips the row to
 * `permanently_rejected` (category `retry_budget_exhausted`) instead of
 * re-offering forever. Tuneable; the actionable end state (a dead-lettered row
 * the 017 reconciliation surface drains) is the contract, not the exact number.
 */
export const POSTING_RETRY_BUDGET = 5;

/**
 * RT-418: every frozen line of the intent's current resolution version carries its payer's ERPNext Customer link (the
 * frozen branch of the credit-sale hold, `saleResponsibilityHoldSql`).
 */
export const FROZEN_PAYERS_LINKED_SQL = `EXISTS (
                            SELECT 1 FROM erpnext_posting_resolution fr
                             WHERE fr.intent_id = erpnext_posting_status.id
                               AND fr.resolution_version = erpnext_posting_status.current_resolution_version
                               AND fr.payer_external_ref ~ '[^[:space:]]')`;

/**
 * RTV-112: the reversal's sale is posted to ERPNext, so there is an invoice the credit note can lower. */
const SALE_POSTED_SQL = `EXISTS (
                            SELECT 1 FROM erpnext_posting_status sp
                             WHERE sp.tenant_id = $5::uuid
                               AND sp.source_ref_id = erpnext_posting_status.sale_id
                               AND sp.kind = 'sale_post' AND sp.status = 'posted')`;

/**
 * The feed page query (`pullPostings`): one statement, so one snapshot decides both the holds and the
 * Connector cursor (RT-418). RT-1463 pins its text (`posting-sql-frozen.unit.spec.ts`): the catalog split
 * may compose it from a sales SQL fragment (owner decision, RT-1463 comment 18321) but must not change it.
 * $1 since (bigint | null), $2 limit, $3 responsibilities on, $4 tracked-selling gate, $5 tenant,
 * $6 credit reversals on.
 */
export const POSTING_FEED_PAGE_SQL = `WITH ts AS (
             SELECT ($4::boolean AND COALESCE(
                       (SELECT tracked_selling_enabled FROM tenant_inventory_settings
                         WHERE tenant_id = $5::uuid), false)) AS on_
           ), cb AS (
             SELECT b.id, b.cutover_date FROM books_cutover_batches b
              WHERE b.tenant_id = $5::uuid
                AND NOT EXISTS (SELECT 1 FROM books_cutover_batches n WHERE n.replaces_batch_id = b.id)
           ), bw AS (
             SELECT ${booksWaitSql("$5::uuid")} AS on_
           )
           SELECT id, kind, sale_id, source_ref_id, source_system, external_id,
                  payload_hash, sequence::text AS sequence,
                  current_resolution_version, (SELECT on_ FROM ts) AS tracking_on
             FROM erpnext_posting_status
            WHERE status = 'pending'
              AND ($1::bigint IS NULL OR sequence > $1::bigint)
              AND NOT EXISTS (
                SELECT 1 FROM tenant_access_entitlements tae
                 WHERE tae.tenant_id = $5::uuid AND tae.state = 'restricted')
              AND NOT EXISTS (
                ${saleResponsibilityHoldSql({
                  intent: "erpnext_posting_status",
                  creditOn: "$3::boolean",
                  frozenPayersLinked: FROZEN_PAYERS_LINKED_SQL,
                  reversalsOn: "$6::boolean",
                  salePosted: SALE_POSTED_SQL,
                })})
              AND NOT EXISTS (
                SELECT 1 FROM ${saleLinesRelationSql("tsl")}
                  LEFT JOIN erpnext_posting_resolution tr
                    ON tr.intent_id = erpnext_posting_status.id
                   AND tr.resolution_version = erpnext_posting_status.current_resolution_version
                   AND tr.sale_line_id = tsl.id
                 WHERE tsl.sale_id = erpnext_posting_status.sale_id
                   AND ((tr.tracking_identity_id IS NOT NULL
                         AND (tr.erp_hold_cause IS NOT NULL OR NOT (SELECT on_ FROM ts)))
                        OR (erpnext_posting_status.kind = 'sale_post'
                            AND tr.tracking_mode IS NULL AND tsl.tracking_class IS NOT NULL)))
              AND (erpnext_posting_status.kind IN ('opening_stock', 'opening_ledger') OR NOT (SELECT on_ FROM bw))
              AND NOT EXISTS (
                SELECT 1 FROM cb JOIN ${salesRelationSql("cs")} ON cs.id = erpnext_posting_status.sale_id
                 WHERE cs.business_date < cb.cutover_date)
              AND NOT (erpnext_posting_status.kind NOT IN ('opening_stock', 'opening_ledger') AND EXISTS (
                SELECT 1 FROM cb
                  JOIN books_cutover_parts hp ON hp.batch_id = cb.id AND hp.kind = 'opening_stock'
                   AND hp.store_id = erpnext_posting_status.store_id
                  JOIN erpnext_posting_status hs ON hs.id = hp.posting_status_id
                 WHERE hs.status NOT IN ('posted', 'verified_noop')))
              AND NOT (erpnext_posting_status.kind IN ('opening_stock', 'opening_ledger') AND NOT EXISTS (
                SELECT 1 FROM books_cutover_parts op JOIN cb ON cb.id = op.batch_id
                 WHERE op.posting_status_id = erpnext_posting_status.id))
              AND NOT (erpnext_posting_status.kind = 'opening_ledger' AND EXISTS (
                SELECT 1 FROM books_cutover_parts lp
                  JOIN books_cutover_parts sp ON sp.batch_id = lp.batch_id AND sp.kind = 'opening_stock'
                  JOIN erpnext_posting_status sps ON sps.id = sp.posting_status_id
                 WHERE lp.posting_status_id = erpnext_posting_status.id
                   AND sps.status NOT IN ('posted', 'verified_noop')))
              AND NOT EXISTS (
                SELECT 1 FROM erpnext_posting_waits w
                  JOIN erpnext_posting_status ws ON ws.id = w.waits_for_id
                 WHERE w.intent_id = erpnext_posting_status.id
                   AND ws.status NOT IN ('posted', 'verified_noop', 'permanently_rejected'))
            ORDER BY erpnext_posting_status.sequence
            LIMIT $2`;

/**
 * One dead-letter to record. RT-410: `message` is the Connector's message,
 * already sanitised (`sanitizeRejectionMessage`); absent / null when
 * Backend-Core raised the dead-letter itself or nothing was left.
 */
interface Rejection {
  readonly workItemRef: string;
  readonly category: string;
  readonly reconciliationDocumentRef?: string | null;
  readonly message?: string | null;
}

/** A `posted` ack carries the ERPNext document reference (012 ErpnextDocumentRef). */
export interface AckDocumentRef {
  readonly doctype: string;
  readonly name: string;
}

/** A `permanently_rejected` ack carries a structured reason (012 RejectionReason). */
export interface AckRejectionReason {
  readonly category: string;
  readonly message: string;
}

/** The outcome a posting row is RECORDED with (012 RecordedOutcome.outcome). */
export type RecordedOutcomeKind =
  | "posted"
  | "failed_transient"
  | "permanently_rejected"
  | "verified_noop";

/**
 * The outcome a connector may REPORT (012 OutcomeAckRequest.outcome). RT-332:
 * `reconciliation_required` — an existing ERP document does not match the
 * frozen resolution; it is recorded as `permanently_rejected` with
 * `rejection_category = 'reconciliation_required'`.
 */
export type AckOutcomeKind = RecordedOutcomeKind | "reconciliation_required";

/** RT-332: the dead-letter category of a replay / stale post that needs reconciliation. */
export const RECONCILIATION_REQUIRED_CATEGORY = "reconciliation_required";

export interface AckOutcomeInput {
  readonly tenantId: string;
  readonly workItemRef: string;
  readonly outcome: AckOutcomeKind;
  readonly documentRef?: AckDocumentRef;
  readonly reason?: AckRejectionReason;
  /** RT-332: the frozen resolution version the connector posted with, when it echoes one. */
  readonly resolutionVersion?: number;
  /** RT-1423, `inventory_count` only: the per-line results the Connector verified. */
  readonly lines?: readonly AckLine[];
}

/** The 012 RecordedOutcome wire projection (DP2 → connector). */
export interface RecordedOutcome {
  readonly workItemRef: string;
  readonly outcome: RecordedOutcomeKind;
  readonly documentRef: AckDocumentRef | null;
  readonly recordedAt: string;
  readonly dlqueued: boolean;
}

export interface AckOutcomeResult {
  readonly outcome: RecordedOutcome;
  /**
   * True when this ack hit the SERVICE-level O-3 echo path (the row was already
   * terminal under the SAME logical outcome) — the controller surfaces it as a
   * 200 with `Idempotent-Replayed: true`. False on a first-time transition (201).
   */
  readonly replayed: boolean;
}

/**
 * The work-item ref does not resolve within the connector principal's tenant
 * scope (RLS returns 0 rows). Non-disclosing — identical for cross-tenant,
 * out-of-scope, and genuinely-absent refs (§II/§XII → 404 `not_found`).
 */
export class AckNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "AckNotFoundError";
  }
}

/**
 * The row is already terminal under a DIFFERENT logical outcome than the one
 * being acked (O-3: the stored document wins; a contradicting re-ack is rejected,
 * never an overwrite). Surfaced as 409 `idempotency_key_conflict`.
 */
export class AckConflictError extends Error {
  constructor() {
    super("idempotency key conflict");
    this.name = "AckConflictError";
  }
}

/**
 * A malformed ack reached the service past the DTO (an internal/direct caller
 * with no `documentRef` on a `posted` outcome). Surfaced as 400 — NOT a 409
 * conflict (a missing conditional field is a validation error, 012). Unreachable
 * over HTTP (the strict DTO guards it); a defensive guard for direct callers.
 */
export class AckValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AckValidationError";
  }
}

export interface PullPostingsInput {
  readonly tenantId: string;
  /** Opaque cursor — the last `sequence` the connector saw. null = from start. */
  readonly since: bigint | null;
  readonly limit: number;
}

/**
 * The generic keeps every sale-only caller as it was: the default is the sale/reversal item. A caller that
 * serves the whole feed (the connector controller) asks for `FeedWorkItem`, which adds the RT-1423
 * `inventory_count` chunk. A page holds a count chunk only for a tenant that approved a Count Session.
 */
export interface PullPostingsResult<T extends FeedWorkItem = PostingWorkItem> {
  readonly items: readonly T[];
  /** The advanced opaque cursor (the last item's sequence), as a string. */
  readonly cursor: string | null;
  /** Next-page token (the same advanced cursor) when the page was full. */
  readonly nextPageToken: string | null;
}

/**
 * RT-1325 (RT-1125 R-21): the projection failures that belong to ONE row. Each
 * is a visibility or configuration fault of that row's data (rows hidden by
 * RLS, a missing tender / responsibility / resolution row), checked after its
 * queries succeeded, so the transaction is still usable. None is known to be
 * permanent: a fixed grant, policy or re-resolution makes the row buildable
 * again. So the row is re-offered under the retry budget, ending visibly in
 * `retry_budget_exhausted` (which the 017 repair re-offers), never offered
 * without its data and never skipped. Anything else (a SQL error, which
 * aborts the transaction, or an unknown bug) still fails the whole pull.
 *
 * Breaker (RT-1325 option B): visibility errors (tenders, responsibilities or
 * return tenders not visible) on two or more rows of one page point at an RLS
 * policy gap hitting every affected row. Spending every row's budget would
 * dead-letter the backlog, so that page fails the pull as before, with no
 * write. A single such row is a per-row data fault and is isolated. A table
 * grant gap already fails the pull as a SQL error (42501). A missing frozen
 * resolution never trips it: rows sharing a mapping gap stay isolated and
 * end visibly dead-lettered, so they cannot stall the feed.
 */
const ROW_BUILD_FAILURES = [
  SaleTendersNotVisibleError,
  SaleResponsibilitiesNotVisibleError,
  ReturnTendersNotVisibleError,
  PostingResolutionIncompleteError,
  TrackedLineNotPostableError,
  PurchaseWorkItemNotBuildableError,
  OpeningWorkItemNotBuildableError,
  DrawerCashWorkItemNotBuildableError,
] as const;

function isRowBuildFailure(err: unknown): err is Error {
  return ROW_BUILD_FAILURES.some((failure) => err instanceof failure);
}

/** The breaker's class: a row's data hidden from the feed (RLS). */
const VISIBILITY_FAILURES = [
  SaleTendersNotVisibleError,
  SaleResponsibilitiesNotVisibleError,
  ReturnTendersNotVisibleError,
] as const;

/** RT-1325 breaker: the first visibility error, when two or more rows of the page hit one. */
function systemicFailure(unbuildable: readonly UnbuildableRow[]): Error | null {
  const hidden = unbuildable.filter((row) => VISIBILITY_FAILURES.some((failure) => row.error instanceof failure));
  return hidden.length >= 2 ? hidden[0]!.error : null;
}

/** What the feed did with an unbuildable row, reported after the commit. */
interface FeedRowReport {
  readonly kind: "omitted" | "reoffered" | "dead_lettered";
  readonly id: string;
  /** The row kind (omitted) or the error class name (re-offered, dead-lettered). */
  readonly detail: string;
  readonly retryCount: number;
}

/** A feed row as the pull query returns it. */
interface FeedRow {
  readonly id: string;
  readonly kind:
    | "sale_post"
    | "reversal"
    | "inventory_count"
    | "transfer_dispatch"
    | "transfer_receive"
    | PurchasePostingKind
    | OpeningPostingKind
    | typeof DRAWER_CASH_KIND;
  readonly sale_id: string | null;
  readonly source_ref_id: string;
  readonly source_system: string;
  readonly external_id: string;
  readonly payload_hash: string;
  readonly sequence: string;
  readonly current_resolution_version: number | null;
  /** RT-451 S6: tracked selling in effect for the tenant, read in this row's own statement. */
  readonly tracking_on: boolean;
}

/** A page row whose work item could not be built (RT-1325). */
interface UnbuildableRow {
  readonly id: string;
  readonly sequence: string;
  readonly error: Error;
}

/** The columns an ack reads from an already-terminal posting row. */
interface TerminalRow {
  readonly status: string;
  readonly document_ref: string | null;
  readonly rejection_category: string | null;
  readonly updated_at: Date;
  readonly current_resolution_version: number | null;
  readonly reconciliation_document_ref: string | null;
  readonly kind?: string;
}

@Injectable()
export class ErpnextPostingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    // RT-1325: this file reads the rejection message, so it writes to no log
    // itself (RT-410 G4); the feed's unbuildable-row signals and a closed row's late document go through here.
    @Optional() private readonly feedReport?: PostingFeedReporter,
    // RT-1691: the purchasing side's inverted port; absent in a test module without purchasing, where a purchase row
    // is re-offered and dead-lettered (never offered, never silently passed).
    @Optional() @Inject(PURCHASE_FEED_PORT) private readonly purchases?: PurchaseFeedPort,
  ) {}

  /**
   * Pull a cursor-ordered page of pending posting work-items. Orders by the
   * monotonic `sequence` (> `since`); caps at `POSTING_FEED_MAX_PAGE`. A read,
   * except for a row whose work item cannot be built (RT-1325): that row is
   * left out of the page and re-offered under the retry budget in the same
   * transaction. Offered items never change, so a re-pull of the same `since`
   * still offers the same set (012 idempotent replay).
   */
  async pullPostings<T extends FeedWorkItem = PostingWorkItem>(
    input: PullPostingsInput,
  ): Promise<PullPostingsResult<T>> {
    const limit = Math.min(Math.max(1, input.limit), POSTING_FEED_MAX_PAGE);

    const { page, reports } = await runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client) => {
        // Pending rows only, after the `since` cursor, ordered + capped. RLS
        // scopes to the connector principal's tenant; the partial index
        // idx_erpnext_posting_status_pending backs this scan. ORDER BY names the
        // table column: a bare `sequence` would resolve to the ::text alias and
        // sort "10" before "9", advancing the cursor past unsent rows (RT-325).
        //
        // RT-1353 HOLD: nothing is offered while the tenant's access state is
        // `restricted` (`tenant_access_entitlements`; no row = unrestricted).
        // The rows stay pending and are offered, unchanged, once the tenant is
        // unrestricted; no row is changed and the cursor does not move. Read in
        // this same statement, so one snapshot decides it.
        //
        // RT-418 HOLDS (posting-feed.yaml 1.8.0, RT-417): a work item of a sale
        // with payer responsibilities is not offered when
        //   - it is a `reversal`: reversal of such a sale is undefined in this
        //     version (035 OQ-4 carve), whatever the Connector supports;
        //   - it is a `sale_post` and the Connector gate is off (ROLLOUT ORDER,
        //     see responsibilities-feed-gate.ts);
        //   - it is a `sale_post` and a void / refund / return of the sale
        //     exists: a credit sale reversed before posting never posts alone
        //     while its reversal is held.
        //   - its visible responsibility rows differ from
        //     `sales.responsibility_count` (an RLS fault or a missing row):
        //     FAIL CLOSED, held, never offered as a cash sale.
        //   - its payer link is NULL or blank: the frozen one when the row has a
        //     resolution version (the live one never fills it in), else the
        //     live payer's. Capture refuses an unlinked payer, so this is a
        //     detectable defect: FAIL CLOSED, held, never the store Customer.
        // The key is `sales.responsibility_count`, written with the rows in the
        // capture transaction (the projection keeps a second guard that throws).
        // A missing grant on sale_responsibilities fails the whole pull. Held rows are filtered here, not dropped in the projection, so
        // a page is never short; lifting a hold must re-head their sequence.
        //
        // RT-451 S6 HOLDS (posting-feed.yaml 1.10.0-draft, sales.yaml G7-9):
        // a work item whose frozen resolution has a line sold from a tracking
        // identity is not offered when
        //   - that line is held (`erp_hold_cause`, G7-9 row 3: the identity
        //     was expired at the business date, or had no ERP edge-map row
        //     when the intent was created): "the ERP posting intent is held,
        //     never sent". An operator re-resolution after the edge map is
        //     repaired re-freezes it and re-heads the row; an expired lot
        //     goes to the owner (RT-50 B1);
        //   - tracked selling is not in effect for the tenant ($4, the
        //     contract's per-tenant flag): the batch fields are emitted only
        //     behind it, and a batch Item offered without its Batch would be
        //     posted without one or rejected. Switching it back on must
        //     re-head these rows, as for the RT-418 gate (switching on does,
        //     `tracked-selling-setting.service.ts`);
        //   - it is a `sale_post` and a line capture classified as tracked has
        //     no frozen tracking (a version written before 0095 or by the
        //     0038 / catch-up backfill, or no frozen version at all): fail
        //     closed rather than offer it without its Batch; an operator
        //     re-resolution re-freezes it. Not a reversal: it mirrors what its
        //     sale posted, and a reversal is never re-resolved.
        // A reversal copies its sale's lineage, so it is held with its sale.
        // "In effect" ($4 the deploy gate AND the tenant's switch) is read in
        // this same statement, so one snapshot decides both the hold and the
        // emission: a switch-on re-heads its rows under the feed sequence
        // lock, and a snapshot that does not see the switch cannot see a
        // later sequence either, so the cursor never passes them.
        const rows = await client.query<FeedRow>(
          POSTING_FEED_PAGE_SQL,
          [
            input.since !== null ? input.since.toString() : null,
            limit,
            isFeedResponsibilitiesEnabled(),
            isTrackedSellingEnabled(),
            input.tenantId,
            isFeedCreditReversalsEnabled(),
          ],
        );

        const trackingOn = rows.rows[0]?.tracking_on === true;
        const { items, unbuildable, omitted } = await this.buildPage(client, rows.rows, trackingOn);
        // RT-1325: the cursor below advances past every row of the page, so a
        // row left out must not stay where it was. Re-offer it in this same
        // transaction (a failed write fails the pull: nothing is skipped).
        // Visibility failures on several rows are systemic: fail as before.
        const systemic = systemicFailure(unbuildable);
        if (systemic) throw systemic;
        const reoffered = unbuildable.length > 0
          ? await this.reofferUnbuildable(client, input.tenantId, unbuildable)
          : [];

        const advanced =
          rows.rows.length > 0
            ? rows.rows[rows.rows.length - 1]!.sequence
            : null;
        const nextPageToken = rows.rows.length === limit ? advanced : null;

        return {
          page: { items, cursor: advanced, nextPageToken },
          reports: [...omitted, ...reoffered],
        };
      },
    );
    // Reported only once committed: a rolled-back pull re-offered nothing.
    for (const report of reports) this.report(report);
    return page as unknown as PullPostingsResult<T>;
  }

  private report(r: FeedRowReport): void {
    if (r.kind === "omitted") this.feedReport?.omitted(r.id, r.detail);
    else if (r.kind === "reoffered") this.feedReport?.reoffered(r.id, r.detail, r.retryCount);
    else this.feedReport?.deadLettered(r.id, r.detail, r.retryCount);
  }

  /**
   * Build the page's work items in feed order. A row failing with a known
   * per-row error (`ROW_BUILD_FAILURES`) is collected instead of failing the
   * page; any other error propagates. A `null` build (a pre-0037 row whose map
   * was retired, or a sale / reversal event not visible) keeps its historical
   * omission but is logged, so it is no longer silent.
   */
  private async buildPage(
    client: PoolClient,
    rows: readonly FeedRow[],
    emitTracking: boolean,
  ): Promise<{ items: FeedWorkItem[]; unbuildable: UnbuildableRow[]; omitted: FeedRowReport[] }> {
    const items: FeedWorkItem[] = [];
    const unbuildable: UnbuildableRow[] = [];
    const omitted: FeedRowReport[] = [];
    // sequential: work items are built on one PoolClient (pg runs its queries one at a time); the output keeps feed order.
    for (const row of rows) {
      try {
        if (row.kind === "inventory_count") {
          // RT-1423: a count chunk is built from its frozen rows only, never from a sale.
          const counted = await buildCountWorkItem(client, {
            id: row.id,
            sourceSystem: row.source_system,
            externalId: row.external_id,
            payloadHash: row.payload_hash,
            sequence: row.sequence,
          });
          if (counted) items.push(counted);
          else omitted.push({ kind: "omitted", id: row.id, detail: row.kind, retryCount: 0 });
          continue;
        }
        if (row.kind === "transfer_dispatch" || row.kind === "transfer_receive") {
          // RT-1513: a transfer leg is built from its frozen rows only, never from a sale. A receipt leg exists only
          // once its dispatch is confirmed, so nothing here can offer it early.
          const leg = await buildTransferWorkItem(client, {
            id: row.id,
            kind: row.kind,
            sourceSystem: row.source_system,
            externalId: row.external_id,
            payloadHash: row.payload_hash,
            sequence: row.sequence,
          });
          if (leg) items.push(leg);
          else omitted.push({ kind: "omitted", id: row.id, detail: row.kind, retryCount: 0 });
          continue;
        }
        if (isPurchasePostingKind(row.kind)) {
          // RT-1691: a purchase document is built from its frozen rows only, never from a sale.
          items.push(
            await buildPurchaseWorkItem(this.purchases, client, {
              id: row.id,
              kind: row.kind,
              sourceRefId: row.source_ref_id,
              sourceSystem: row.source_system,
              externalId: row.external_id,
              payloadHash: row.payload_hash,
              sequence: row.sequence,
              currentResolutionVersion: row.current_resolution_version,
            }),
          );
          continue;
        }
        if (isOpeningPostingKind(row.kind)) {
          // RT-1702: an opening part is built from its frozen batch part only; the feed SQL holds it until it may go.
          items.push(
            await buildOpeningWorkItem(client, {
              id: row.id,
              kind: row.kind,
              sourceSystem: row.source_system,
              externalId: row.external_id,
              payloadHash: row.payload_hash,
              sequence: row.sequence,
            }),
          );
          continue;
        }
        if (row.kind === DRAWER_CASH_KIND) {
          // RTV-111: a drawer cash fact is built from its append-only row in pos-shifts, never from a sale.
          items.push(
            await buildDrawerCashWorkItem(client, {
              id: row.id,
              sourceRefId: row.source_ref_id,
              sourceSystem: row.source_system,
              externalId: row.external_id,
              payloadHash: row.payload_hash,
              sequence: row.sequence,
              currentResolutionVersion: row.current_resolution_version,
            }),
          );
          continue;
        }
        if (row.sale_id === null) throw new Error("a sale or reversal posting row without a sale");
        const item = await buildWorkItem(client, {
          id: row.id,
          kind: row.kind,
          saleId: row.sale_id,
          sourceRefId: row.source_ref_id,
          sourceSystem: row.source_system,
          externalId: row.external_id,
          payloadHash: row.payload_hash,
          sequence: row.sequence,
          currentResolutionVersion: row.current_resolution_version,
        }, emitTracking, isVatLineTreatmentEnabled());
        if (item) {
          items.push(item);
        } else {
          omitted.push({ kind: "omitted", id: row.id, detail: row.kind, retryCount: 0 });
        }
      } catch (err) {
        if (!isRowBuildFailure(err)) throw err;
        unbuildable.push({ id: row.id, sequence: row.sequence, error: err });
      }
    }
    return { items, unbuildable, omitted };
  }

  /**
   * RT-1325: re-offer each unbuildable row exactly as a `failed_transient` ack
   * would (`applyTransient`): re-head its sequence with retry_count+1, or
   * dead-letter it as `retry_budget_exhausted` once the budget is spent. The
   * tenant's sequence lock is taken before any row lock, as in `ackOutcome`
   * (RT-456 commit order). It is not this transaction's first statement, which
   * is safe here only because the page reads before it take no row locks (the
   * projection never locks). The row is written only if it is still
   * `pending` at the sequence this page read: a concurrent ack or pull that
   * moved it wins and this pull leaves it alone.
   */
  private async reofferUnbuildable(
    client: PoolClient,
    tenantId: string,
    unbuildable: readonly UnbuildableRow[],
  ): Promise<FeedRowReport[]> {
    const reports: FeedRowReport[] = [];
    await lockPostingFeedSequence(client, tenantId);
    for (const row of unbuildable) {
      const cur = await client.query<{ retry_count: number }>(
        `SELECT retry_count FROM erpnext_posting_status
          WHERE id = $1 AND status = 'pending' AND sequence = $2::bigint
          FOR UPDATE`,
        [row.id, row.sequence],
      );
      const locked = cur.rows[0];
      if (!locked) continue;
      const outcome = await this.applyTransient(client, row.id, locked.retry_count);
      if (outcome.dlqueued) await releasePostingWaits(client, row.id);
      reports.push(
        outcome.dlqueued
          ? { kind: "dead_lettered", id: row.id, detail: row.error.name, retryCount: locked.retry_count }
          : { kind: "reoffered", id: row.id, detail: row.error.name, retryCount: locked.retry_count + 1 },
      );
    }
    return reports;
  }

  /**
   * Record a connector posting OUTCOME on `erpnext_posting_status` (the 012
   * `connectorAckOutcome`). NEVER mutates the 008 sale fact (§IX) — only this
   * status row advances. All work runs under the caller's tenant GUC; RLS scopes
   * the row, so a cross-tenant `workItemRef` reads 0 rows → `AckNotFoundError`
   * (non-disclosing, §XII).
   *
   * Lifecycle (only a `pending` row transitions):
   *   - posted             → status='posted' + document_ref (the CHECK biconditional);
   *   - failed_transient   → re-head `sequence` (so the row re-appears on the feed
   *                          past the connector's advanced cursor), retry_count++;
   *                          at `POSTING_RETRY_BUDGET` → permanently_rejected
   *                          (category `retry_budget_exhausted`) — bounded re-offer;
   *   - permanently_rejected → rejection_category stored, dead-lettered (dlqueued);
   *                          RT-410: the Connector's message is stored sanitised
   *                          (`rejection_message`, never logged), as for
   *                          reconciliation_required. A dead-letter Backend-Core
   *                          raises itself (retry budget) stores none.
   *
   * RT-426 (RT-289 G2-3): each transition also moves the Inventory Effects the
   * intent represents, in this same transaction — posted → confirmed,
   * permanently_rejected / retry budget exhausted → rejected,
   * reconciliation_required → reconciliation_required, failed_transient → stays
   * pending. Effects themselves are never written. An O-3 echo transitions
   * nothing, so it moves no effect either.
   *
   * Service-level O-3 idempotency (a FRESH idempotency key re-acking an
   * already-TERMINAL row, which the HTTP interceptor cannot dedupe):
   *   - same logical outcome (e.g. posted + same documentRef) → echo the stored
   *     RecordedOutcome, no re-transition (`replayed: true`);
   *   - a different/contradicting outcome → `AckConflictError` (the stored
   *     document wins; never an overwrite).
   */
  ackOutcome(input: AckOutcomeInput): Promise<AckOutcomeResult> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<AckOutcomeResult> => {
        // RT-456: a transient ack re-heads the row's feed sequence. Take the
        // tenant's sequence lock FIRST (before the row lock below) so commit
        // order is sequence order and the feed cursor cannot skip it.
        await lockPostingFeedSequence(client, input.tenantId);
        // FOR UPDATE: serialize concurrent acks on the same row (the terminal-
        // state check + transition must be atomic). RLS scopes the row to the
        // tenant; a foreign ref reads nothing.
        const cur = await client.query<{
          status: string;
          document_ref: string | null;
          rejection_category: string | null;
          retry_count: number;
          updated_at: Date;
          current_resolution_version: number | null;
          reconciliation_document_ref: string | null;
          kind: string;
          closed_reason: string | null;
        }>(
          `SELECT status, document_ref, rejection_category, retry_count, updated_at,
                  current_resolution_version, reconciliation_document_ref, kind, closed_reason
             FROM erpnext_posting_status
            WHERE id = $1
            FOR UPDATE`,
          [input.workItemRef],
        );
        const row = cur.rows[0];
        if (!row) throw new AckNotFoundError();

        // --- RTV-92: closed as history, or a part of a replaced opening, while the Connector still held it. ---
        if (row.closed_reason !== null) return this.closedAck(client, input, row);

        // --- RT-333: an attempt from a superseded resolution version (an
        // operator re-resolved the intent meanwhile) never changes the row. ---
        if (isSupersededAttempt(input, row)) {
          return { replayed: true, outcome: this.supersededEcho(input.workItemRef, row) };
        }

        // --- Already-TERMINAL row (posted / permanently_rejected): O-3 echo or
        // conflict, NO re-transition. `recordedAt` echoes the STORED updated_at
        // so an idempotent re-ack returns a STABLE body (does not drift). ------
        if (
          row.status === "posted" ||
          row.status === "permanently_rejected" ||
          row.status === "verified_noop"
        ) {
          return this.terminalAck(client, input, row);
        }

        // --- Re-offerable row (status = 'pending'; a stored 'failed_transient'
        // is never produced by 015 — applyTransient always resets to 'pending' —
        // but is treated as re-offerable too for forward-compat). -------------
        const recorded = await this.transition(client, input, row);
        // RT-1423: a count chunk ack also moves its session (posting to confirmed or needs_attention).
        if (row.kind === "inventory_count") await recomputeCountSession(client, input.workItemRef);
        // RT-1513: a confirmed dispatch releases the receipt legs that waited for it, in this same transaction (the
        // tenant's feed sequence lock is held), so a new leg's sequence is past the Connector's cursor.
        if (row.kind === "transfer_dispatch" && recorded.outcome === "posted") {
          const arrivals = await releaseTransferReceiptLegs(transferErpAdapter, client, input.tenantId, input.workItemRef);
          await moveWaitsToArrivals(client, input.tenantId, input.workItemRef, arrivals);
        }
        // RT-1702: a posted opening stock part releases its store's held rows and, once the batch's stock is all
        // posted, its ledger; RTV-92: with a books start date, the ledger releases the whole tenant. In this same
        // transaction under the feed sequence lock.
        if (isOpeningPostingKind(row.kind) && recorded.outcome === "posted") {
          await releaseAfterOpeningPosted(client, input.tenantId, input.workItemRef, row.kind);
        }
        // RTV-42, RTV-126: a final outcome, whatever it is, releases the postings that waited for this one, in this
        // same transaction under the feed sequence lock.
        if (recorded.outcome !== "failed_transient") await releasePostingWaits(client, input.workItemRef);
        return { replayed: false, outcome: recorded };
      },
    );
  }

  /**
   * RTV-92: a late answer about a closed row never opens it and never changes why it was refused. A document the answer
   * names is kept as evidence, because ERPNext then holds something the opening balances already contain. The Connector
   * gets the recorded refusal. An answer naming another document than the kept one is a contradiction (O-3), as for a
   * `reconciliation_required` row.
   */
  private async closedAck(client: PoolClient, input: AckOutcomeInput, row: TerminalRow & { kind: string }): Promise<AckOutcomeResult> {
    const outcome = this.project(input.workItemRef, row);
    const named = input.outcome === "posted" || input.outcome === "reconciliation_required" ? input.documentRef : undefined;
    if (!named) return { replayed: true, outcome };
    if (row.reconciliation_document_ref !== null) {
      if (!sameDocument(row.reconciliation_document_ref, named)) throw new AckConflictError();
      return { replayed: true, outcome };
    }
    await client.query(`UPDATE erpnext_posting_status SET reconciliation_document_ref = $2 WHERE id = $1`, [
      input.workItemRef,
      serializeDocRef(named),
    ]);
    // The row is in no failure list, so say it here: somebody has to cancel that document in ERPNext.
    recordErpnextPostingReconciliation();
    this.feedReport?.documentOfClosedRow(input.workItemRef, row.kind);
    return { replayed: false, outcome };
  }

  /**
   * An ack for an already-TERMINAL row: O-3 echo, a reconciliation upgrade, or
   * a conflict — never a re-transition out of the terminal state.
   *
   * RT-332: an ack that reports reconciliation (`reconciliation_required`, or a
   * `posted` from a superseded resolution version) on a dead-lettered row is an
   * echo when the row already carries that category, and otherwise UPGRADES the
   * row to it: an ERP document now exists, so repair must never re-offer it.
   */
  private async terminalAck(
    client: PoolClient,
    input: AckOutcomeInput,
    row: TerminalRow,
  ): Promise<AckOutcomeResult> {
    if (row.status === "permanently_rejected" && saysDrawerCashPosted(input, row)) {
      return await this.lateDrawerCashPosted(client, input, row);
    }
    if (reportsReconciliation(input, row) && row.status === "permanently_rejected") {
      return await this.reconcileTerminal(client, input, row);
    }
    // RT-1423: a count chunk's replay must agree with the line evidence already stored: a fresh-key ack that
    // turns a recorded line into another result is a contradiction (409), never an echo.
    if (row.kind === "inventory_count" && (await countLinesContradict(client, input.workItemRef, input.lines))) {
      throw new AckConflictError();
    }
    // A post from a superseded resolution is never confirmed as posted — not
    // even on a row a current-version post already completed.
    if (!isStaleResolution(input, row) && this.sameLogicalOutcome(row, input)) {
      return { replayed: true, outcome: this.project(input.workItemRef, row) };
    }
    // RT-1325: a `failed_transient` that spent the last retry dead-lettered the
    // row itself. Its re-run (the claim lease lapsed before the result was
    // saved) answers what the first run answered, never a 409 operator alarm.
    if (input.outcome === "failed_transient" && row.rejection_category === "retry_budget_exhausted") {
      return { replayed: true, outcome: this.project(input.workItemRef, row) };
    }
    throw new AckConflictError();
  }

  /**
   * RTV-111: `posted` on a refused drawer cash fact. The entry exists in ERPNext and its body is the only one the fact
   * ever has, so the row becomes posted: left refused, a person could enter the cash by hand a second time. A row that
   * already needs reconciliation keeps its evidence (an echo for the same entry, a conflict for another).
   */
  private async lateDrawerCashPosted(
    client: PoolClient,
    input: AckOutcomeInput,
    row: TerminalRow,
  ): Promise<AckOutcomeResult> {
    if (row.rejection_category === RECONCILIATION_REQUIRED_CATEGORY) {
      return await this.reconcileTerminal(client, input, row);
    }
    // The message exists only while the row is dead-lettered (0071 CHECK).
    await client.query(`UPDATE erpnext_posting_status SET rejection_message = NULL WHERE id = $1`, [input.workItemRef]);
    return { replayed: false, outcome: await this.applyPosted(client, input) };
  }

  /**
   * RT-332: a reconciliation report on a dead-lettered row. Already in the
   * reconciliation category → an echo only for the SAME evidence (a retry
   * reporting another document contradicts the recorded one: O-3 conflict, the
   * first stays). Any other category → upgrade it: an ERP document now exists,
   * so repair must never re-offer the row.
   */
  private async reconcileTerminal(
    client: PoolClient,
    input: AckOutcomeInput,
    row: TerminalRow,
  ): Promise<AckOutcomeResult> {
    if (row.rejection_category !== RECONCILIATION_REQUIRED_CATEGORY) {
      return { replayed: false, outcome: await this.applyReconciliation(client, input) };
    }
    if (!sameDocument(row.reconciliation_document_ref, input.documentRef)) {
      throw new AckConflictError();
    }
    return { replayed: true, outcome: this.project(input.workItemRef, row) };
  }

  /**
   * RT-333: the benign answer to a superseded attempt — never a 409, which the
   * connector treats as an operator alarm. A terminal row echoes its stored
   * outcome; a row still pending at the newer version answers
   * `failed_transient` (it is re-offered on the feed), with no retry spent.
   */
  private supersededEcho(
    workItemRef: string,
    row: { status: string; document_ref: string | null; updated_at: Date },
  ): RecordedOutcome {
    if (row.status === "posted" || row.status === "permanently_rejected") {
      return this.project(workItemRef, row);
    }
    return {
      workItemRef,
      outcome: "failed_transient",
      documentRef: null,
      recordedAt: row.updated_at.toISOString(),
      dlqueued: false,
    };
  }

  /** Apply a first-time outcome to a re-offerable row. */
  private async transition(
    client: PoolClient,
    input: AckOutcomeInput,
    row: { retry_count: number; current_resolution_version: number | null; kind: string },
  ): Promise<RecordedOutcome> {
    const isCount = row.kind === "inventory_count";
    assertCountAckShape(input, isCount);
    switch (input.outcome) {
      case "verified_noop":
        return await this.applyCountPosted(client, input);
      case "posted":
        if (isCount) return await this.applyCountPosted(client, input);
        // RT-332: a post made from a superseded resolution version is not the
        // intent's current one — record it for reconciliation, never as posted.
        return await (isStaleResolution(input, row)
          ? this.applyReconciliation(client, input)
          : this.applyPosted(client, input));
      case "reconciliation_required":
        return await this.applyReconciliation(client, input);
      case "permanently_rejected":
        return await this.applyPermanentRejection(client, input);
      case "failed_transient":
        return await this.applyTransient(client, input.workItemRef, row.retry_count);
    }
  }

  /** True when an already-terminal row matches the incoming ack (O-3 echo). */
  private sameLogicalOutcome(
    row: { status: string; document_ref: string | null; updated_at: Date },
    input: AckOutcomeInput,
  ): boolean {
    if (row.status !== recordedKindOf(input.outcome)) return false;
    if (row.status === "posted") {
      const stored = parseDocRef(row.document_ref);
      return (
        stored !== null &&
        stored.doctype === input.documentRef?.doctype &&
        stored.name === input.documentRef?.name
      );
    }
    return true; // permanently_rejected same-outcome re-ack — echo
  }

  private async applyPosted(
    client: PoolClient,
    input: AckOutcomeInput,
  ): Promise<RecordedOutcome> {
    if (!input.documentRef) {
      // Defensive — the strict DTO requires documentRef on posted, so this is
      // unreachable over HTTP. A direct caller omitting it is a VALIDATION error
      // (400), not an idempotency conflict (409).
      throw new AckValidationError(
        "documentRef is required when outcome is 'posted'",
      );
    }
    // RT-425 (RT-289 G2-4): posted_at is the ERP confirmation time — the
    // server clock when this ack is applied. COALESCE keeps the first value: a
    // duplicate ack echoes before reaching here, and this never overwrites it.
    const documentRef = serializeDocRef(input.documentRef);
    const r = await client.query<{ updated_at: Date; posted_at: Date }>(
      `UPDATE erpnext_posting_status
          SET status='posted', document_ref=$2, updated_at=now(),
              posted_at=COALESCE(posted_at, now())
        WHERE id=$1
        RETURNING updated_at, posted_at`,
      [input.workItemRef, documentRef],
    );
    // RT-426: the linked effects are confirmed by this document, at posted_at.
    await applyPostingSignalToEffects(client, {
      postingStatusId: input.workItemRef,
      signal: "posted",
      erpDocumentRef: documentRef,
      erpConfirmedAt: r.rows[0]!.posted_at,
    });
    // RTV-112: a credit sale's waiting voids and returns go past the Connector's cursor. Also with the switch off:
    // they stay held, but keep the sale's current mapping.
    await releaseCreditReversalsOfSale(client, input.workItemRef);
    return {
      workItemRef: input.workItemRef,
      outcome: "posted",
      documentRef: input.documentRef,
      recordedAt: r.rows[0]!.updated_at.toISOString(),
      dlqueued: false,
    };
  }

  /**
   * RT-1423: a `posted` or `verified_noop` ack of an `inventory_count` chunk. The per-line results decide the
   * effects of each line (the generic confirm-every-effect signal would confirm lines the Connector rejected);
   * the chunk row records the document (`posted`) or none (`verified_noop`: never a fabricated document).
   */
  private async applyPermanentRejection(client: PoolClient, input: AckOutcomeInput): Promise<RecordedOutcome> {
    await this.recordRejectedCountLines(client, input);
    return await this.applyRejected(client, {
      workItemRef: input.workItemRef,
      category: input.reason?.category ?? "other",
      message: sanitizeRejectionMessage(input.reason?.message),
    });
  }

  /**
   * A dead-lettered count chunk may carry its per-line refusals. They are validated against the frozen lines
   * and stored (so a replay is compared with them) BEFORE the chunk goes terminal. Every line must be rejected:
   * a chunk the Connector refused cannot have adjusted anything.
   */
  private async recordRejectedCountLines(client: PoolClient, input: AckOutcomeInput): Promise<void> {
    if (!input.lines) return;
    if (input.lines.some((l) => l.result !== "rejected")) {
      throw new AckValidationError("a permanently_rejected ack carries only rejected lines");
    }
    try {
      await applyCountLineResults(client, input.workItemRef, input.lines, null);
    } catch (err) {
      if (err instanceof CountAckLinesError) throw new AckValidationError(err.message);
      throw err;
    }
  }

  private async applyCountPosted(client: PoolClient, input: AckOutcomeInput): Promise<RecordedOutcome> {
    const noop = input.outcome === "verified_noop";
    if (!input.lines) throw new AckValidationError("lines is required for an inventory_count ack");
    if (!noop && !input.documentRef) {
      throw new AckValidationError("documentRef is required when outcome is 'posted'");
    }
    if (noop && input.lines.some((l) => l.result === "adjusted")) {
      throw new AckValidationError("a verified_noop ack carries no adjusted line");
    }
    const documentRef = input.documentRef ? serializeDocRef(input.documentRef) : null;
    try {
      await applyCountLineResults(client, input.workItemRef, input.lines, documentRef);
    } catch (err) {
      if (err instanceof CountAckLinesError) throw new AckValidationError(err.message);
      throw err;
    }
    const r = await client.query<{ updated_at: Date }>(
      noop
        ? `UPDATE erpnext_posting_status SET status='verified_noop', updated_at=now() WHERE id=$1 RETURNING updated_at`
        : `UPDATE erpnext_posting_status
              SET status='posted', document_ref=$2, updated_at=now(), posted_at=COALESCE(posted_at, now())
            WHERE id=$1 RETURNING updated_at`,
      noop ? [input.workItemRef] : [input.workItemRef, documentRef],
    );
    return {
      workItemRef: input.workItemRef,
      outcome: noop ? "verified_noop" : "posted",
      documentRef: noop ? null : (input.documentRef ?? null),
      recordedAt: r.rows[0]!.updated_at.toISOString(),
      dlqueued: false,
    };
  }

  /**
   * RT-332: dead-letter the row as `reconciliation_required`, keeping the ERP
   * document the connector reported as evidence (`reconciliation_document_ref`).
   * RT-410: and the Connector's message, sanitised; a reconciliation recorded
   * from a superseded `posted` ack carries no reason, so none.
   */
  private applyReconciliation(
    client: PoolClient,
    input: AckOutcomeInput,
  ): Promise<RecordedOutcome> {
    return this.applyRejected(client, {
      workItemRef: input.workItemRef,
      category: RECONCILIATION_REQUIRED_CATEGORY,
      reconciliationDocumentRef: input.documentRef ? serializeDocRef(input.documentRef) : null,
      message: sanitizeRejectionMessage(input.reason?.message),
    });
  }

  private async applyRejected(client: PoolClient, rejection: Rejection): Promise<RecordedOutcome> {
    const { workItemRef, category } = rejection;
    const reconciliationDocumentRef = rejection.reconciliationDocumentRef ?? null;
    const r = await client.query<{ updated_at: Date }>(
      `UPDATE erpnext_posting_status
          SET status='permanently_rejected', rejection_category=$2,
              reconciliation_document_ref=$3, rejection_message=$4, updated_at=now()
        WHERE id=$1
        RETURNING updated_at`,
      [workItemRef, category, reconciliationDocumentRef, rejection.message ?? null],
    );
    // RT-426: the linked effects stand (DC-5) and record why ERP refused them.
    await applyPostingSignalToEffects(client, {
      postingStatusId: workItemRef,
      signal:
        category === RECONCILIATION_REQUIRED_CATEGORY
          ? "reconciliation_required"
          : "permanently_rejected",
      erpDocumentRef: reconciliationDocumentRef,
      stateReason: category,
    });
    // §VII reconciliation / DLQ signal — a posting row just dead-lettered. A
    // SIGNAL: it never alters the ack outcome (the row is already updated above).
    recordErpnextPostingReconciliation();
    // RTV-112: a sale that needs reconciliation is never offered again, so its voids and returns can never post.
    if (category === RECONCILIATION_REQUIRED_CATEGORY) {
      for (const reversalRef of await closeCreditReversalsOfSale(client, workItemRef)) {
        const message = "Its sale needs reconciliation. If ERPNext holds the sale's invoice, lower the debt by hand.";
        await this.applyRejected(client, { workItemRef: reversalRef, category, message });
      }
    }
    return {
      workItemRef,
      outcome: "permanently_rejected",
      documentRef: null,
      recordedAt: r.rows[0]!.updated_at.toISOString(),
      dlqueued: true,
    };
  }

  /**
   * `failed_transient`: re-offer the row by re-heading its `sequence` to a fresh
   * (globally-ahead) value so a connector that already advanced its cursor past
   * the old sequence sees the row again — `UPDATE ... SET sequence = DEFAULT`
   * draws `nextval` (the sanctioned exception for a GENERATED ALWAYS identity).
   * Bounded: at `POSTING_RETRY_BUDGET` the row dead-letters instead of looping.
   */
  private async applyTransient(
    client: PoolClient,
    workItemRef: string,
    retryCount: number,
  ): Promise<RecordedOutcome> {
    if (retryCount >= POSTING_RETRY_BUDGET) {
      return this.applyRejected(client, { workItemRef, category: "retry_budget_exhausted" });
    }
    const r = await client.query<{ updated_at: Date }>(
      `UPDATE erpnext_posting_status
          SET status='pending', retry_count=retry_count+1,
              sequence=DEFAULT, updated_at=now()
        WHERE id=$1
        RETURNING updated_at`,
      [workItemRef],
    );
    // RT-426: the linked effects stay pending (the signal only checks them).
    await applyPostingSignalToEffects(client, {
      postingStatusId: workItemRef,
      signal: "failed_transient",
    });
    return {
      workItemRef,
      outcome: "failed_transient",
      documentRef: null,
      recordedAt: r.rows[0]!.updated_at.toISOString(),
      dlqueued: false,
    };
  }

  /**
   * Project a stored TERMINAL row into the 012 RecordedOutcome (the O-3 echo
   * path). `recordedAt` echoes the row's STORED `updated_at`, so a repeated
   * idempotent re-ack returns a byte-stable body (the contract's replay
   * guarantee) rather than a fresh wall-clock stamp on each call.
   */
  private project(
    workItemRef: string,
    row: { status: string; document_ref: string | null; updated_at: Date },
  ): RecordedOutcome {
    return {
      workItemRef,
      outcome: row.status as RecordedOutcomeKind,
      documentRef: parseDocRef(row.document_ref),
      recordedAt: row.updated_at.toISOString(),
      dlqueued: row.status === "permanently_rejected",
    };
  }
}

/** RT-332: the status a reported outcome is recorded with. */
/**
 * `verified_noop` and `lines` belong to an inventory_count work item only. The contract documents `lines` only
 * with verified_noop, posted and permanently_rejected; accepting them on another outcome would drop evidence the
 * Connector believes was recorded.
 */
function assertCountAckShape(input: AckOutcomeInput, isCount: boolean): void {
  if ((input.outcome === "verified_noop" || input.lines !== undefined) && !isCount) {
    throw new AckValidationError("verified_noop and lines are only valid for an inventory_count work item");
  }
  if (input.lines !== undefined && (input.outcome === "failed_transient" || input.outcome === "reconciliation_required")) {
    throw new AckValidationError(`lines is not valid when outcome is '${input.outcome}'`);
  }
}

function recordedKindOf(outcome: AckOutcomeKind): RecordedOutcomeKind {
  return outcome === "reconciliation_required" ? "permanently_rejected" : outcome;
}

/**
 * RT-332: the connector echoed a resolution version that is not the row's
 * current frozen version. Rows without a frozen version (pre-0037) and acks
 * without an echo (older connectors) are never stale.
 * RTV-111: nor is a `posted` drawer cash fact. Sending it again changes only the version, never the body, so the entry
 * an earlier offer made is the right one.
 */
function isStaleResolution(
  input: AckOutcomeInput,
  row: { current_resolution_version: number | null; kind?: string },
): boolean {
  if (saysDrawerCashPosted(input, row)) return false;
  return (
    input.resolutionVersion !== undefined &&
    row.current_resolution_version !== null &&
    input.resolutionVersion !== row.current_resolution_version
  );
}

/**
 * RT-333: a `failed_transient` / `permanently_rejected` ack from a superseded
 * resolution version reports on a resolution that no longer applies. (A stale
 * `posted` / `reconciliation_required` still records reconciliation: an ERP
 * document exists.)
 */
function isSupersededAttempt(
  input: AckOutcomeInput,
  row: { current_resolution_version: number | null; kind?: string },
): boolean {
  return (
    (input.outcome === "failed_transient" || input.outcome === "permanently_rejected") &&
    isStaleResolution(input, row)
  );
}

/**
 * RT-332: the ack reports that an ERP document exists that does not match the
 * intent's current frozen resolution.
 */
function reportsReconciliation(
  input: AckOutcomeInput,
  row: { current_resolution_version: number | null; kind?: string },
): boolean {
  return (
    input.outcome === "reconciliation_required" ||
    (input.outcome === "posted" && isStaleResolution(input, row))
  );
}
