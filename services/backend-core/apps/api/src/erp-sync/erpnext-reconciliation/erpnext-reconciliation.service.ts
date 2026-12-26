/**
 * ErpnextReconciliationService — 017.
 *
 * The DP2-side reconciliation/repair engine. US1 (this slice) is a PURE READ:
 *   - `listPostingBacklog()` — a read-projection of the 015 `erpnext_posting_status`
 *     rows with `status='permanently_rejected'` for the session tenant, cursor-
 *     ordered by the row `sequence` (the 015 feed-cursor column, stable on a
 *     dead-lettered row). 017 READS the 015 dead-letters in place — it never
 *     mirrors them into a 017 table (READ-NOT-MIRROR / R2).
 *
 * Repair (US2) + the stock run/report (US3) extend this service. All queries run
 * under the caller's tenant GUC via `runWithTenantContext` (tenant from the
 * dashboard session principal, never the body — §XII); RLS scopes the rows.
 *
 * RT-191: every WRITE (run trigger, posting repair, stock repair) is also bound
 * to the caller's membership store scope (`context/operator-store-scope.ts`, the
 * RT-177 rule) and to a live (not soft-deleted) store. The tables carry
 * tenant-only RLS, so the store check is applied here; a store outside the scope
 * or deleted gets the same non-disclosing 404 as a missing one.
 *
 * RT-192: every READ (backlog, run, results) is bound to the same membership
 * store scope. The backlog is filtered to the scoped stores (an out-of-scope
 * `storeId` filter is an empty page); a run outside the scope is the same 404 as
 * a missing one. Soft-deletion does not hide history from a read: a `specific`
 * scope never holds a deleted store, the tenant-wide scope still reads it.
 */
import { Inject, Injectable, Optional } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import {
  createStockReconciliationRun,
  lockPostingFeedSequence,
  postingFailedSql,
  runWithTenantContext,
  STOCK_RECONCILIATION_RUN_COLUMNS,
  type StockReconciliationRunRow,
  unitsMatchSql,
} from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";

import { PG_POOL } from "../../database";
import { MembershipRepository } from "../../context/membership.repository";
import type { ResolvedContext } from "../../context/types";
import { applyPostingSignalToEffects } from "../../inventory/effect-integration/effect-integration.transitions";
import { recordErpnextReconciliationRepair } from "../../observability/metrics/api.metrics";
import {
  toBacklogItem,
  type PostingBacklogItem,
  type PostingDeadletterRow,
} from "./reconciliation-report.projection";
import { callerStoreScope, inStoreScope, scopeStoreIds } from "../../context/operator-store-scope";
import { tenantProductsRelationSql } from "../../catalog";
import { expiredHeldSales, type ExpiredHeldSale } from "./expired-held-postings";
import { binViewReportDefaults } from "../erpnext-bin-view/erpnext-bin-view.service";
import {
  isOpeningPostingKind,
  offerOpeningPartsAgain,
  openingPartReplaced,
  type OpeningPostingKind,
} from "../books-cutover/books-cutover.store";
import {
  DRAWER_CASH_KIND,
  DrawerCashWorkItemNotBuildableError,
  drawerCashRowSource,
} from "../drawer-cash/drawer-cash-work-item";
import { WRITE_OFF_KIND } from "../write-off/write-off-work-item";
import { writeOffStillItsOwn } from "../../inventory";
import { RECONCILIATION_REQUIRED_CATEGORY } from "../erpnext-posting/erpnext-posting.service";
import {
  isPurchasePostingKind,
  PURCHASE_FEED_PORT,
  type PurchaseFeedPort,
  type PurchasePostingKind,
  type PurchaseResend,
} from "../erpnext-posting/purchase-posting.port";
import {
  type AuditEventInput,
  type FreezeResolutionInput,
  expiredHoldWasReleased,
  freezeInputOf,
  freezeOperatorResolution,
  insertAuditEvent,
  isStoreWritable,
} from "./posting-resolution.writer";
import { allSaleLinesMapped } from "./sale-lines-mapped";

/** Hard ceiling on a single backlog page — the 012/009 500/req convention. */
export const BACKLOG_MAX_PAGE = 500;

/**
 * The DP2-side retry budget a posting repair resets to (mirrors the 015
 * `POSTING_RETRY_BUDGET`). A row that dead-lettered via `retry_budget_exhausted`
 * carries retry_count at the ceiling; the repair MUST reset it to 0 on re-head,
 * else the connector's first `failed_transient` ack re-dead-letters instantly.
 */
const REPAIR_RESET_RETRY_COUNT = 0;

export type RepairOutcome = "eligible_again" | "still_failing" | "no_op_echo";

/** The session context of a call; its store scope bounds the addressed store (RT-191, RT-192). */
interface ScopedInput {
  readonly tenantId: string;
  readonly context: ResolvedContext;
}

export interface RepairPostingInput extends ScopedInput {
  readonly actorUserId: string;
  readonly workItemRef: string;
  /** RTV-133: read every line's VAT category again when a sale's resolution is written anew. */
  readonly readVatTreatmentAgain?: boolean;
}

/** The 012 RecordedRepair wire projection (DP2 → operator). */
export interface RecordedRepair {
  readonly targetKind: "posting" | "stock";
  readonly targetRef: string;
  readonly repairKind: "re_post" | "re_map" | "re_sync" | "drain";
  readonly outcome: RepairOutcome;
  readonly resolvedDocumentRef: string | null;
  readonly recordedAt: string;
}

export interface RepairResult {
  readonly repair: RecordedRepair;
  /** True when the repair hit a no-op echo (already-terminal/in-flight) — controller surfaces 200. */
  readonly replayed: boolean;
}

/** The addressed work-item does not resolve in the tenant scope (RLS 0 rows). 404. */
export class RepairNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "RepairNotFoundError";
  }
}

/** The addressed run / result does not resolve in the tenant scope. 404. */
export class RunNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "RunNotFoundError";
  }
}

/** The addressed store is not found, out of scope or deleted (trigger). 404. */
export class StoreNotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "StoreNotFoundError";
  }
}

export interface ReconciliationRunBody {
  readonly id: string;
  readonly storeId: string;
  readonly kind: "stock";
  readonly trigger: "on_demand" | "scheduled";
  readonly status: "running" | "completed" | "failed";
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly summary: Record<string, unknown> | null;
}

export interface ReconciliationResultBody {
  readonly id: string;
  readonly runId: string;
  readonly mismatchClass: string;
  readonly sourceRef: string | null;
  readonly resultState: "open" | "repaired" | "accepted";
  readonly detail: Record<string, unknown> | null;
  /** RTV-41: the tenant product of the line; null for a line that is no product of the catalogue. */
  readonly product: { readonly id: string; readonly name: string } | null;
  /** RTV-41: Retail Tower's on hand, ERPNext's quantity and ERPNext minus Retail Tower, as the run read them. */
  readonly retailQuantity: string | null;
  readonly erpnextQuantity: string | null;
  readonly differenceQuantity: string | null;
}

export interface TriggerRunInput extends ScopedInput {
  readonly actorUserId: string;
  readonly storeId: string;
}

export interface RepairStockInput extends ScopedInput {
  readonly actorUserId: string;
  readonly runId: string;
  readonly resultId: string;
  readonly repairKind: "re_map" | "re_sync";
}

export interface ListBacklogInput extends ScopedInput {
  /** Opaque cursor — the last `sequence` the operator saw. null = from start. */
  readonly cursor: bigint | null;
  readonly limit: number;
  readonly storeId?: string;
  readonly rejectionCategory?: string;
}

export interface RunReadInput extends ScopedInput {
  readonly runId: string;
}

export interface ListResultsInput extends RunReadInput {
  readonly cursor: string | null;
  readonly limit: number;
  readonly mismatchClass?: string;
}

export interface ListBacklogResult {
  readonly items: readonly PostingBacklogItem[];
  /** The advanced opaque cursor (the last item's sequence), or null on empty/last. */
  readonly nextCursor: string | null;
}

interface BacklogDbRow extends PostingDeadletterRow {
  readonly sequence: string;
}

interface ListExpiredHeldInput {
  readonly tenantId: string;
  readonly context: ResolvedContext;
  readonly cursor: bigint | null;
  readonly limit: number;
  readonly storeId?: string;
}

interface ExpiredHeldPostingItem extends ExpiredHeldSale {
  readonly workItemRef: string;
  readonly saleRef: string;
  readonly storeId: string;
  readonly sourceSystem: string;
  readonly externalId: string;
}

export interface ListExpiredHeldResult {
  readonly items: readonly ExpiredHeldPostingItem[];
  readonly nextCursor: string | null;
}

@Injectable()
export class ErpnextReconciliationService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
    @Optional() @Inject(PURCHASE_FEED_PORT) private readonly purchases?: PurchaseFeedPort,
  ) {}

  /**
   * List the tenant's posting dead-letter backlog (US1) — a read-projection over
   * the 015 erpnext_posting_status rows where status='permanently_rejected'.
   * Cursor-ordered by the row `sequence`; optional store + class filters.
   * RT-192: only the stores in the caller's scope, filtered in SQL so the
   * cursor pages stay full and gap-free; an out-of-scope `storeId` filter is an
   * empty page (the contract declares no 404 for this list).
   */
  async listPostingBacklog(input: ListBacklogInput): Promise<ListBacklogResult> {
    const limit = Math.min(Math.max(1, input.limit), BACKLOG_MAX_PAGE);

    return await runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<ListBacklogResult> => {
        const scope = await callerStoreScope(client, this.memberships, input);
        if (input.storeId !== undefined && !inStoreScope(scope, input.storeId)) {
          return { items: [], nextCursor: null };
        }
        // RLS scopes to the session tenant. The pending-feed index does not back
        // this (status='permanently_rejected'), but the table is small relative
        // to total postings; the provenance index assists the common scans.
        const rows = await client.query<BacklogDbRow>(
          `SELECT id, kind, rejection_category, sale_id,
                  source_system, external_id, updated_at,
                  reconciliation_document_ref, rejection_message,
                  sequence::text AS sequence
             FROM erpnext_posting_status p
            WHERE ${postingFailedSql("p")}
              AND ($1::bigint IS NULL OR sequence > $1::bigint)
              AND ($2::uuid IS NULL OR store_id = $2::uuid)
              AND ($3::text IS NULL OR rejection_category = $3::text)
              AND ($5::uuid[] IS NULL OR store_id = ANY($5::uuid[]))
            ORDER BY p.sequence -- not the ::text alias (RT-325)
            LIMIT $4`,
          [
            input.cursor !== null ? input.cursor.toString() : null,
            input.storeId ?? null,
            input.rejectionCategory ?? null,
            limit,
            scopeStoreIds(scope),
          ],
        );

        const items = rows.rows.map(toBacklogItem);
        // limit >= 1 (clamped), so a full page (length === limit) is always
        // non-empty — no redundant `&& length > 0` (it would be a dead branch).
        const advanced =
          rows.rows.length === limit ? rows.rows[rows.rows.length - 1]!.sequence : null;
        return { items, nextCursor: advanced };
      },
    );
  }

  /**
   * RTV-118: the sales held from ERPNext because a batch was expired, oldest first, with their next step. Same
   * roles and store scope as the backlog. A released sale leaves the list.
   */
  listExpiredHeldPostings(input: ListExpiredHeldInput): Promise<ListExpiredHeldResult> {
    const limit = Math.min(Math.max(1, input.limit), BACKLOG_MAX_PAGE);
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<ListExpiredHeldResult> => {
        const storeIds = await this.listStoreIds(client, input);
        if (storeIds === "none") return { items: [], nextCursor: null };
        const rows = await client.query<{
          id: string;
          sale_id: string;
          store_id: string;
          source_system: string;
          external_id: string;
          sequence: string;
        }>(
          `SELECT p.id, p.sale_id, p.store_id, p.source_system, p.external_id, p.sequence::text AS sequence
             FROM erpnext_posting_status p
            WHERE p.status = 'pending' AND p.kind = 'sale_post'
              AND ($1::bigint IS NULL OR p.sequence > $1::bigint)
              AND ($2::uuid IS NULL OR p.store_id = $2::uuid)
              AND ($4::uuid[] IS NULL OR p.store_id = ANY($4::uuid[]))
              AND EXISTS (SELECT 1 FROM erpnext_posting_resolution r
                           WHERE r.intent_id = p.id AND r.resolution_version = p.current_resolution_version
                             AND r.erp_hold_cause = 'expired')
            ORDER BY p.sequence -- not the ::text alias (RT-325)
            LIMIT $3`,
          [input.cursor !== null ? input.cursor.toString() : null, input.storeId ?? null, limit, storeIds],
        );
        const held = await expiredHeldSales(client, input.tenantId, rows.rows.map((r) => r.id));
        const items = rows.rows.flatMap((r) => {
          const sale = held.get(r.id);
          if (!sale) return [];
          return [
            {
              workItemRef: r.id,
              saleRef: r.sale_id,
              storeId: r.store_id,
              sourceSystem: r.source_system,
              externalId: r.external_id,
              nextStep: sale.nextStep,
              lines: sale.lines,
            },
          ];
        });
        const advanced = rows.rows.length === limit ? rows.rows[rows.rows.length - 1]!.sequence : null;
        return { items, nextCursor: advanced };
      },
    );
  }

  /** The caller's store filter for a list: its scoped ids (null: all), or "none" when `storeId` is out of scope. */
  private async listStoreIds(
    client: PoolClient,
    input: { readonly tenantId: string; readonly context: ResolvedContext; readonly storeId?: string },
  ): Promise<ReturnType<typeof scopeStoreIds> | "none"> {
    const scope = await callerStoreScope(client, this.memberships, input);
    return input.storeId !== undefined && !inStoreScope(scope, input.storeId) ? "none" : scopeStoreIds(scope);
  }

  /**
   * Repair (re-offer) a posting dead-letter (US2). Re-uses the 015 O-3 state
   * machine — re-evaluate 015-RESOLVE, and if it now resolves, flip the 015 row
   * `permanently_rejected → pending` + re-head `sequence` + RESET `retry_count`
   * (so the connector's first `failed_transient` ack doesn't instantly
   * re-dead-letter a `retry_budget_exhausted` row). The connector re-posts via the
   * EXISTING 012 feed/ack — DP2 makes NO outbound ERPNext HTTP. Writes a
   * `repair_attempt` + a platform `audit_events` row IN THE SAME TRANSACTION
   * (FR-014) as the transition. `SELECT … FOR UPDATE` serializes concurrent
   * repairs of one row.
   *
   * Four input statuses (the FOR UPDATE may catch concurrent/stale cases):
   *   - permanently_rejected + resolve OK    → pending (re-head) → eligible_again
   *   - permanently_rejected + resolve fails → no transition     → still_failing
   *   - posted                                → no_op_echo (echo stored document_ref)
   *   - pending (a concurrent repair already re-offered) → no_op_echo, NO re-head
   */
  repairPosting(input: RepairPostingInput): Promise<RepairResult> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<RepairResult> => {
        const purchasesOn = await this.purchasesOn(client, input);
        // RT-456: a repair re-offer re-heads the feed sequence; tenant
        // sequence lock first, before the row lock below.
        await lockPostingFeedSequence(client, input.tenantId);
        const cur = await client.query<{
          status: string;
          document_ref: string | null;
          reconciliation_document_ref: string | null;
          sale_id: string;
          store_id: string;
          kind: "sale_post" | "reversal" | OpeningPostingKind | PurchasePostingKind | typeof DRAWER_CASH_KIND | typeof WRITE_OFF_KIND;
          rejection_category: string | null;
          source_ref_id: string;
          external_id: string;
          payload_hash: string;
          closed_reason: string | null;
        }>(
          `SELECT status, document_ref, reconciliation_document_ref, sale_id, store_id, kind, rejection_category,
                  source_ref_id, external_id, payload_hash, closed_reason
             FROM erpnext_posting_status
            WHERE id = $1
            FOR UPDATE`,
          [input.workItemRef],
        );
        const row = cur.rows[0];
        if (!row) throw new RepairNotFoundError();
        if (isOpeningPostingKind(row.kind)) return this.repairOpening(client, input, row);
        if (isPurchasePostingKind(row.kind)) return this.repairPurchase(client, input, { ...row, kind: row.kind }, purchasesOn);
        // RT-191: a work item of a store outside the caller's scope (or of a
        // deleted store) is indistinguishable from a missing one.
        if (!(await this.storeWritable(client, input, row.store_id))) {
          throw new RepairNotFoundError();
        }

        // --- Already-terminal (posted) or in-flight (pending): no-op echo -------
        if (row.status === "posted") {
          return this.recordRepair(client, input, "no_op_echo", row.document_ref, true);
        }
        if (row.status === "pending") {
          // A concurrent repair already re-offered it; do NOT re-head again.
          return this.recordRepair(client, input, "no_op_echo", null, true);
        }

        // RTV-92: history from before the books started is in the opening balances already; it is never offered again.
        if (row.closed_reason !== null) {
          return this.recordRepair(client, input, "still_failing", null, false);
        }

        // RTV-111: a drawer cash fact has no sale to resolve.
        if (row.kind === DRAWER_CASH_KIND) return this.resendDrawerCash(client, input, row);
        // RTV-32: nor has a hand write-off.
        if (row.kind === WRITE_OFF_KIND) return this.resendWriteOff(client, input, row);
        const saleRow = { ...row, kind: row.kind };

        // --- permanently_rejected: re-evaluate 015-RESOLVE ----------------------
        const resolvable = await this.repairEligibility(client, input.tenantId, saleRow);
        if (!resolvable) {
          // Cause still unfixed — stays dead-lettered, returns to the backlog.
          return this.recordRepair(client, input, "still_failing", null, false);
        }

        return this.reofferPosting(client, input, saleRow);
      },
    );
  }

  /**
   * RT-1702: an opening balance part (`opening_stock` of one store, or the tenant's `opening_ledger`). Its body was
   * frozen and hashed when the batch was submitted, so a re-offer re-resolves nothing: once the cause is fixed in
   * ERPNext (a closed period, a unit, an account), the operator re-offers it and the Connector posts the same body.
   * The ledger has no store, so only a tenant-wide scope repairs it. Any part of a replaced batch (closed as
   * `superseded`, or rejected before the replacement with its own category) is never re-offered.
   *
   * RTV-90: unlike a sale (RT-332), a `reconciliation_required` part IS re-offered. The Connector looks for the part's
   * reference first and only checks what it finds, and a unique key in ERPNext backs that, so a second document is not
   * possible. The document the Connector named goes to the audit row.
   */
  private async repairOpening(
    client: PoolClient,
    input: RepairPostingInput,
    row: {
      status: string;
      document_ref: string | null;
      reconciliation_document_ref: string | null;
      store_id: string | null;
      closed_reason: string | null;
    },
  ): Promise<RepairResult> {
    await this.requireRepairScope(client, input, row.store_id);
    if (row.status === "posted") return this.recordRepair(client, input, "no_op_echo", row.document_ref, true);
    if (row.status === "pending") return this.recordRepair(client, input, "no_op_echo", null, true);
    if (row.closed_reason !== null || (await openingPartReplaced(client, input.workItemRef))) {
      return this.recordRepair(client, input, "still_failing", null, false);
    }
    await offerOpeningPartsAgain(client, [input.workItemRef]);
    const named = row.reconciliation_document_ref;
    return this.recordRepair(client, input, "eligible_again", null, false, named === null ? {} : { reconciliation_document_ref: named });
  }

  /** A row's store must be writable for the caller; a row without a store needs a tenant-wide scope. 404 otherwise. */
  private async requireRepairScope(client: PoolClient, input: RepairPostingInput, storeId: string | null): Promise<void> {
    const writable =
      storeId === null
        ? (await callerStoreScope(client, this.memberships, input)).kind === "tenant"
        : await this.storeWritable(client, input, storeId);
    if (!writable) throw new RepairNotFoundError();
  }

  /**
   * RTV-79: for a purchase row, whether purchase posting is on, held until the commit. Read before the feed sequence
   * lock, the order in which a purchase document is recorded. The row's kind never changes, so it is read unlocked.
   */
  private async purchasesOn(client: PoolClient, input: RepairPostingInput): Promise<boolean> {
    if (this.purchases === undefined) return false;
    const r = await client.query<{ kind: string }>(`SELECT kind FROM erpnext_posting_status WHERE id = $1`, [input.workItemRef]);
    const kind = r.rows[0]?.kind;
    return kind !== undefined && isPurchasePostingKind(kind) && this.purchases.postingOn(client, input.tenantId);
  }

  /**
   * RTV-79: a refused purchase document. Purchasing decides whether it may go out again and with which body. A new
   * offer gets the next resolution version: the Connector names it in its outcome's idempotency key, so a second
   * refusal is recorded and not answered as a replay of the first.
   */
  private async repairPurchase(
    client: PoolClient,
    input: RepairPostingInput,
    row: {
      status: string;
      document_ref: string | null;
      store_id: string | null;
      kind: PurchasePostingKind;
      rejection_category: string | null;
      source_ref_id: string;
      payload_hash: string;
    },
    postingOn: boolean,
  ): Promise<RepairResult> {
    await this.requireRepairScope(client, input, row.store_id);
    if (row.status !== "permanently_rejected") {
      return this.recordRepair(client, input, "no_op_echo", row.document_ref, true);
    }
    const resend = await this.purchaseResend(client, row, postingOn);
    if ("refusal" in resend) return this.recordRepair(client, input, "still_failing", null, false, { reason: resend.refusal });
    await client.query(
      `UPDATE erpnext_posting_status
          SET status = 'pending', sequence = DEFAULT, rejection_message = NULL, retry_count = $2, payload_hash = $3,
              current_resolution_version = COALESCE(current_resolution_version, 1) + 1, updated_at = now()
        WHERE id = $1`,
      [input.workItemRef, REPAIR_RESET_RETRY_COUNT, resend.payloadHash],
    );
    await applyPostingSignalToEffects(client, {
      postingStatusId: input.workItemRef,
      signal: "repair_re_post",
      stateReason: "repair_re_post",
    });
    return this.recordRepair(client, input, "eligible_again", null, false);
  }

  private async purchaseResend(
    client: PoolClient,
    row: { kind: PurchasePostingKind; source_ref_id: string; payload_hash: string; rejection_category: string | null },
    postingOn: boolean,
  ): Promise<PurchaseResend> {
    if (!postingOn || this.purchases === undefined) return { refusal: "posting_off" };
    if (row.rejection_category === RECONCILIATION_REQUIRED_CATEGORY) return { refusal: "reconciliation_required" };
    return this.purchases.resend(client, {
      kind: row.kind,
      sourceRefId: row.source_ref_id,
      payloadHash: row.payload_hash,
      rejectionCategory: row.rejection_category,
    });
  }

  /**
   * RTV-111: a refused drawer cash fact goes out again with the same key and body, once a person has fixed the cause in
   * ERPNext. Not when an ERPNext entry has to be looked at first, nor when its body is no longer the one hashed. The next
   * resolution version is part of the Connector's ack key, so a second refusal is recorded and not answered as a replay
   * of the first. It does not ask whether the switch is on: a shift that posts finishes posting.
   */
  private async resendDrawerCash(
    client: PoolClient,
    input: RepairPostingInput,
    row: { source_ref_id: string; external_id: string; payload_hash: string; rejection_category: string | null },
  ): Promise<RepairResult> {
    const refusal = await this.drawerCashRefusal(client, input.workItemRef, row);
    if (refusal !== null) return this.recordRepair(client, input, "still_failing", null, false, { reason: refusal });
    await client.query(
      `UPDATE erpnext_posting_status
          SET status = 'pending', sequence = DEFAULT, rejection_message = NULL, retry_count = $2,
              current_resolution_version = COALESCE(current_resolution_version, 1) + 1, updated_at = now()
        WHERE id = $1`,
      [input.workItemRef, REPAIR_RESET_RETRY_COUNT],
    );
    return this.recordRepair(client, input, "eligible_again", null, false);
  }

  /** Why a refused drawer cash fact may not go out again (audit metadata, never shown as is), or null. */
  private async drawerCashRefusal(
    client: PoolClient,
    id: string,
    row: { source_ref_id: string; external_id: string; payload_hash: string; rejection_category: string | null },
  ): Promise<string | null> {
    if (row.rejection_category === RECONCILIATION_REQUIRED_CATEGORY) return RECONCILIATION_REQUIRED_CATEGORY;
    try {
      await drawerCashRowSource(client, { id, sourceRefId: row.source_ref_id, externalId: row.external_id, payloadHash: row.payload_hash });
      return null;
    } catch (err) {
      if (err instanceof DrawerCashWorkItemNotBuildableError) return err.reason;
      throw err;
    }
  }

  /**
   * RTV-32: a refused write-off goes out again only while its effect is still its own: once a stock count took the
   * movement over, a second send would count the loss twice.
   */
  private async resendWriteOff(
    client: PoolClient,
    input: RepairPostingInput,
    row: { rejection_category: string | null },
  ): Promise<RepairResult> {
    const refusal =
      row.rejection_category === RECONCILIATION_REQUIRED_CATEGORY
        ? RECONCILIATION_REQUIRED_CATEGORY
        : (await writeOffStillItsOwn(client, input.workItemRef))
          ? null
          : "settled_by_count";
    if (refusal !== null) return this.recordRepair(client, input, "still_failing", null, false, { reason: refusal });
    await client.query(
      `UPDATE erpnext_posting_status
          SET status = 'pending', sequence = DEFAULT, rejection_message = NULL, retry_count = $2,
              current_resolution_version = COALESCE(current_resolution_version, 1) + 1, updated_at = now()
        WHERE id = $1`,
      [input.workItemRef, REPAIR_RESET_RETRY_COUNT],
    );
    await applyPostingSignalToEffects(client, {
      postingStatusId: input.workItemRef,
      signal: "repair_re_post",
      stateReason: "repair_re_post",
    });
    return this.recordRepair(client, input, "eligible_again", null, false);
  }

  /**
   * Re-offer a resolvable dead-letter. RT-330: freeze the re-offer's resolution
   * FIRST; if nothing could be frozen (a map changed since the eligibility
   * read), do not re-offer, since a pending row without a version would fall
   * back to the live join. Otherwise flip to pending, re-head the sequence,
   * RESET retry_count, point at the frozen version and move the intent's
   * rejected Inventory Effects back to pending (RT-426). RT-410: clear the
   * stored rejection message, which exists only while the row is dead-lettered
   * (a later rejection stores a fresh one). Do NOT touch
   * document_ref (NULL on a non-posted row; the
   * (status='posted')=(document_ref IS NOT NULL) CHECK would otherwise bite).
   */
  private async reofferPosting(
    client: PoolClient,
    input: RepairPostingInput,
    row: { kind: "sale_post" | "reversal"; sale_id: string; store_id: string },
  ): Promise<RepairResult> {
    const version = await this.freezeRepairResolution(client, freezeInputOf(input, row));
    if (version === null) {
      return this.recordRepair(client, input, "still_failing", null, false);
    }
    await client.query(
      `UPDATE erpnext_posting_status
          SET status = 'pending', sequence = DEFAULT, rejection_message = NULL,
              retry_count = $2, current_resolution_version = $3,
              updated_at = now()
        WHERE id = $1`,
      [input.workItemRef, REPAIR_RESET_RETRY_COUNT, version],
    );
    // RT-426: the intent's rejected effects are pending again (same transaction).
    await applyPostingSignalToEffects(client, {
      postingStatusId: input.workItemRef,
      signal: "repair_re_post",
      stateReason: "repair_re_post",
    });
    // A reversal copies its sale's categories, so nothing was read again for one.
    const readAgain = input.readVatTreatmentAgain === true && row.kind === "sale_post";
    return this.recordRepair(client, input, "eligible_again", null, false, readAgain ? { vat_treatment_read_again: true } : {});
  }

  /**
   * RT-332: a `reconciliation_required` dead-letter is never re-offerable.
   * RT-330: a reversal whose sale's `sale_post` carries a frozen resolution is
   * re-offerable regardless of the LIVE maps (it re-posts with that frozen
   * resolution — original lineage). Every other row re-runs 015-RESOLVE.
   */
  private async repairEligibility(
    client: PoolClient,
    tenantId: string,
    row: {
      kind: "sale_post" | "reversal";
      sale_id: string;
      store_id: string;
      rejection_category: string | null;
    },
  ): Promise<boolean> {
    // RT-332: an ERP document already exists for this intent, so it is never
    // re-offered — reconciliation only (ERP Integration baseline).
    if (row.rejection_category === RECONCILIATION_REQUIRED_CATEGORY) return false;
    if (row.kind === "reversal") {
      const frozen = await client.query(
        `SELECT 1 FROM erpnext_posting_status
          WHERE tenant_id = $1 AND kind = 'sale_post' AND sale_id = $2
            AND source_ref_id = $2 AND current_resolution_version IS NOT NULL`,
        [tenantId, row.sale_id],
      );
      if ((frozen.rowCount ?? 0) > 0) return true;
    }
    return this.resolvePostingEligibility(client, {
      saleId: row.sale_id,
      storeId: row.store_id,
    });
  }

  /**
   * RT-330: a repair re-offer is an explicit, audited re-resolution before any
   * ERP side effect — see {@link freezeOperatorResolution}.
   */
  private freezeRepairResolution(
    client: PoolClient,
    input: FreezeResolutionInput,
  ): Promise<number | null> {
    // RTV-118: a repair keeps an owner's release of an expired hold.
    return expiredHoldWasReleased(client, input.intentId).then((releaseExpiredHold) =>
      freezeOperatorResolution(client, { ...input, releaseExpiredHold }),
    );
  }

  /**
   * 015-RESOLVE re-evaluation (api-side copy; the SQL is duplicated per package,
   * NOT imported across the api/worker boundary — the 015 worker-consumer
   * precedent). Keys on the PARENT `sale_id` (present for both kinds; a reversal's
   * source_ref_id is a terminal-event id with no lines). Returns true iff the
   * store maps to an active warehouse AND every line resolves to a confirmed,
   * non-retired item map.
   */
  private async resolvePostingEligibility(
    client: PoolClient,
    input: { saleId: string; storeId: string },
  ): Promise<boolean> {
    const wh = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM erpnext_warehouse_map
        WHERE store_id = $1 AND purpose = 'stock' AND retired_at IS NULL`,
      [input.storeId],
    );
    // A COUNT(*) query always returns exactly one row, so rows[0].count is never
    // absent — no defensive `?? "0"` needed (it would be a dead branch).
    if (Number(wh.rows[0]!.count) === 0) return false;

    return allSaleLinesMapped(client, input.saleId);
  }

  /**
   * Persist the repair: an append-only `repair_attempt` + a platform
   * `audit_events` row IN THE SAME TRANSACTION (FR-014). The audit write is a
   * NEW in-transaction INSERT on the same tenant-scoped client (NOT the async
   * `@Auditable` interceptor, NOT `insertAuditEvent` which grabs its own
   * connection) — so a repair that cannot audit rolls back. No PII in either row.
   */
  private async recordRepair(
    client: PoolClient,
    input: RepairPostingInput,
    outcome: RepairOutcome,
    documentRef: string | null,
    replayed: boolean,
    detail: { readonly reason?: string; readonly reconciliation_document_ref?: string; readonly vat_treatment_read_again?: true } = {},
  ): Promise<RepairResult> {
    const r = await client.query<{ created_at: Date }>(
      `INSERT INTO erpnext_reconciliation_repair_attempt
         (id, tenant_id, target_kind, target_ref_id, repair_kind, actor_user_id,
          outcome, resolved_document_ref)
       VALUES ($1, $2, 'posting', $3, 're_post', $4, $5, $6)
       RETURNING created_at`,
      [newId(), input.tenantId, input.workItemRef, input.actorUserId, outcome, documentRef],
    );
    await this.insertAudit(client, input.tenantId, input.actorUserId, {
      action: "erpnext_reconciliation.posting.repaired",
      targetType: "erpnext_posting_status",
      targetId: input.workItemRef,
      metadata: { outcome, repair_kind: "re_post", ...detail },
    });
    // §VII repair signal — a SIGNAL, never alters the outcome (the row is written above).
    recordErpnextReconciliationRepair();
    return {
      replayed,
      repair: {
        targetKind: "posting",
        targetRef: input.workItemRef,
        repairKind: "re_post",
        outcome,
        resolvedDocumentRef: documentRef,
        recordedAt: r.rows[0]!.created_at.toISOString(),
      },
    };
  }

  // ===== US3: stock reconciliation run + report + repair ====================

  /**
   * Trigger an on-demand stock reconciliation run (US3). Creates the run row
   * (`status='running'`), a platform `audit_events` row, AND emits an
   * `erpnext.reconciliation.requested` outbox event — all in ONE transaction
   * (017-RECON-WIRING). The worker-side `ReconciliationRequestedConsumer` drains
   * the event and invokes `ReconciliationRunProcessor`, advancing the run
   * `running → completed`. The emit is ATOMIC with the run insert: if the
   * transaction rolls back, neither the run nor the event persists, so there is
   * never an orphaned `running` row with no event to drive it (nor an event for
   * a run that never committed).
   *
   * The emit makes the DP2-INTERNAL loop live; it does NOT make the cross-system
   * connector→ERPNext-Bin read live (the consumer wires `EMPTY_BIN_VIEW` — the
   * stub-tolerant seam; the live read is the future [GATED] 017-STOCK-VIEW-CONTRACT).
   * The target store must resolve in the tenant (RLS), be inside the caller's
   * membership store scope and not be soft-deleted (RT-191); else
   * StoreNotFoundError. The scheduled sweep (RT-179) is a system actor and
   * calls `createStockReconciliationRun` directly, without this check.
   */
  triggerRun(input: TriggerRunInput): Promise<ReconciliationRunBody> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<ReconciliationRunBody> => {
        if (!(await this.storeWritable(client, input, input.storeId))) {
          throw new StoreNotFoundError();
        }

        // RT-179: the run insert + audit + 019-T041 conditional emit live in the
        // shared `createStockReconciliationRun` (packages/db), the same path the
        // worker's scheduled sweep uses. A store with an active `stock` map
        // DEFERS the emit to the connector Bin snapshot; an unmapped store emits
        // now so the processor completes it as `unmapped_store` (CodeRabbit #528
        // P1: do not strand unmapped-store runs).
        const { run } = await createStockReconciliationRun(client, {
          runId: newId(),
          auditEventId: newId(),
          tenantId: input.tenantId,
          storeId: input.storeId,
          trigger: "on_demand",
          actorUserId: input.actorUserId,
          actorLabel: null,
        });
        return toRunBody(run);
      },
    );
  }

  /** Get a run by id (US3). Cross-tenant / out-of-scope / absent → RunNotFoundError (404). */
  getRun(input: RunReadInput): Promise<ReconciliationRunBody> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<ReconciliationRunBody> => toRunBody(await this.readableRun(client, input)),
    );
  }

  /** List a run's classified results (US3), cursor-paginated. Foreign / out-of-scope run → 404. */
  async listResults(
    input: ListResultsInput,
  ): Promise<{ items: ReconciliationResultBody[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(1, input.limit), BACKLOG_MAX_PAGE);
    return await runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client) => {
        await this.readableRun(client, input);

        const rows = await client.query<ResultDbRow>(
          // RTV-41: a pending-aware line stores the position in `dp2_on_hand`, so on hand is `legacy_on_hand` there.
          // Quantities whose units do not match (`unitsMatch`) are not subtracted, whatever the class (a negative line is classed before
          // the unit check). A retired product keeps its name.
          `SELECT r.id, r.run_id, r.mismatch_class, r.source_ref_id, r.result_state, r.detail,
                  tp.id AS product_id, tp.name AS product_name,
                  q.retail::text AS retail_quantity, q.erp::text AS erpnext_quantity,
                  CASE WHEN r.mismatch_class <> 'uom_mismatch'
                        AND COALESCE(${unitsMatchSql("(r.detail->>'operational_unit')", "(r.detail->>'erpnext_stock_uom')", "report.unit_map")}, true)
                       THEN (q.erp - q.retail)::text END AS difference_quantity
             FROM erpnext_reconciliation_result r
            CROSS JOIN LATERAL (SELECT COALESCE(r.detail->>'legacy_on_hand', r.detail->>'dp2_on_hand')::numeric AS retail,
                                       (r.detail->>'erpnext_bin')::numeric AS erp) q
            CROSS JOIN (SELECT summary->'bin_view_report'->'unitMap' AS unit_map
                          FROM erpnext_reconciliation_run WHERE id = $1) report
             LEFT JOIN ${tenantProductsRelationSql("tp")} ON tp.id = r.source_ref_id AND tp.tenant_id = r.tenant_id
            WHERE r.run_id = $1
              AND ($2::uuid IS NULL OR r.id > $2::uuid)
              AND ($3::text IS NULL OR r.mismatch_class = $3::text)
            ORDER BY r.id
            LIMIT $4`,
          [input.runId, input.cursor ?? null, input.mismatchClass ?? null, limit],
        );
        const items = rows.rows.map(toResultBody);
        // limit >= 1 (clamped), so a full page (length === limit) is always
        // non-empty — no redundant `&& length > 0` (it would be a dead branch).
        const nextCursor =
          rows.rows.length === limit ? rows.rows[rows.rows.length - 1]!.id : null;
        return { items, nextCursor };
      },
    );
  }

  /**
   * Repair an actionable stock-mismatch result (US3). A state-transition + audit
   * — NOT an ERPNext mutation: DP2 makes no outbound HTTP and the connector
   * isn't built, so `re_map`/`re_sync` records the repair_attempt, flips the
   * result `open → repaired`, and audits. `result_state='repaired'` means the
   * operator ACKNOWLEDGED + INITIATED the fix (through the owning flow — 014 admin
   * re-map; re_sync via the connector when it ships), NOT that ERPNext now agrees.
   * The 009 ledger is NEVER mutated (FR-013/016). Foreign run/result → 404.
   */
  repairStock(input: RepairStockInput): Promise<RepairResult> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<RepairResult> => {
        const cur = await client.query<{ result_state: string; store_id: string }>(
          `SELECT res.result_state, run.store_id
             FROM erpnext_reconciliation_result res
             JOIN erpnext_reconciliation_run run ON run.id = res.run_id
            WHERE res.id = $1 AND res.run_id = $2
            FOR UPDATE OF res`,
          [input.resultId, input.runId],
        );
        const row = cur.rows[0];
        if (!row) throw new RunNotFoundError();
        // RT-191: a result of a store outside the caller's scope (or of a
        // deleted store) is indistinguishable from a missing one.
        if (!(await this.storeWritable(client, input, row.store_id))) {
          throw new RunNotFoundError();
        }

        // Already repaired → idempotent no-op echo (no re-transition).
        const replayed = row.result_state !== "open";
        if (!replayed) {
          await client.query(
            `UPDATE erpnext_reconciliation_result
                SET result_state = 'repaired', updated_at = now()
              WHERE id = $1`,
            [input.resultId],
          );
        }
        const r = await client.query<{ created_at: Date }>(
          `INSERT INTO erpnext_reconciliation_repair_attempt
             (id, tenant_id, target_kind, target_ref_id, repair_kind, actor_user_id, outcome)
           VALUES ($1, $2, 'stock', $3, $4, $5, $6)
           RETURNING created_at`,
          [
            newId(),
            input.tenantId,
            input.resultId,
            input.repairKind,
            input.actorUserId,
            replayed ? "no_op_echo" : "eligible_again",
          ],
        );
        await this.insertAudit(client, input.tenantId, input.actorUserId, {
          action: "erpnext_reconciliation.stock.repaired",
          targetType: "erpnext_reconciliation_result",
          targetId: input.resultId,
          metadata: { repair_kind: input.repairKind },
        });
        recordErpnextReconciliationRepair();
        return {
          replayed,
          repair: {
            targetKind: "stock",
            targetRef: input.resultId,
            repairKind: input.repairKind,
            outcome: replayed ? "no_op_echo" : "eligible_again",
            resolvedDocumentRef: null,
            recordedAt: r.rows[0]!.created_at.toISOString(),
          },
        };
      },
    );
  }

  /**
   * RT-192: the addressed run, if it resolves in the tenant (RLS) and its store
   * is inside the caller's membership store scope; else RunNotFoundError, the
   * same non-disclosing 404 as a missing run.
   */
  private async readableRun(client: PoolClient, input: RunReadInput): Promise<RunDbRow> {
    const r = await client.query<RunDbRow>(
      `SELECT ${RUN_COLS_BOUNDED} FROM erpnext_reconciliation_run WHERE id = $1`,
      [input.runId],
    );
    const run = r.rows[0];
    if (!run) throw new RunNotFoundError();
    const scope = await callerStoreScope(client, this.memberships, input);
    if (!inStoreScope(scope, run.store_id)) throw new RunNotFoundError();
    return run;
  }

  /**
   * RT-191: may this caller write against `storeId`? The store must be inside
   * the caller's membership store scope (the RT-177 rule: `owner` /
   * `tenant_admin` get their membership scope, not narrowed by the active
   * store) and live (`deleted_at IS NULL`). Runs on the tenant-scoped client, so
   * a foreign-tenant store never resolves either (RLS).
   */
  private storeWritable(
    client: PoolClient,
    input: ScopedInput,
    storeId: string,
  ): Promise<boolean> {
    return isStoreWritable(client, this.memberships, input, storeId);
  }

  /** Shared in-transaction platform audit insert (FR-014; same tx client, no PII). */
  private insertAudit(
    client: PoolClient,
    tenantId: string,
    actorUserId: string,
    opts: AuditEventInput,
  ): Promise<void> {
    return insertAuditEvent(client, tenantId, actorUserId, opts);
  }
}

// ---------------------------------------------------------------------------
// US3 row → wire projection helpers
// ---------------------------------------------------------------------------

/**
 * RT-189: the run columns for the run GET, with `summary.bin_view_report`
 * reduced to its metadata in SQL, so the stored report (up to ~1.5 MB of
 * entries) never leaves Postgres on a run read. The two array lengths ride
 * along (`entryCount`, `windowCount`) for the pre-RT-175 defaults; the
 * api projection (`boundedSummary`) drops them. `STOCK_RECONCILIATION_RUN_COLUMNS`
 * itself stays whole: the worker readers need the `entries`.
 */
const RUN_COLS_BOUNDED = STOCK_RECONCILIATION_RUN_COLUMNS.replace(
  /, summary$/,
  `, CASE WHEN jsonb_typeof(summary->'bin_view_report') = 'object'
        THEN (summary - 'bin_view_report') || jsonb_build_object('bin_view_report',
          jsonb_build_object(
            'complete', summary->'bin_view_report'->'complete',
            'acceptedEntryCount', summary->'bin_view_report'->'acceptedEntryCount',
            'readAt', summary->'bin_view_report'->'readAt',
            'recordedAt', summary->'bin_view_report'->'recordedAt',
            'attemptRef', summary->'bin_view_report'->'attemptRef',
            'entryCount', CASE WHEN jsonb_typeof(summary->'bin_view_report'->'entries') = 'array'
                               THEN jsonb_array_length(summary->'bin_view_report'->'entries') END,
            'windowCount', CASE WHEN jsonb_typeof(summary->'bin_view_report'->'windows') = 'array'
                                THEN jsonb_array_length(summary->'bin_view_report'->'windows') END))
        ELSE summary END AS summary`,
);

type RunDbRow = StockReconciliationRunRow;

interface ResultDbRow {
  id: string;
  run_id: string;
  mismatch_class: string;
  source_ref_id: string | null;
  result_state: "open" | "repaired" | "accepted";
  detail: Record<string, unknown> | null;
  product_id: string | null;
  product_name: string | null;
  retail_quantity: string | null;
  erpnext_quantity: string | null;
  difference_quantity: string | null;
}

function toRunBody(r: RunDbRow): ReconciliationRunBody {
  return {
    id: r.id,
    storeId: r.store_id,
    kind: r.kind,
    trigger: r.trigger,
    status: r.status,
    startedAt: r.started_at.toISOString(),
    finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
    summary: boundedSummary(r.summary),
  };
}

/**
 * RT-189: the run GET's `summary`. `bin_view_report` is reduced to its metadata
 * (`complete`, `windowsRecorded`, `acceptedEntryCount`, `readAt`, `recordedAt`,
 * `attemptRef`) and never carries `entries`; every other key (the class counts,
 * `failure`) is kept. Accepts a full stored report (the run just created) or the
 * SQL-projected one (`RUN_COLS_BOUNDED`, with `entryCount` / `windowCount`);
 * pre-RT-175 reports get the defaults of `binViewReportDefaults`.
 */
export function boundedSummary(
  summary: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const report = summary?.["bin_view_report"];
  if (!summary || report === null || typeof report !== "object" || Array.isArray(report)) {
    return summary;
  }
  const r = report as Record<string, unknown>;
  const len = (key: string, counted: string): number => {
    const v = r[key];
    if (Array.isArray(v)) return v.length;
    const n = r[counted];
    return typeof n === "number" ? n : 0;
  };
  const defaults = binViewReportDefaults(
    {
      ...(typeof r["complete"] === "boolean" ? { complete: r["complete"] } : {}),
      ...(typeof r["acceptedEntryCount"] === "number"
        ? { acceptedEntryCount: r["acceptedEntryCount"] }
        : {}),
      ...(typeof r["attemptRef"] === "string" ? { attemptRef: r["attemptRef"] } : {}),
    },
    len("entries", "entryCount"),
    len("windows", "windowCount"),
  );
  return {
    ...summary,
    bin_view_report: {
      complete: defaults.complete,
      windowsRecorded: defaults.windowsRecorded,
      acceptedEntryCount: defaults.acceptedEntryCount,
      readAt: r["readAt"] ?? null,
      recordedAt: r["recordedAt"] ?? null,
      attemptRef: defaults.attemptRef,
    },
  };
}

function toResultBody(r: ResultDbRow): ReconciliationResultBody {
  return {
    id: r.id,
    runId: r.run_id,
    mismatchClass: r.mismatch_class,
    sourceRef: r.source_ref_id,
    resultState: r.result_state,
    detail: r.detail,
    product: r.product_id === null ? null : { id: r.product_id, name: r.product_name! },
    retailQuantity: r.retail_quantity,
    erpnextQuantity: r.erpnext_quantity,
    differenceQuantity: r.difference_quantity,
  };
}
