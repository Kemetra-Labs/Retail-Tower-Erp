/**
 * posting-resolution.writer.ts — shared write helpers for the posting
 * reconciliation surfaces (RT-333): the operator resolution freeze, the
 * caller's store-write scope check and the in-transaction audit insert.
 *
 * Used by the 017 repair (`ErpnextReconciliationService.repairPosting`) and the
 * RT-333 re-resolution (`ErpnextPostingReResolutionService`). Every function
 * runs on the caller's tenant-scoped client inside its transaction.
 */
import type { PoolClient } from "pg";

import {
  EXPIRED_HOLD_WAS_RELEASED_SQL,
  RESOLUTION_TRACKING_COLUMNS,
  resolutionTrackingJoin,
  resolutionTrackingSelect,
  resolutionTrackingSelectReleasingExpired,
} from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";

import { readVatTreatments } from "../../catalog";
import type { MembershipRepository } from "../../context/membership.repository";
import type { ResolvedContext } from "../../context/types";
import { callerStoreScope, inStoreScope } from "../../context/operator-store-scope";
import { firstResponsibilityPayerRefSql, saleLinesRelationSql } from "../../sales";

export interface FreezeResolutionInput {
  readonly tenantId: string;
  readonly intentId: string;
  readonly kind: "sale_post" | "reversal";
  readonly saleId: string;
  readonly storeId: string;
  /** RTV-118: drop the `expired` hold of a line whose date was corrected in both systems. */
  readonly releaseExpiredHold?: boolean;
  /** RTV-133: read every line's VAT category again, also one that could be posted. */
  readonly readVatTreatmentAgain?: boolean;
}

export interface AuditEventInput {
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly metadata: Record<string, unknown>;
}

/**
 * Write resolution version n+1 (`resolved_by = 'operator'`) for a posting
 * intent — an explicit, audited re-resolution before any ERP side effect (ERP
 * Integration baseline). A reversal copies its sale's `sale_post` current
 * resolution (original lineage); otherwise the current maps are read. Each
 * INSERT is all-or-nothing over the sale lines (the worker's
 * `freezeResolution` copy — SQL is duplicated per package; the tracking
 * fragment is shared through `@data-pulse-2/db`). RT-418: each line
 * also freezes the payer's ERPNext Customer link as it is NOW
 * (`payer_external_ref`; a reversal copies its sale's). RT-451 S6 (0095):
 * each line also re-freezes its tracking from the edge map as it is NOW
 * (`resolutionTrackingJoin`; a reversal copies its sale's), so re-resolving a
 * row-3 intent held as `edge_map_missing` once the edge map is repaired
 * releases it ("an edge map is repaired and re-posted", G7-9), while an
 * `expired` hold stays unless `releaseExpiredHold` (RTV-118: the owner's
 * release once the date is corrected in both systems). RTV-133 (0194): a line
 * keeps the VAT category of its previous version when it could be posted
 * (`standard`, `zero_rated`, `exempt`), so a later change of the product does
 * not touch it; any other is read again as it is NOW, and all of them with
 * `readVatTreatmentAgain`. A reversal copies its sale's. Returns the new
 * version, or null when nothing could be frozen. The caller points the row at it.
 */
export async function freezeOperatorResolution(
  client: PoolClient,
  input: FreezeResolutionInput,
): Promise<number | null> {
    const next = await client.query<{ v: number }>(
      `SELECT COALESCE(MAX(resolution_version), 0) + 1 AS v
         FROM erpnext_posting_resolution WHERE intent_id = $1`,
      [input.intentId],
    );
    const version = next.rows[0]!.v;
    let written = 0;
    if (input.kind === "reversal") {
      const copied = await client.query(
        `INSERT INTO erpnext_posting_resolution
           (tenant_id, intent_id, resolution_version, sale_line_id,
            erpnext_item_ref, item_map_id, warehouse_ref, warehouse_map_id, resolved_by,
            payer_external_ref, ${RESOLUTION_TRACKING_COLUMNS}, vat_treatment)
         SELECT $1, $2, $3, r.sale_line_id,
                r.erpnext_item_ref, r.item_map_id, r.warehouse_ref, r.warehouse_map_id, 'operator',
                r.payer_external_ref, r.tracking_mode, r.tracking_identity_id,
                r.erpnext_batch_ref, r.erp_hold_cause, r.vat_treatment
           FROM erpnext_posting_status sp
           JOIN erpnext_posting_resolution r
             ON r.intent_id = sp.id AND r.resolution_version = sp.current_resolution_version
          WHERE sp.tenant_id = $1 AND sp.kind = 'sale_post'
            AND sp.sale_id = $4 AND sp.source_ref_id = $4`,
        [input.tenantId, input.intentId, version, input.saleId],
      );
      written = copied.rowCount ?? 0;
    }
    if (written === 0) {
      const vatTreatments = await saleVatTreatments(client, input);
      const resolved = await client.query(
        `INSERT INTO erpnext_posting_resolution
           (tenant_id, intent_id, resolution_version, sale_line_id,
            erpnext_item_ref, item_map_id, warehouse_ref, warehouse_map_id, resolved_by,
            payer_external_ref, ${RESOLUTION_TRACKING_COLUMNS}, vat_treatment)
         SELECT $1, $2, $3, sl.id, m.erpnext_item_ref, m.id,
                w.erpnext_warehouse_ref, w.id, 'operator',
                ${firstResponsibilityPayerRefSql("$4")},
                ${input.releaseExpiredHold ? resolutionTrackingSelectReleasingExpired("sl", "$1") : resolutionTrackingSelect},
                CASE WHEN NOT $7::boolean AND prev.vat_treatment IN ('standard', 'zero_rated', 'exempt')
                     THEN prev.vat_treatment ELSE COALESCE($6::jsonb ->> sl.tenant_product_ref::text, 'unclassified') END
           FROM ${saleLinesRelationSql("sl")}
           JOIN erpnext_warehouse_map w
             ON w.store_id = $5 AND w.purpose = 'stock' AND w.retired_at IS NULL
           JOIN erpnext_item_map m
             ON m.tenant_product_id = sl.tenant_product_ref
            AND m.state = 'confirmed' AND m.retired_at IS NULL
           ${resolutionTrackingJoin("sl")}
           LEFT JOIN erpnext_posting_resolution prev
             ON prev.intent_id = $2 AND prev.resolution_version = $3 - 1 AND prev.sale_line_id = sl.id
          WHERE sl.sale_id = $4
            AND NOT EXISTS (
              SELECT 1 FROM ${saleLinesRelationSql("ul")}
                LEFT JOIN erpnext_item_map um
                  ON um.tenant_product_id = ul.tenant_product_ref
                 AND um.state = 'confirmed' AND um.retired_at IS NULL
               WHERE ul.sale_id = $4
                 AND (ul.tenant_product_ref IS NULL OR um.id IS NULL))`,
        [
          input.tenantId,
          input.intentId,
          version,
          input.saleId,
          input.storeId,
          vatTreatments,
          input.readVatTreatmentAgain === true,
        ],
      );
      written = resolved.rowCount ?? 0;
    }
    return written > 0 ? version : null;
}

/** RTV-118: the current version already offers a line recorded as expired. */
export async function expiredHoldWasReleased(client: PoolClient, intentId: string): Promise<boolean> {
  return (await client.query(EXPIRED_HOLD_WAS_RELEASED_SQL, [intentId])).rows.length > 0;
}

/** The freeze an operator's repair or re-resolve of one intent asks for. */
export function freezeInputOf(
  request: { readonly tenantId: string; readonly workItemRef: string; readonly readVatTreatmentAgain?: boolean },
  row: { readonly kind: FreezeResolutionInput["kind"]; readonly sale_id: string; readonly store_id: string },
): FreezeResolutionInput {
  return {
    tenantId: request.tenantId,
    intentId: request.workItemRef,
    kind: row.kind,
    saleId: row.sale_id,
    storeId: row.store_id,
    readVatTreatmentAgain: row.kind === "sale_post" && request.readVatTreatmentAgain === true,
  };
}

/** RTV-133: the VAT category of each product of the sale, at the sale's store, as it is now. */
async function saleVatTreatments(client: PoolClient, input: FreezeResolutionInput): Promise<string> {
  const products = await client.query<{ id: string }>(
    `SELECT DISTINCT sl.tenant_product_ref::text AS id FROM ${saleLinesRelationSql("sl")}
      WHERE sl.sale_id = $1 AND sl.tenant_product_ref IS NOT NULL`,
    [input.saleId],
  );
  return readVatTreatments(client, {
    tenantId: input.tenantId,
    storeId: input.storeId,
    productIds: products.rows.map((p) => p.id),
  });
}

/** The caller may write to this (non-deleted) store (RT-191 store scope). */
export async function isStoreWritable(
  client: PoolClient,
  memberships: MembershipRepository,
  input: { readonly tenantId: string; readonly context: ResolvedContext },
  storeId: string,
): Promise<boolean> {
  const scope = await callerStoreScope(client, memberships, input);
  if (!inStoreScope(scope, storeId)) return false;
  const store = await client.query<{ id: string }>(
    `SELECT id FROM stores WHERE id = $1 AND deleted_at IS NULL`,
    [storeId],
  );
  return store.rows.length > 0;
}

/** Shared in-transaction platform audit insert (FR-014; same tx client, no PII). */
export async function insertAuditEvent(
  client: PoolClient,
  tenantId: string,
  actorUserId: string,
  opts: AuditEventInput,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (id, actor_user_id, tenant_id, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [newId(), actorUserId, tenantId, opts.action, opts.targetType, opts.targetId, JSON.stringify(opts.metadata)],
  );
}
