/**
 * SalesService — 008 US1 capture (T035).
 *
 * Creates the immutable sale fact: a `sales` header + frozen `sale_lines`
 * snapshot, built ALONGSIDE the 005 ingestion seam (reuses tenant-context/RLS;
 * the Idempotency-Key interceptor is engaged by the controller decorator).
 *
 * Invariants enforced here:
 *   - POS total preserved VERBATIM (FR-030); the SaaS computes a per-line
 *     half-up comparison total for an ADVISORY `mismatch_flag` only — it never
 *     rewrites the POS total.
 *   - No-float money (gate A.6): amounts stay strings end-to-end; the
 *     comparison sum is computed by Postgres `numeric`, never JS number.
 *   - `mismatch_flag` is set at capture (advisory, SaaS-owned). `processed_at`
 *     is left NULL — the off-request worker (FR-071) claims unprocessed rows
 *     via the `idx_sales_unprocessed` partial index.
 *   - Dedup on `(tenant_id, source_system, external_id)` (FR-050): a
 *     re-delivery (same provenance, possibly a different Idempotency-Key)
 *     returns the SAME sale reference deterministically (FR-100), no
 *     double-apply. Cross-tenant externalId collisions are isolated (SI-001) —
 *     the dedup key includes tenant_id and RLS scopes every read/write.
 *   - Line snapshot is frozen (FR-003): `tenant_product_ref` is lineage only;
 *     a line with no resolvable product is still snapshotted and NO tenant
 *     product is auto-created (FR-004).
 *   - Provenance: `source_system` / `external_id` / SHA-256-canonical
 *     `payload_hash` retained for reconciliation (gate C).
 *
 * Every DB call runs inside `runWithTenantContext` so 003/008 RLS policies
 * apply to the app connection. The outbox producer is injected OPTIONALLY so
 * the capture integration spec can construct the service with PG_POOL only
 * (mirrors UnknownItemsService's optional enqueuer).
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext, emit, OUTBOX_EVENT_TYPES, writeVoidEffects } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { PG_POOL } from "../../database";
import { recordDeviceEventSeq, type DeviceEventKind } from "../../device-health";
import { SaleEffectsReport } from "../../inventory/sale-effects/sale-effects-report";
import type {
  CaptureSaleReceiptDto,
  CaptureSaleRequestDto,
  SaleResponsibilityDto,
  SaleTenderDto,
} from "./dto/capture-sale-request.dto";
import type { RecordVoidRequestDto } from "./dto/record-void-request.dto";
import type { RecordRefundRequestDto } from "./dto/record-refund-request.dto";
import type { SaleSyncStatus } from "./sale-sync-status";
import {
  findVoidByProvenance,
  mapApprovalReuseViolation,
  replayRefundByProvenance,
  replayVoid,
  toTerminalEvent,
  type TerminalEventResult,
} from "./sale-terminal-provenance";
import {
  assertSameTenders,
  assertTendersMatchTotal,
  assertVoucherTendersRedeemed,
  insertTenders,
} from "./sale-tender-writes";
import { insertSaleHeader, insertSaleLines } from "./sale-capture-writes";
import {
  checkLineDiscountApprovers,
  reportDiscountApproverFindings,
  type DiscountApproverChecks,
} from "./sale-discount-approver-check";
import {
  NO_ATTRIBUTION,
  resolveSaleAttribution,
  type ResolvedSaleAttribution,
  type SaleAttribution,
} from "./sale-attribution";
import { sha256CanonicalHex } from "../../common/hashing/payload-hash";
import { reverseVoucherTendersOfVoidedSale } from "./sale-void-vouchers";
import { findLinePricingViolation } from "./sale-line-pricing";
import { DISCOUNT_SELECT_SQL, lineDiscountField, type DiscountRow, type SaleLineDiscountProjection } from "./sale-line-discount";
import { planSalePromotions, writeSalePromotions, type PromotionPlan } from "./sale-promotions";
import { writeSaleLinePricingProvenance } from "./sale-pricing-provenance";
import {
  assertApproverEligible,
  assertRequesterIsStoreUser,
  checkVoidApprovalClaims,
  readVoidSaleFacts,
} from "./void-approval";
import {
  SaleLinePricingInvalidError,
  SaleNotFoundError,
  SalePayloadReplayConflictError,
  SaleTendersNotVisibleError,
  TerminalEventProvenanceConflictError,
} from "./sale-errors";
import {
  prepareCaptureTracking,
  writeSaleLineFindings,
  type CaptureTracking,
} from "./tracked-lines/capture-tracking";
import {
  assertCreditOperatorEligible,
  assertResponsibilityCoverage,
  assertResponsibilityPayersEligible,
  assertSameResponsibilities,
  insertResponsibilities,
  loadSaleResponsibilities,
  responsibilitiesField,
  SaleResponsibilityOfflineRefusedError,
  type SaleResponsibilityProjection,
  type SaleResponsibilityRow,
} from "./sale-responsibilities";
import {
  assertNotCreditSale,
  lockSaleForReversal,
  mapOneVoidViolation,
  readReversalState,
  SaleAlreadyReversedError,
} from "./sale-reversal";

// Moved to ./sale-errors (RT-73); re-exported so existing importers are unchanged.
export {
  SaleLinePricingInvalidError,
  SaleNotFoundError,
  SalePayloadReplayConflictError,
  SaleSellerRefusedError,
  SaleTenderMismatchError,
  SaleTenderReplayConflictError,
  SaleTendersNotVisibleError,
  SaleVoucherTenderInvalidError,
  TerminalEventProvenanceConflictError,
} from "./sale-errors";

/**
 * RT-451 S3 (RT-50 G7-7): the till's safety provenance, as sent. Not hashed;
 * stored with a FIRST capture only (a provenance replay never rewrites it).
 */
interface CaptureSafetyProvenance {
  readonly safetyRevision?: number;
  readonly safetySyncedAt?: string;
}

export interface CaptureSaleInput {
  readonly tenantId: string;
  readonly storeId: string;
  readonly actorUserId: string;
  /**
   * RT-77 (RT-10 D7(i)): the envelope guard's bound device
   * (`request.posDeviceId`), stored on `sales.device_id`. Never a body field.
   */
  readonly deviceId: string;
  /**
   * RT-418: which captureSale credential the request used (sales.yaml 1.5.0:
   * `operatorUserId` in the body selects the RT-224 device path). Credit
   * (`responsibilities`) is accepted on the envelope path only.
   */
  readonly authPath: "envelope" | "device";
  /** The hashed sale facts: the controller has dropped the claim, the window instant and `receipt`. */
  readonly body: CaptureSaleRequestDto;
  /**
   * RT-539 (sales.yaml 1.9.0-draft): the receipt snapshot, stored with a FIRST
   * capture only (a provenance replay never rewrites it) and never hashed.
   */
  readonly receipt?: CaptureSaleReceiptDto;
  /** RT-451 S3: `safetyRevision` / `safetySyncedAt`, dropped from the hashed body by the controller. */
  readonly safety?: CaptureSafetyProvenance;
  /**
   * RT-1565: the sellers and payment receivers the body named, split out of the hashed body
   * (`splitSaleAttribution`). Checked and stored with a FIRST capture only; a replay ignores them.
   */
  readonly attribution?: SaleAttribution;
  /**
   * 0161: true when `actorUserId` is not the till's operator (a Console repair of an envelope-path sale records
   * the repairer), so a `manager_session` discount's approver is unknown and reads `approver_not_sent`.
   */
  readonly tillOperatorUnknown?: boolean;
}

/** The `toBody` wire projection of a captured sale (snake-free, no secrets). */
export interface SaleProjection {
  readonly saleRef: string;
  readonly storeId: string;
  readonly currencyCode: string;
  readonly posTotal: string;
  readonly occurredAt: string;
  readonly receivedAt: string;
  readonly businessDate: string;
  readonly processedAt: string | null;
  readonly sourceClockAt: string | null;
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly mismatchFlag: boolean;
  /** 032 §7 — DP-2's server-authoritative sale-status (the terminal observes, DP-2 decides). */
  readonly syncStatus: SaleSyncStatus;
  /** RT-73: a void terminal event exists (derived; the sale row is never mutated). */
  readonly voided: boolean;
  readonly lines: ReadonlyArray<SaleLineProjection>;
  /** RT-77: how the sale was paid; empty for a tender-unknown sale (RT-10 D8). */
  readonly tenders: ReadonlyArray<SaleTenderProjection>;
  /** RT-418: who owes the part not paid at the till; omitted when there is none. */
  readonly responsibilities?: ReadonlyArray<SaleResponsibilityProjection>;
  /** RT-451 S3 (RT-50 G7-7): the till's reported safety revision; null when not sent. */
  readonly safetyRevision: number | null;
  /** RT-451 S3: the till's reported last safety sync; null when not sent. */
  readonly safetySyncedAt: string | null;
}

/**
 * RT-77: one recorded tender (contract `SaleTender`); `reference` only when set.
 * RT-360: `tenderRef` / `sequence` only when recorded (never on a legacy tender).
 * RT-1114: `redemptionId` on a `voucher` tender only.
 */
export interface SaleTenderProjection {
  readonly method: "cash" | "card_external" | "voucher";
  readonly amount: string;
  readonly reference?: string;
  readonly tenderRef?: string;
  readonly sequence?: number;
  readonly redemptionId?: string;
  /** RT-1565: who took the payment, only when it was not the Transaction Operator. */
  readonly receivedByUserId?: string;
}

/** RT-1565: contract `SaleLineSeller`, the seller frozen on the line at capture. */
export interface SaleLineSellerProjection {
  readonly userId: string;
  readonly storeId: string;
  readonly roleId: string;
}

export interface SaleLineProjection {
  /** RT-72/73: stable line identity (= sale_lines.id); a return names it. */
  readonly lineRef: string;
  readonly lineName: string;
  readonly unitPrice: string;
  readonly currencyCode: string;
  readonly quantity: string;
  readonly lineAmount: string;
  readonly taxAmount: string | null;
  readonly unit: string;
  readonly tenantProductRef: string | null;
  /** Cumulative quantity returned on the line. */
  readonly returnedQuantity: string;
  /** quantity − returnedQuantity, or 0 once the sale is voided. */
  readonly returnableQuantity: string;
  /** RT-451 S3: the tracking snapshot the line was captured with; absent without one. */
  readonly tracking?: SaleLineTrackingProjection;
  /** RT-1337 (spec 048 §8): the automatic-offer fact the line was captured with; absent without one. */
  readonly promotion?: SaleLinePromotionProjection;
  /** RT-1565: the line's seller; absent when none was named. */
  readonly seller?: SaleLineSellerProjection;
  /** RT-1571: the line's manual discount as recorded; absent when none was recorded. */
  readonly discount?: SaleLineDiscountProjection;
}

/** RT-1337: contract `SaleLinePromotion`, echoed as stored. */
export interface SaleLinePromotionProjection {
  readonly offerId: string;
  readonly offerVersion: number;
  readonly packRevision: number;
  readonly discountAmount: string;
}

/** RT-451 S3: contract `SaleLineTracking`, echoed as recorded. */
interface SaleLineTrackingProjection {
  readonly identityId: string;
  readonly code: string;
  readonly expiryDate: string | null;
  readonly selection: "scanned" | "fefo_suggested" | "operator_selected";
  readonly validationId: string | null;
}

export interface CaptureSaleResult {
  readonly projection: SaleProjection;
  /** false when a re-delivery resolved to an existing row (no INSERT). */
  readonly created: boolean;
}

export interface RecordVoidInput {
  readonly tenantId: string;
  readonly storeId: string;
  readonly actorUserId: string;
  /** RT-1343: the till that sent the void (the guard's verified device): `reversed_by_device_id` of a voucher it restores. */
  readonly posDeviceId: string;
  readonly requestId?: string | null;
  readonly saleRef: string;
  readonly body: RecordVoidRequestDto;
}

export interface RecordRefundInput {
  readonly tenantId: string;
  readonly storeId: string;
  readonly actorUserId: string;
  readonly saleRef: string;
  readonly body: RecordRefundRequestDto;
}

/** Wire projection of a void/refund terminal event (contract `SaleTerminalEvent`). */
export type { TerminalEventProjection, TerminalEventResult } from "./sale-terminal-provenance";

interface SaleRow {
  id: string;
  store_id: string;
  currency_code: string;
  pos_total: string;
  occurred_at: Date;
  received_at: Date;
  business_date: string;
  processed_at: Date | null;
  source_clock_at: Date | null;
  source_system: string;
  external_id: string;
  mismatch_flag: boolean | null;
  sync_status: SaleSyncStatus;
  voided: boolean;
  tender_count: number;
  responsibility_count: number;
  safety_revision: string | null;
  safety_synced_at: Date | null;
}

interface SaleTenderRow {
  method: "cash" | "card_external" | "voucher";
  amount: string;
  reference: string | null;
  tender_ref: string | null;
  sequence: number | null;
  redemption_id: string | null;
  /** RT-1565; optional so a unit-test row double may omit it. */
  received_by_user_id?: string | null;
}

interface SaleLineRow extends DiscountRow {
  line_ref: string;
  line_name: string;
  unit_price: string;
  currency_code: string;
  quantity: string;
  line_amount: string;
  tax_amount: string | null;
  unit: string;
  tenant_product_ref: string | null;
  returned_quantity: string;
  returnable_quantity: string;
  tracking_identity_id: string | null;
  tracking_code: string | null;
  tracking_expiry_date: string | null;
  tracking_selection: SaleLineTrackingProjection["selection"] | null;
  tracking_validation_id: string | null;
  promotion_offer_id: string | null;
  promotion_offer_version: number | null;
  promotion_pack_revision: string | null;
  promotion_discount_amount: string | null;
  /** RT-1565; optional so a unit-test row double may omit them. */
  seller_user_id?: string | null;
  seller_store_id?: string | null;
  seller_role_id?: string | null;
}

@Injectable()
export class SalesService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * RT-1224 (RT-148 H-7): the capture path as named steps. The whole capture
   * is ONE transaction, opened here; every step receives its client.
   *
   * Dedup (FR-050) is enforced atomically by the header INSERT ... ON
   * CONFLICT — a single race-safe path, no read-before-write window. A
   * re-delivery with the same provenance resolves deterministically to the
   * existing row (FR-100) in `resolveReplay`. The dedup key is scoped by
   * tenant_id, so a cross-tenant externalId collision is isolated (SI-001).
   */
  /**
   * RT-1636: record a settled POS event's `deviceSeq` in its own tenant-context
   * transaction (`device-seq-settlement.ts` decides when). Idempotent.
   */
  async recordDeviceEventSeq(input: {
    readonly tenantId: string;
    readonly deviceId: string;
    readonly deviceSeq: number;
    readonly kind: DeviceEventKind;
  }): Promise<"recorded" | "duplicate"> {
    return runWithTenantContext(this.pool, { tenantId: input.tenantId, isPlatformAdmin: false }, (client) =>
      recordDeviceEventSeq(client, input),
    );
  }

  async captureSale(input: CaptureSaleInput): Promise<CaptureSaleResult> {
    const { tenantId, storeId } = input;
    const result = await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
      captureSaleInTransaction(client, input),
    );
    // 0161: after commit, only for a first capture (a replay carries no findings); a signal, never thrown.
    reportDiscountApproverFindings(result.discountFindings ?? []);
    const projection = await this.readSaleProjection(tenantId, storeId, result.saleId);
    return { projection, created: result.created };
  }

  /**
   * Read a sale + its lines and build the `toBody` projection.
   *
   * Scoped by tenant AND store (spec §120/§449, FR-063): RLS enforces the
   * tenant boundary, but the `sales_tenant_read` policy is tenant-only, so the
   * store boundary is enforced here with an explicit `store_id` predicate. A
   * sale outside the caller's store reads as absent (non-disclosing 404).
   */
  readSaleProjection(
    tenantId: string,
    storeId: string,
    saleId: string,
  ): Promise<SaleProjection> {
    return runWithTenantContext(
      this.pool,
      { tenantId, isPlatformAdmin: false },
      async (client): Promise<SaleProjection> => {
        const sale = await client.query<SaleRow>(
          // business_date::text returns the exact calendar date as a string. A
          // bare `date` column is parsed by node-pg into a JS Date at LOCAL
          // midnight, and `.toISOString()` then shifts it by the process tz —
          // corrupting the store-local date (FR-023). Casting to text avoids it.
          `SELECT id, store_id, currency_code, pos_total, occurred_at,
                  received_at, business_date::text AS business_date,
                  processed_at, source_clock_at,
                  source_system, external_id, mismatch_flag, sync_status, tender_count,
                  responsibility_count, safety_revision::text AS safety_revision, safety_synced_at,
                  EXISTS (SELECT 1 FROM sale_voids v WHERE v.sale_id = sales.id) AS voided
             FROM sales WHERE id = $1 AND store_id = $2`,
          [saleId, storeId],
        );
        const row = sale.rows[0];
        if (!row) {
          // Object-level authz / non-disclosing: a sale outside the caller's
          // tenant (RLS) or store (predicate above) reads as absent.
          throw new SaleNotFoundError();
        }
        // RT-73 returnability: cumulative returned quantity per line; a voided
        // sale has nothing left to return (RT-14 D2).
        const lines = await client.query<SaleLineRow>(
          `SELECT sl.id::text AS line_ref, sl.line_name, sl.unit_price,
                  sl.currency_code, sl.quantity, sl.line_amount, sl.tax_amount,
                  sl.unit, sl.tenant_product_ref,
                  sl.tracking_identity_id::text AS tracking_identity_id, sl.tracking_code,
                  sl.tracking_expiry_date::text AS tracking_expiry_date, sl.tracking_selection,
                  sl.tracking_validation_id::text AS tracking_validation_id,
                  sl.seller_user_id::text AS seller_user_id, sl.seller_store_id::text AS seller_store_id,
                  sl.seller_role_id::text AS seller_role_id,
                  ${DISCOUNT_SELECT_SQL},
                  r.returned::text AS returned_quantity,
                  (CASE WHEN $2::boolean THEN 0 ELSE sl.quantity - r.returned END)
                    ::numeric(19,6)::text AS returnable_quantity,
                  lp.offer_id::text AS promotion_offer_id, lp.offer_version AS promotion_offer_version,
                  lp.pack_revision::text AS promotion_pack_revision, lp.discount_amount::text AS promotion_discount_amount
             FROM sale_lines sl
             LEFT JOIN sale_line_promotions lp ON lp.sale_line_id = sl.id
             CROSS JOIN LATERAL (
               SELECT COALESCE(SUM(rl.quantity), 0)::numeric(19,6) AS returned
                 FROM sale_return_lines rl WHERE rl.sale_line_id = sl.id
             ) r
            WHERE sl.sale_id = $1
            -- RT-547: receipt order (capture lines[] order, RT-538) when
            -- recorded; legacy rows (line_seq NULL) fall back to name, then
            -- id (= lineRef) as a deterministic tiebreak. Same key as the
            -- RT-539 sale-history detail.
            ORDER BY sl.line_seq NULLS LAST, sl.line_name, sl.id`,
          [saleId, row.voided],
        );
        // RT-77: a tender-unknown sale (tender_count 0 — every legacy sale)
        // never touches sale_tenders, so the pre-RT-77 read path does not
        // depend on the new table's grant.
        const tenders =
          row.tender_count > 0
            ? (
                await client.query<SaleTenderRow>(
                  `SELECT method, amount::text AS amount, reference, tender_ref, sequence, redemption_id,
                          received_by_user_id::text AS received_by_user_id
                     FROM sale_tenders WHERE sale_id = $1
                    ORDER BY sequence NULLS LAST, method, tender_ref`,
                  [saleId],
                )
              ).rows
            : [];
        // Same invariant as the posting feed: never answer with a partial or
        // empty list for a tender-bearing sale (empty means tender-unknown).
        if (tenders.length !== row.tender_count) {
          throw new SaleTendersNotVisibleError(saleId, row.tender_count, tenders.length);
        }
        // RT-418: the same invariant for responsibilities (empty = none).
        const responsibilities = await loadSaleResponsibilities(client, saleId, row.responsibility_count);
        return toBody(row, lines.rows, tenders, responsibilities);
      },
    );
  }

  /**
   * Record a void terminal event (US3 / T053).
   *
   * A void is a SEPARATE append-only record — the original `sales` row and its
   * `sale_lines` are NEVER mutated (§X); "voided" is derived from the presence
   * of this event. Object-safety (FR-014, SI-004): the target sale must resolve
   * within the caller's (tenant via RLS, store via predicate) scope, else a
   * non-disclosing `SaleNotFoundError` (→ 404) and NO record is written.
   *
   * Idempotent on the void's OWN `(tenant_id, source_system, external_id)`
   * provenance (FR-013): a re-delivery is a deterministic replay (no duplicate).
   * `voided_at` is the DB `now()` server clock — never client-supplied — and
   * `business_date` is its store-timezone day, persisted at insert (RT-63 P2).
   *
   * RT-14 D2 (RT-73): the sale row is locked first, so a concurrent void or
   * return on the same sale serializes behind this one. Under the lock the
   * replay check runs BEFORE the exclusivity check — a re-delivered void must
   * still replay although the sale is now voided — then a second void or a
   * void of a returned sale is `SaleAlreadyReversedError` (409).
   */
  async recordVoid(input: RecordVoidInput): Promise<TerminalEventResult> {
    const { tenantId, storeId, actorUserId, saleRef, body } = input;
    const payloadHash = sha256CanonicalHex(body);
    // RT-427: skipped void effects are reported after COMMIT only.
    const effects = new SaleEffectsReport();
    const result = await runWithTenantContext(
      this.pool,
      { tenantId, isPlatformAdmin: false },
      async (client): Promise<TerminalEventResult> => {
        const sale = await lockSaleForReversal(client, saleRef, storeId);

        // A re-delivery replays BEFORE any check: the answer is the stored one,
        // even if the approver has left since (RT-530). RT-577: a void a credit
        // reversal created is never replayed here; on its own sale the call
        // falls through to the credit refusal below.
        const existing = await findVoidByProvenance(client, tenantId, body);
        if (existing && !(existing.credit_linked && existing.sale_id === saleRef)) {
          return replayVoid(existing, saleRef);
        }

        // RT-577: a credit sale is refused for every operator, before
        // exclusivity and every RT-530 check.
        assertNotCreditSale(sale);

        const state = await readReversalState(client, saleRef);
        if (state.voided || state.returned) throw new SaleAlreadyReversedError();

        // RT-530: a void needs a bound manager approval (void-approval.ts). The
        // claims are checked first, then the approver's CURRENT standing.
        const facts = await readVoidSaleFacts(client, saleRef, body.approval?.amount);
        const approval = checkVoidApprovalClaims({ body, actorUserId, sale: facts, now: new Date() });
        await assertRequesterIsStoreUser(client, { tenantId, storeId }, approval.requesterUserId);
        await assertApproverEligible(client, { tenantId, storeId }, approval.approverUserId);

        let inserted;
        try {
          inserted = await client.query<{ id: string; voided_at: Date }>(
            `INSERT INTO sale_voids
               (id, sale_id, tenant_id, store_id, business_date, source_system,
                external_id, payload_hash, created_by,
                approval_id, approved_by_user_id, requested_by_user_id,
                approval_policy_version, approved_at, void_business_date)
             VALUES ($1, $2, $3, $4, (now() AT TIME ZONE $9)::date, $5, $6, $7, $8,
                     $10, $11, $12, $13, $14, $15)
             ON CONFLICT (tenant_id, source_system, external_id) DO NOTHING
             RETURNING id, voided_at`,
            [
              newId(),
              saleRef,
              tenantId,
              storeId,
              body.sourceSystem,
              body.externalId,
              payloadHash,
              actorUserId,
              sale.timezone,
              approval.approvalId,
              approval.approverUserId,
              approval.requesterUserId,
              approval.policyVersion,
              approval.approvedAt,
              body.businessDate,
            ],
          );
        } catch (err) {
          throw mapApprovalReuseViolation(mapOneVoidViolation(err));
        }

        if (inserted.rows.length === 0) {
          // The same provenance was recorded concurrently (possibly for a
          // different sale): resolve it like a replay — never echo saleRef.
          const winner = await findVoidByProvenance(client, tenantId, body);
          if (!winner) {
            throw new Error("void conflict but no existing terminal event found");
          }
          // RT-577: a credit reversal's void is never an ordinary replay.
          if (winner.credit_linked) throw new TerminalEventProvenanceConflictError();
          return replayVoid(winner, saleRef);
        }

        const row = inserted.rows[0]!;

        // RT-1343 (owner decision 2026-11-12): a full void of a voucher-paid sale
        // RESTORES each voucher. Created path only (both replay branches returned
        // above), after the `sales` row lock, in this transaction: a failure here
        // rolls the void back, so a void never lands with its voucher still spent.
        await reverseVoucherTendersOfVoidedSale(client, {
          tenantId,
          storeId,
          saleId: saleRef,
          deviceId: input.posDeviceId,
          actorUserId,
          requestId: input.requestId ?? null,
        });

        // RT-427 (DC-2 / DC-6): the void's compensating Inventory Effects, in
        // this transaction with its intent below. A no-op while the tenant's
        // sale effects are OFF and the sale has none.
        const scope = { tenantId, storeId, saleId: saleRef };
        effects.add(await writeVoidEffects(client, { ...scope, voidId: row.id }), { ...scope, eventRefId: row.id });

        // 015 posting trigger (reversal): a void terminal event just landed.
        // Emit `erpnext.posting.requested` IN-TRANSACTION, atomic with the
        // sale_voids insert, so the void becomes eligible for a REVERSING ERPNext
        // document (012 O-4). `source_ref_id` is the VOID row's OWN id (not the
        // sale's) — the REVERSAL-CARDINALITY anchor (data-model §5), so a sale
        // both voided and refunded yields two distinct posting rows. ONLY the
        // created path emits (the dedup-replay branch returned above), so a
        // re-delivery does NOT double-emit; downstream the O-3 unique
        // (tenant_id, source_ref_id) keeps the consumer insert idempotent.
        await emit(client, {
          eventType: OUTBOX_EVENT_TYPES.ERPNEXT_POSTING_REQUESTED,
          tenantId,
          storeId,
          payload: {
            sale_id: saleRef,
            store_id: storeId,
            kind: "reversal",
            source_ref_id: row.id,
          },
          correlationId: null,
        });

        return {
          projection: toTerminalEvent("void", row.id, saleRef, row.voided_at, null, null),
          created: true,
          audit: {
            approver_user_id: approval.approverUserId,
            requester_user_id: approval.requesterUserId,
            approval_id: approval.approvalId,
            policy_version: approval.policyVersion,
          },
        };
      },
    );
    effects.flush();
    return result;
  }

  /**
   * Record a refund terminal event (US4 / T058).
   *
   * Same shape + invariants as `recordVoid` — a SEPARATE append-only
   * `sale_refunds` record, never mutating the sale (§X); object-safety
   * non-disclosing 404 (FR-014); idempotent on the refund's own provenance with
   * the cross-sale-collision guard (FR-013). Additionally preserves the
   * POS-reported refund amount VERBATIM (FR-012/030) — the SaaS stores it as-is
   * and never rewrites it. `refunded_at` is the DB server clock.
   */
  async recordRefund(input: RecordRefundInput): Promise<TerminalEventResult> {
    const { tenantId, storeId, actorUserId, saleRef, body } = input;
    const payloadHash = sha256CanonicalHex(body);
    return await runWithTenantContext(
      this.pool,
      { tenantId, isPlatformAdmin: false },
      async (client): Promise<TerminalEventResult> => {
        // RT-787 (R-5): a legacy refund counts against the sale's cash pool, so
        // it takes the same `sales` row lock as a return's allocation check.
        const sale = await client.query<{ id: string; responsibility_count: number }>(
          `SELECT id, responsibility_count FROM sales WHERE id = $1 AND store_id = $2 FOR UPDATE`,
          [saleRef, storeId],
        );
        if (!sale.rows[0]) {
          throw new SaleNotFoundError();
        }

        // RT-577: a refund recorded before the RT-577 runtime replays BEFORE the
        // credit refusal, so a stored result is never turned into a 403.
        const prior = await replayRefundByProvenance(client, tenantId, body, saleRef);
        if (prior) return prior;
        assertNotCreditSale({ responsibilityCount: Number(sale.rows[0].responsibility_count) });

        const eventId = newId();
        const inserted = await client.query<{
          id: string;
          refunded_at: Date;
          pos_refund_amount: string;
          currency_code: string;
        }>(
          `INSERT INTO sale_refunds
             (id, sale_id, tenant_id, store_id, pos_refund_amount, currency_code,
              source_system, external_id, payload_hash, created_by)
           VALUES ($1, $2, $3, $4, $5::numeric, $6, $7, $8, $9, $10)
           ON CONFLICT (tenant_id, source_system, external_id) DO NOTHING
           RETURNING id, refunded_at, pos_refund_amount, currency_code`,
          [
            eventId,
            saleRef,
            tenantId,
            storeId,
            body.posRefundAmount,
            body.currencyCode,
            body.sourceSystem,
            body.externalId,
            payloadHash,
            actorUserId,
          ],
        );

        if (inserted.rows.length === 0) {
          // The same provenance was recorded concurrently: resolve it like a replay.
          const winner = await replayRefundByProvenance(client, tenantId, body, saleRef);
          if (!winner) {
            throw new Error("refund conflict but no existing terminal event found");
          }
          return winner;
        }

        const row = inserted.rows[0]!;

        // 015 posting trigger (reversal): a refund terminal event just landed.
        // Same posture as recordVoid — emit IN-TRANSACTION with source_ref_id =
        // the REFUND row's OWN id, so two partial refunds of one sale each get a
        // distinct posting row (REVERSAL-CARDINALITY, data-model §5). Created
        // path only; idempotent downstream via the O-3 unique.
        await emit(client, {
          eventType: OUTBOX_EVENT_TYPES.ERPNEXT_POSTING_REQUESTED,
          tenantId,
          storeId,
          payload: {
            sale_id: saleRef,
            store_id: storeId,
            kind: "reversal",
            source_ref_id: row.id,
          },
          correlationId: null,
        });

        return {
          projection: toTerminalEvent(
            "refund",
            row.id,
            saleRef,
            row.refunded_at,
            row.pos_refund_amount,
            row.currency_code,
          ),
          created: true,
        };
      },
    );
  }
}

function toBody(
  row: SaleRow,
  lines: ReadonlyArray<SaleLineRow>,
  tenders: ReadonlyArray<SaleTenderRow>,
  responsibilities: ReadonlyArray<SaleResponsibilityRow>,
): SaleProjection {
  return {
    saleRef: row.id,
    storeId: row.store_id,
    currencyCode: row.currency_code,
    posTotal: row.pos_total,
    occurredAt: row.occurred_at.toISOString(),
    receivedAt: row.received_at.toISOString(),
    businessDate:
      typeof row.business_date === "string"
        ? row.business_date
        : new Date(row.business_date).toISOString().slice(0, 10),
    processedAt: row.processed_at ? row.processed_at.toISOString() : null,
    sourceClockAt: row.source_clock_at ? row.source_clock_at.toISOString() : null,
    sourceSystem: row.source_system,
    externalId: row.external_id,
    mismatchFlag: row.mismatch_flag ?? false,
    syncStatus: row.sync_status,
    voided: row.voided,
    lines: lines.map((l) => ({
      lineRef: l.line_ref,
      lineName: l.line_name,
      unitPrice: l.unit_price,
      currencyCode: l.currency_code,
      quantity: l.quantity,
      lineAmount: l.line_amount,
      taxAmount: l.tax_amount,
      unit: l.unit,
      tenantProductRef: l.tenant_product_ref,
      returnedQuantity: l.returned_quantity,
      returnableQuantity: l.returnable_quantity,
      ...lineTrackingField(l),
      ...linePromotionField(l),
      ...lineSellerField(l),
      ...lineDiscountField(l),
    })),
    tenders: tenders.map((t) => ({
      method: t.method,
      amount: t.amount,
      ...(t.reference === null ? {} : { reference: t.reference }),
      ...(t.tender_ref === null ? {} : { tenderRef: t.tender_ref }),
      ...(t.sequence === null ? {} : { sequence: t.sequence }),
      ...(t.redemption_id === null ? {} : { redemptionId: t.redemption_id }),
      ...((t.received_by_user_id ?? null) === null ? {} : { receivedByUserId: t.received_by_user_id! }),
    })),
    ...responsibilitiesField(responsibilities),
    safetyRevision: (row.safety_revision ?? null) === null ? null : Number(row.safety_revision),
    safetySyncedAt: row.safety_synced_at ? row.safety_synced_at.toISOString() : null,
  };
}

/** RT-1337: a line's `promotion` echo, only when it was captured with an automatic-offer fact. */
function linePromotionField(l: SaleLineRow): { promotion?: SaleLinePromotionProjection } {
  // `?? null`: a unit-test row double may omit the promotion keys.
  if ((l.promotion_offer_id ?? null) === null) return {};
  return {
    promotion: {
      offerId: l.promotion_offer_id!,
      offerVersion: l.promotion_offer_version!,
      packRevision: Number(l.promotion_pack_revision),
      discountAmount: l.promotion_discount_amount!,
    },
  };
}

/** RT-1565: a line's `seller` echo, only when it was captured with one (the snapshot is whole or absent). */
function lineSellerField(l: SaleLineRow): { seller?: SaleLineSellerProjection } {
  const userId = l.seller_user_id ?? null;
  if (userId === null) return {};
  return { seller: { userId, storeId: l.seller_store_id!, roleId: l.seller_role_id! } };
}

/** RT-451 S3: a line's `tracking` echo, only when it was captured with a snapshot. */
function lineTrackingField(l: SaleLineRow): { tracking?: SaleLineTrackingProjection } {
  // `?? null`: a unit-test row double may omit the tracking keys.
  const identityId = l.tracking_identity_id ?? null;
  const code = l.tracking_code ?? null;
  const selection = l.tracking_selection ?? null;
  if (identityId === null || code === null || selection === null) return {};
  return {
    tracking: {
      identityId,
      code,
      expiryDate: l.tracking_expiry_date ?? null,
      selection,
      validationId: l.tracking_validation_id ?? null,
    },
  };
}


/**
 * The capture as ONE step on the caller's transaction client (`captureSale`
 * opens the transaction; RT-1312 slice C, the Console repair of a quarantined
 * sale, runs it inside its own so the capture and the item's resolution commit
 * together). A refusal throws; the caller decides what rolls back. Returns the
 * sale's id and whether this call created it (false: a provenance replay).
 */
export async function captureSaleInTransaction(
  client: PoolClient,
  input: CaptureSaleInput,
): Promise<{ saleId: string; created: boolean; discountFindings?: DiscountApproverChecks["findings"] }> {
  const { tenantId, storeId, actorUserId, body } = input;
  const payloadHash = sha256CanonicalHex(body);
  const tenders = body.tenders ?? [];
  const responsibilities = body.responsibilities ?? [];

  const mismatchFlag = await validateSaleTotals(client, body);
  // UUIDv7 (time-ordered) via the shared id policy — fact tables are
  // high-write, so v7 B-tree locality matters; matches reconciliation.
  const saleId = newId();
  const storeTimezone = await resolveStoreTimezone(client, storeId);
  // RT-451 S3: tracked selling (gate AND tenant switch), the per-product
  // capture/profile lock, and the G7-9 classification, all before the
  // header so the sale's tracking status is written with it.
  const tracking = await prepareCaptureTracking(client, { tenantId, storeId, storeTimezone, body });
  const header = { saleId, payloadHash, mismatchFlag, storeTimezone, trackingStatus: tracking.status };
  const inserted = await insertSaleHeader(client, input, header);

  if (!inserted) {
    return resolveReplay(client, { tenantId, storeId, body, payloadHash, tenders, responsibilities });
  }

  // A FIRST capture from here: every refusal throws and rolls the
  // transaction back, so the sales row is not kept and nothing is
  // recorded.
  const promotions = await assertFirstCaptureAccepted(client, {
    scope: { tenantId, storeId },
    actorUserId,
    authPath: input.authPath,
    body,
    tenders,
    responsibilities,
  });
  // RT-1565: after every earlier refusal; a refused seller or receiver is a 422 and nothing is recorded.
  const attribution = await resolveSaleAttribution(
    client,
    { tenantId, storeId, occurredAt: body.occurredAt },
    input.attribution ?? NO_ATTRIBUTION,
  );
  // 0161 (owner decision 2026-12-09): each discounted line's approver check, frozen here, never on a replay.
  const approvers = await checkLineDiscountApprovers(client, {
    scope: { tenantId, storeId },
    operatorUserId: input.tillOperatorUnknown === true ? undefined : actorUserId,
    lines: body.lines,
  });
  await insertCaptureRows(client, {
    saleId,
    tenantId,
    storeId,
    actorUserId,
    body,
    tenders,
    responsibilities,
    tracking,
    promotions,
    attribution,
    approverChecks: approvers.checks,
  });
  // ONLY the created path emits: a replay returned above, so a
  // re-delivery does NOT double-emit.
  await emitSaleCaptured(client, { saleId, tenantId, storeId });
  return { saleId, created: true, discountFindings: approvers.findings };
}

/**
 * RT-1224: the advisory comparison total (gate A.3/A.4) — the half-up sum of
 * the per-line amounts, computed by Postgres numeric, NEVER JS float. Returns
 * the `mismatch_flag`: TRUE when it differs from the POS-reported total. It
 * never refuses: the POS total is stored verbatim regardless (FR-030), and the
 * tender / coverage refusals stay in `assertFirstCaptureAccepted`, after the
 * replay branch.
 */
async function validateSaleTotals(client: PoolClient, body: CaptureSaleRequestDto): Promise<boolean> {
  const compare = await client.query<{ mismatch: boolean }>(
    `SELECT (round(SUM(amt)::numeric, 4) <> $1::numeric) AS mismatch
       FROM unnest($2::numeric[]) AS amt`,
    [body.posTotal, body.lines.map((l) => l.lineAmount)],
  );
  return compare.rows[0]?.mismatch ?? false;
}

/**
 * business_date is the occurredAt CALENDAR DATE in the STORE's timezone
 * (FR-023) — never the client clock. Resolve the store's IANA zone under
 * tenant RLS; the principal's own store always resolves (the sales FK
 * guarantees the store exists), so a miss is a misconfigured principal — fail
 * loudly, never silently default to UTC. (Stores default to 'UTC' until an
 * operator sets a real zone, so this reproduces the prior UTC behavior until
 * then.)
 */
async function resolveStoreTimezone(client: PoolClient, storeId: string): Promise<string> {
  const tz = await client.query<{ timezone: string }>(`SELECT timezone FROM stores WHERE id = $1`, [storeId]);
  const storeTimezone = tz.rows[0]?.timezone;
  if (!storeTimezone) {
    throw new Error("store timezone not resolvable for capture");
  }
  return storeTimezone;
}


/**
 * The provenance already exists — a prior re-delivery or a concurrent racing
 * capture won. Resolve to that row deterministically (replay, no
 * double-apply). No line inserts: the winner already wrote them. Every check
 * here runs BEFORE `assertFirstCaptureAccepted`, so a replay never answers
 * with a first-capture refusal.
 */
async function resolveReplay(
  client: PoolClient,
  replay: {
    readonly tenantId: string;
    readonly storeId: string;
    readonly body: CaptureSaleRequestDto;
    readonly payloadHash: string;
    readonly tenders: ReadonlyArray<SaleTenderDto>;
    readonly responsibilities: ReadonlyArray<SaleResponsibilityDto>;
  },
): Promise<{ saleId: string; created: false }> {
  const winner = await client.query<{
    id: string;
    store_id: string;
    tender_count: number;
    responsibility_count: number;
    payload_hash: string;
  }>(
    `SELECT id, store_id, tender_count, responsibility_count, payload_hash FROM sales
      WHERE tenant_id = $1 AND source_system = $2 AND external_id = $3
      LIMIT 1`,
    [replay.tenantId, replay.body.sourceSystem, replay.body.externalId],
  );
  const winnerRow = winner.rows[0];
  if (!winnerRow) {
    throw new Error("dedup conflict but no existing sale row found");
  }
  // The provenance belongs to a sale in another store of this tenant:
  // non-disclosing, exactly as before RT-77 (the store-scoped read would not
  // find it). Checked BEFORE the hash and tender compares so a replay can
  // never probe another store's payload or tenders.
  if (winnerRow.store_id !== replay.storeId) throw new SaleNotFoundError();
  // RT-1206 (RT-148 owner ruling 2026-10-02): a replay whose hashed body
  // differs from the stored one is a different payload (409), never the
  // stored sale. After the store check (non-disclosure) and before the tender
  // and responsibility compares, which stay as defence in depth; the
  // persisted hash bytes are unchanged.
  if (winnerRow.payload_hash !== replay.payloadHash) {
    throw new SalePayloadReplayConflictError(winnerRow.id);
  }
  // RT-77: a replay that adds, drops or changes tenders is a different
  // payload (409). Only the tender set is compared (RT-77 10509).
  await assertSameTenders(client, winnerRow, replay.tenders);
  // RT-418: and the responsibilities (payer, amount, sequence). Every RT-418
  // refusal comes after this, so a stored credit sale replays even if its
  // payer, its operator's role or the path changed.
  await assertSameResponsibilities(client, winnerRow, replay.responsibilities);
  return { saleId: winnerRow.id, created: false };
}

/** RT-1224: a first capture's child rows — the line snapshot, then its tenders and responsibilities. */
async function insertCaptureRows(
  client: PoolClient,
  sale: {
    readonly saleId: string;
    readonly tenantId: string;
    readonly storeId: string;
    readonly actorUserId: string;
    readonly body: CaptureSaleRequestDto;
    readonly tenders: ReadonlyArray<SaleTenderDto>;
    readonly responsibilities: ReadonlyArray<SaleResponsibilityDto>;
    readonly tracking: CaptureTracking;
    /** RT-1337: the automatic-offer facts to store, or null when no line carries one. */
    readonly promotions: PromotionPlan | null;
    /** RT-1565: the checked sellers (per line) and receivers (per tender), in body order. */
    readonly attribution: ResolvedSaleAttribution;
    readonly approverChecks: DiscountApproverChecks["checks"];
  },
): Promise<void> {
  const { saleId, tenantId, storeId, body, tenders, responsibilities, tracking, attribution } = sale;
  const lineIds = await insertSaleLines(client, {
    saleId,
    tenantId,
    storeId,
    lines: body.lines,
    classes: tracking.classes,
    sellers: attribution.lineSellers,
    approverChecks: sale.approverChecks,
  });
  // RT-1337: the frozen automatic-offer facts (and the OD-9 review flag), once the lines exist.
  if (sale.promotions !== null) {
    await writeSalePromotions(client, { saleId, tenantId, storeId, actorUserId: sale.actorUserId }, lineIds, sale.promotions);
  }
  // RT-1151 (RT-282 PR-07): each line's pricing provenance, verbatim, when the till sent one.
  await writeSaleLinePricingProvenance(client, { saleId, tenantId, storeId }, lineIds, body.lines);
  // RT-451 S3: the row-2 and row-3 findings, in the capture transaction.
  await writeSaleLineFindings(
    client,
    { tenantId, storeId, saleId, businessDate: tracking.businessDate, occurredAt: body.occurredAt },
    body.lines.flatMap((line, i) => {
      const c = tracking.classes[i];
      if (c?.trackingClass !== "flagged" || line.tracking === undefined || line.tenantProductRef === undefined) return [];
      return [{ saleLineId: lineIds[i]!, productId: line.tenantProductRef, identityId: line.tracking.identityId, findings: c.findings }];
    }),
  );
  if (tenders.length > 0) {
    await insertTenders(client, {
      saleId,
      tenantId,
      storeId,
      currencyCode: body.currencyCode,
      tenders,
      receivers: attribution.tenderReceivers,
    });
  }
  if (responsibilities.length > 0) {
    await insertResponsibilities(client, { saleId, tenantId, storeId, responsibilities });
  }
}

/**
 * Emit the `sale.captured` outbox event IN-TRANSACTION, atomic with the sale
 * + sale_lines inserts (the inventory-service precedent). The worker-side
 * `SaleCapturedConsumer` bridges this row to the "sale-processing" BullMQ
 * queue. Called ONLY on the created path of `captureSale`.
 *
 * Payload is IDs-only (`sale_id` / `store_id`, both uuid) — NO money, line
 * amounts, or PII (FR-042 / FR-092), matching the consumer's Zod schema. The
 * emit runs under the same tenant GUC as the inserts (the caller is inside
 * `runWithTenantContext` with `tenantId`), so the outbox RLS WITH CHECK
 * passes. A failing emit ROLLS BACK the whole capture — the sale and its
 * event commit together or not at all.
 *
 * `correlationId` is null: `CaptureSaleInput` carries no correlation id
 * (unlike the inventory movement path), so there is none to forward.
 */
async function emitSaleCaptured(
  client: PoolClient,
  sale: { readonly saleId: string; readonly tenantId: string; readonly storeId: string },
): Promise<void> {
  await emit(client, {
    eventType: OUTBOX_EVENT_TYPES.SALE_CAPTURED,
    tenantId: sale.tenantId,
    storeId: sale.storeId,
    payload: { sale_id: sale.saleId, store_id: sale.storeId },
    correlationId: null,
  });
}

/**
 * The refusals of a FIRST capture, in the contract's order (sales.yaml
 * 1.10.0 CaptureForbidden / CaptureUnprocessable), all after the replay
 * branch so a replay never answers with one of them:
 *   1. RT-418 credit: on the device path the offline 422; on the envelope
 *      path the role 403 (the operator's current standing);
 *   2. coverage, in Postgres numeric (never JS float): RT-77 (RT-10 D1)
 *      without responsibilities, tenders sum to posTotal exactly; RT-418 with
 *      them, sum(tenders) (absent = 0) + sum(responsibilities) = posTotal;
 *   3. RT-1114 (RT-1098 R-4a): every voucher tender names a live, unused
 *      redemption of this tenant and store, for exactly its amount;
 *   4. RT-105 (RT-87 decision D): the line price invariant, or the line could
 *      never be returned exactly (a replay of a sale captured before RT-105
 *      still resolves, 200); RT-1337: and an automatic-offer `promotion`'s
 *      arithmetic against the cited offer version (OD-9);
 *   5. RT-418: every payer is billable for this sale.
 */
async function assertFirstCaptureAccepted(
  client: PoolClient,
  capture: {
    readonly scope: { readonly tenantId: string; readonly storeId: string };
    readonly actorUserId: string;
    readonly authPath: "envelope" | "device";
    readonly body: CaptureSaleRequestDto;
    readonly tenders: ReadonlyArray<SaleTenderDto>;
    readonly responsibilities: ReadonlyArray<SaleResponsibilityDto>;
  },
): Promise<PromotionPlan | null> {
  const { scope, body, tenders, responsibilities } = capture;
  const credit = responsibilities.length > 0;
  if (credit && capture.authPath === "device") throw new SaleResponsibilityOfflineRefusedError();
  if (credit) await assertCreditOperatorEligible(client, scope, capture.actorUserId);

  if (credit) await assertResponsibilityCoverage(client, { tenders, responsibilities, posTotal: body.posTotal });
  else if (tenders.length > 0) await assertTendersMatchTotal(client, tenders, body.posTotal);

  // RT-1114: after the coverage rule; a no-op unless a voucher tender is present.
  await assertVoucherTendersRedeemed(client, { ...scope, currencyCode: body.currencyCode, tenders });

  if (findLinePricingViolation(body.lines) !== null) throw new SaleLinePricingInvalidError();
  // RT-1337 (OD-9): the cited offer version and Pack revision must exist and the percent must hold (422);
  // a rule-level difference is accepted and flagged after the lines are written.
  const promotions = await planSalePromotions(client, scope, body);

  if (credit) await assertResponsibilityPayersEligible(client, scope, responsibilities);
  return promotions;
}


/** Build the `SaleTerminalEvent` wire projection for a void/refund event. */
