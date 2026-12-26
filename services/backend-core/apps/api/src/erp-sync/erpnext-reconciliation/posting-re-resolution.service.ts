/**
 * ErpnextPostingReResolutionService — RT-333 operator re-resolution of a
 * pending posting intent (RT-326 decision 3).
 *
 * ERP Integration baseline: "If an incorrect mapping is discovered before any
 * ERP side effect, an explicit audited re-resolution may create a new
 * resolution version and controlled retry." The operator fixes the mapping,
 * then re-resolves the intent: Backend-Core writes resolution v(n+1)
 * (`resolved_by = 'operator'`) from the CURRENT maps, points the row at it and
 * re-heads its sequence so the connector is offered it again — all with an
 * `audit_events` row in the same transaction.
 *
 * Only a `pending` intent can be re-resolved: a `posted` row has an ERP side
 * effect (reconciliation, never a remap) and a dead-letter goes through repair.
 * A reversal is never re-resolved: it must credit exactly what its sale posted,
 * so its frozen refs are the sale's lineage, not the current maps. Neither is a
 * sale that already has a reversal intent — that reversal's copy is pinned to
 * the sale's current version.
 * A connector post that raced the re-resolution echoes the superseded version
 * on its ack and is recorded for reconciliation, never as posted (RT-332).
 *
 * RTV-118: a sale held because its batch was expired is released by this same
 * operation, by the owner only, once the date is corrected in Retail Tower AND
 * in ERPNext. Until then it is refused with the reason, never recorded as done.
 * A pending credit note of that sale (a void or return made while it was held)
 * is re-frozen from the released version, after the sale.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";

import { PG_POOL } from "../../database";
import { MembershipRepository } from "../../context/membership.repository";
import { isVatLineTreatmentEnabled } from "../erpnext-posting/vat-line-treatment-gate";
import { RepairNotFoundError, type RepairPostingInput } from "./erpnext-reconciliation.service";
import { readTrackedSellingOn } from "../../inventory";
import { expiredHeldSales, type ExpiredHeldNextStep } from "./expired-held-postings";
import {
  expiredHoldWasReleased,
  freezeInputOf,
  freezeOperatorResolution,
  insertAuditEvent,
  isStoreWritable,
} from "./posting-resolution.writer";

type ReResolveRefusal =
  | "not_re_resolvable"
  | "tracked_selling_off"
  | "expired_release_owner_only"
  | "batch_expired_in_retail_tower"
  | "batch_expired_in_erpnext"
  | "erpnext_batch_expiry_unknown"
  | "batch_not_linked_to_erpnext";

const EXPIRED_REFUSALS: Readonly<Record<ExpiredHeldNextStep, readonly [ReResolveRefusal, string]>> = {
  await_erpnext_date: [
    "erpnext_batch_expiry_unknown",
    "ERPNext has not reported this batch's expiry date yet; wait for the next stock run",
  ],
  correct_in_erpnext: [
    "batch_expired_in_erpnext",
    "ERPNext still has the batch expired on the sale date; correct the date on the Batch in ERPNext, then wait for a stock run",
  ],
  correct_in_retail_tower: [
    "batch_expired_in_retail_tower",
    "Retail Tower still has the batch expired on the sale date; correct its expiry date",
  ],
  await_batch_link: [
    "batch_not_linked_to_erpnext",
    "another line's batch is not linked to an ERPNext Batch yet, so ERPNext is not offered this sale",
  ],
  release: ["expired_release_owner_only", "only the owner can release a sale of an expired batch"],
};

/** The 409: the intent is not re-resolvable in its current state. */
export class ReResolveConflictError extends Error {
  constructor(
    message: string,
    readonly code: ReResolveRefusal = "not_re_resolvable",
  ) {
    super(message);
    this.name = "ReResolveConflictError";
  }
}

/** The re-resolution record returned to the operator. */
export interface RecordedReResolution {
  readonly workItemRef: string;
  readonly resolutionVersion: number;
  readonly previousResolutionVersion: number | null;
  readonly recordedAt: string;
}

interface IntentRow {
  readonly status: string;
  readonly kind: "sale_post" | "reversal";
  readonly sale_id: string;
  readonly store_id: string;
  readonly current_resolution_version: number | null;
}

@Injectable()
export class ErpnextPostingReResolutionService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  /** Re-resolve one pending posting intent from the current maps. */
  reResolvePosting(input: RepairPostingInput): Promise<RecordedReResolution> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<RecordedReResolution> => {
        // RT-456: re-resolve re-heads the feed sequence; tenant sequence lock first.
        await lockPostingFeedSequence(client, input.tenantId);
        const row = await this.lockIntent(client, input);
        if (row.status !== "pending") {
          throw new ReResolveConflictError(
            `only a pending posting intent can be re-resolved (this one is ${row.status})`,
          );
        }
        const heldExpired = await hasExpiredHold(client, input.workItemRef, row.current_resolution_version);
        await assertNoReversalLineage(client, row, heldExpired);
        const releaseExpiredHold = heldExpired
          ? await this.isOwner(client, input)
          : await expiredHoldWasReleased(client, input.workItemRef);
        const version = await freezeOperatorResolution(client, { ...freezeInputOf(input, row), releaseExpiredHold });
        if (version === null) {
          throw new ReResolveConflictError("the current mappings do not resolve this posting intent");
        }
        if (heldExpired) await assertExpiredHoldReleased(client, input, version);
        await assertResolutionChanged(client, input.workItemRef, version, row.current_resolution_version);
        const recorded = await this.record(client, input, version, row.current_resolution_version, heldExpired);
        if (heldExpired) await releaseCreditNotes(client, input, row);
        return recorded;
      },
    );
  }

  /** RTV-118: the release is the owner's (a platform admin passes, as on every owner-only route). */
  private async isOwner(client: PoolClient, input: RepairPostingInput): Promise<boolean> {
    if (input.context.isPlatformAdmin) return true;
    const role = await this.memberships.findRoleCodeForUserInTenant(input.actorUserId, input.tenantId, client);
    return role === "owner";
  }

  /** FOR UPDATE: serializes against a concurrent ack / repair of the same row. */
  private async lockIntent(client: PoolClient, input: RepairPostingInput): Promise<IntentRow> {
    const cur = await client.query<IntentRow>(
      `SELECT status, kind, sale_id, store_id, current_resolution_version
         FROM erpnext_posting_status
        WHERE id = $1
        FOR UPDATE`,
      [input.workItemRef],
    );
    const row = cur.rows[0];
    // A work item of a store outside the caller's scope (or of a deleted store)
    // is indistinguishable from a missing one (RT-191, non-disclosing).
    if (!row || !(await isStoreWritable(client, this.memberships, input, row.store_id))) {
      throw new RepairNotFoundError();
    }
    return row;
  }

  /** Point the row at the new version, re-head it with a fresh retry budget, and audit — same transaction. */
  private async record(
    client: PoolClient,
    input: RepairPostingInput,
    version: number,
    previous: number | null,
    releasedExpiredHold: boolean,
  ): Promise<RecordedReResolution> {
    const r = await client.query<{ updated_at: Date }>(
      `UPDATE erpnext_posting_status
          SET current_resolution_version = $2, sequence = DEFAULT, retry_count = 0,
              updated_at = now()
        WHERE id = $1
        RETURNING updated_at`,
      [input.workItemRef, version],
    );
    await insertAuditEvent(client, input.tenantId, input.actorUserId, {
      action: "erpnext_reconciliation.posting.re_resolved",
      targetType: "erpnext_posting_status",
      targetId: input.workItemRef,
      metadata: {
        resolution_version: version,
        previous_resolution_version: previous,
        ...(releasedExpiredHold ? { released_expired_hold: true } : {}),
        ...(input.readVatTreatmentAgain === true ? { vat_treatment_read_again: true } : {}),
      },
    });
    return {
      workItemRef: input.workItemRef,
      resolutionVersion: version,
      previousResolutionVersion: previous,
      recordedAt: r.rows[0]!.updated_at.toISOString(),
    };
  }
}

/**
 * A reversal, or a sale a reversal intent already copies, keeps its lineage. RTV-118: an expired-held sale never
 * reached ERPNext, so its unposted credit notes do not pin it; a posted one does.
 */
async function assertNoReversalLineage(client: PoolClient, row: IntentRow, heldExpired: boolean): Promise<void> {
  if (row.kind === "reversal") {
    throw new ReResolveConflictError(
      "a reversal follows its sale's resolution and cannot be re-resolved",
    );
  }
  const reversal = await client.query(
    `SELECT 1 FROM erpnext_posting_status
      WHERE sale_id = $1 AND kind = 'reversal'
        AND (NOT $2::boolean OR status IN ('posted', 'verified_noop'))
      LIMIT 1`,
    [row.sale_id, heldExpired],
  );
  if (reversal.rows.length > 0) {
    throw new ReResolveConflictError(
      "this sale already has a reversal intent pinned to its current resolution",
    );
  }
}

async function hasExpiredHold(client: PoolClient, intentId: string, version: number | null): Promise<boolean> {
  if (version === null) return false;
  const r = await client.query(
    `SELECT 1 FROM erpnext_posting_resolution
      WHERE intent_id = $1 AND resolution_version = $2 AND erp_hold_cause = 'expired' LIMIT 1`,
    [intentId, version],
  );
  return r.rows.length > 0;
}

/**
 * RTV-118: success means the feed can offer the sale. Refuse (and roll the new version back) while any line is still
 * held, for this cause or another, or while tracked selling is off, which holds every tracked line.
 */
async function assertExpiredHoldReleased(
  client: PoolClient,
  input: RepairPostingInput,
  version: number,
): Promise<void> {
  if (await hasExpiredHold(client, input.workItemRef, version)) {
    // The new version is the current one for this read only; the refusal rolls it back.
    await client.query(`UPDATE erpnext_posting_status SET current_resolution_version = $2 WHERE id = $1`, [
      input.workItemRef,
      version,
    ]);
    const held = (await expiredHeldSales(client, input.tenantId, [input.workItemRef])).get(input.workItemRef);
    const [code, message] = EXPIRED_REFUSALS[held?.nextStep ?? "correct_in_retail_tower"];
    throw new ReResolveConflictError(message, code);
  }
  const otherHold = await client.query(
    `SELECT 1 FROM erpnext_posting_resolution
      WHERE intent_id = $1 AND resolution_version = $2 AND erp_hold_cause IS NOT NULL LIMIT 1`,
    [input.workItemRef, version],
  );
  if (otherHold.rows.length > 0) {
    const [code, message] = EXPIRED_REFUSALS.await_batch_link;
    throw new ReResolveConflictError(message, code);
  }
  if (!(await readTrackedSellingOn(client, input.tenantId))) {
    throw new ReResolveConflictError("tracked selling is off, so ERPNext is not offered this sale", "tracked_selling_off");
  }
}

/** RTV-118: the sale's unposted credit notes follow it to the released version, later in the feed than the sale. */
async function releaseCreditNotes(client: PoolClient, input: RepairPostingInput, sale: IntentRow): Promise<void> {
  const notes = await client.query<{ id: string }>(
    `SELECT id FROM erpnext_posting_status
      WHERE sale_id = $1 AND kind = 'reversal' AND status = 'pending'
      ORDER BY sequence FOR UPDATE`,
    [sale.sale_id],
  );
  for (const note of notes.rows) {
    const version = await freezeOperatorResolution(client, {
      tenantId: input.tenantId,
      intentId: note.id,
      kind: "reversal",
      saleId: sale.sale_id,
      storeId: sale.store_id,
    });
    if (version === null) continue;
    await client.query(
      `UPDATE erpnext_posting_status
          SET current_resolution_version = $2, sequence = DEFAULT, retry_count = 0, updated_at = now()
        WHERE id = $1`,
      [note.id, version],
    );
  }
}

/**
 * The new version must differ from the current one: an identical re-freeze would
 * only turn an in-flight post of the (still correct) current version into a
 * reconciliation case. Throwing rolls the new version back.
 *
 * RT-451 S6: the frozen tracking counts as a difference (identity, ERPNext Batch,
 * hold cause). A repaired edge map changes only the Batch and the hold, and
 * re-resolving is how a G7-9 row-3 `edge_map_missing` intent is "repaired and
 * re-posted". EXCEPT compares NULLs as equal. A version frozen before 0095
 * (`tracking_mode` NULL) compares as `none`, so re-resolving an untracked
 * intent only to add `none` is still "unchanged", while one that now freezes
 * `batch` is a change.
 *
 * RTV-133: the VAT category counts only while VAT per product is on. While it
 * is off the Connector is not told the category, so nothing would post
 * differently and the answer stays "unchanged". A line never recorded compares
 * as `unclassified`, which is what the feed would send.
 */
const RESOLUTION_COMPARED_COLUMNS =
  "sale_line_id, erpnext_item_ref, warehouse_ref, COALESCE(tracking_mode, 'none'), tracking_identity_id, erpnext_batch_ref, erp_hold_cause";
const comparedColumns = (): string =>
  isVatLineTreatmentEnabled()
    ? `${RESOLUTION_COMPARED_COLUMNS}, COALESCE(vat_treatment, 'unclassified')`
    : RESOLUTION_COMPARED_COLUMNS;

async function assertResolutionChanged(
  client: PoolClient,
  intentId: string,
  version: number,
  previous: number | null,
): Promise<void> {
  if (previous === null) return;
  const columns = comparedColumns();
  const diff = await client.query<{ changed: boolean }>(
    `SELECT EXISTS (
       (SELECT ${columns}
          FROM erpnext_posting_resolution WHERE intent_id = $1 AND resolution_version = $2
        EXCEPT
        SELECT ${columns}
          FROM erpnext_posting_resolution WHERE intent_id = $1 AND resolution_version = $3)
       UNION ALL
       (SELECT ${columns}
          FROM erpnext_posting_resolution WHERE intent_id = $1 AND resolution_version = $3
        EXCEPT
        SELECT ${columns}
          FROM erpnext_posting_resolution WHERE intent_id = $1 AND resolution_version = $2)
     ) AS changed`,
    [intentId, version, previous],
  );
  if (!diff.rows[0]!.changed) {
    throw new ReResolveConflictError("the current mappings already resolve to the frozen version");
  }
}
