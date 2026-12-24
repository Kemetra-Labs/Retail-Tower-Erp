/**
 * RT-539 — the sale-history reads (`pos-sales/sale-history.yaml`
 * 1.0.0-draft), run on the caller's tenant-scoped client.
 *
 * Isolation. Every query carries explicit `tenant_id` and `store_id`
 * predicates on top of tenant RLS: the sales RLS policies are tenant-only, so
 * the store boundary is enforced here. A cashier's visibility (OD-534-1 A) is
 * one more predicate, `created_by = the admitted cashier`, applied to the
 * list, the detail and the reprint alike, so a sale outside the caller's
 * visibility never matches: the same non-disclosing 404 as an absent ref, and
 * never a list row. Child reads (lines, tenders, void, returns) run only for a
 * sale that matched, and carry the tenant and store too.
 */
import type { PoolClient } from "pg";

import type { SaleErpPort } from "../sale-erp.port";
import { DISCOUNT_SELECT_SQL } from "../sale-line-discount";
import {
  toSaleHistoryDetail,
  type DetailLineRow,
  type DetailReturnRow,
  type DetailTenderRow,
  type DetailVoidRow,
  type SaleHistoryDetail,
  type SaleHistoryDetailRow,
} from "./sale-history.projections";
import { OCCURRED_AT_KEY_SQL, type SaleHistoryKeyset } from "./sale-history.query";
import type { ListSaleHistoryInput, SaleHistoryScope } from "./sale-history.types";

/**
 * The sale columns of a list row; `s` is `sales`. Joins add the current names. The posting state is not here: the
 * ERP side owns `erpnext_posting_status`, so {@link withSalePostingStates} adds it after the read (RT-1463).
 */
export const SALE_SELECT_SQL = `
  SELECT s.id AS sale_id, s.tender_count, s.business_date::text AS business_date, s.occurred_at,
         ${OCCURRED_AT_KEY_SQL} AS occurred_at_key,
         s.received_at, s.device_id, d.label AS device_label, s.created_by,
         u.display_name AS user_display_name, s.currency_code, s.pos_total::text AS pos_total,
         s.sync_status,
         -- RT-1061 (RT-973): read for the console item; the POS sale-history
         -- projection never emits it (its contract does not change).
         s.sync_status_version::text AS sync_status_version,
         s.receipt_sale_number, s.receipt_number, s.receipt_terminal_label,
         s.receipt_operator_display_name, s.receipt_settled_at, s.receipt_branch_name,
         s.receipt_branch_address, s.receipt_tax_registration_id,
         s.receipt_change_given::text AS receipt_change_given,
         -- Scalar LIMIT 1 probes run per row on the per-sale indexes; an
         -- EXISTS here is planned as a hashed SubPlan over the tenant's
         -- whole void / return history on every page (RT-539 DB review).
         (SELECT 1 FROM sale_voids v
           WHERE v.sale_id = s.id AND v.tenant_id = s.tenant_id LIMIT 1) IS NOT NULL AS voided,
         CASE
           WHEN (SELECT 1 FROM sale_returns r
                  WHERE r.sale_id = s.id AND r.tenant_id = s.tenant_id LIMIT 1) IS NULL THEN 'none'
           WHEN (SELECT 1 FROM sale_lines sl
                  WHERE sl.sale_id = s.id AND sl.tenant_id = s.tenant_id
                    AND sl.quantity > (SELECT COALESCE(SUM(rl.quantity), 0)
                                         FROM sale_return_lines rl WHERE rl.sale_line_id = sl.id)
                  LIMIT 1) IS NOT NULL THEN 'partial'
           ELSE 'full'
         END AS return_state
    FROM sales s
    LEFT JOIN devices d ON d.id = s.device_id
    LEFT JOIN users u ON u.id = s.created_by`;

/** A `SALE_SELECT_SQL` row before {@link withSalePostingStates} adds its posting state. */
export type WithoutSalePosting<R> = Omit<R, "erp_status" | "erp_document_ref" | "erp_closed">;

/**
 * RT-1463: each sale row with the status and document reference of its `sale_post` posting, read through the ERP
 * side's port on the same client. This is the former `LEFT JOIN erpnext_posting_status p ON p.tenant_id =
 * s.tenant_id AND p.kind = 'sale_post' AND p.source_ref_id = s.id`: a sale with no posting row reads null, and a
 * source has at most one row (`UQ_idx_erpnext_posting_status_source_ref`). Row order is kept.
 */
export async function withSalePostingStates<R extends { readonly sale_id: string }>(
  client: PoolClient,
  erp: SaleErpPort,
  tenantId: string,
  rows: ReadonlyArray<R>,
): Promise<Array<R & { erp_status: string | null; erp_document_ref: string | null; erp_closed: boolean }>> {
  const states = await erp.postingStatesBySource(client, tenantId, "sale_post", rows.map((r) => r.sale_id));
  return rows.map((r) => {
    const state = states.get(r.sale_id);
    return { ...r, erp_status: state?.status ?? null, erp_document_ref: state?.documentRef ?? null, erp_closed: state?.closed ?? false };
  });
}

const LINES_SQL = `
  SELECT sl.id::text AS line_ref, sl.line_seq, sl.line_name, sl.unit_price::text AS unit_price,
         sl.currency_code, sl.quantity::text AS quantity, sl.line_amount::text AS line_amount,
         sl.tax_amount::text AS tax_amount, sl.unit,
         (SELECT COALESCE(SUM(rl.quantity), 0)::numeric(19,6)
            FROM sale_return_lines rl WHERE rl.sale_line_id = sl.id)::text AS returned_quantity,
         lp.offer_id::text AS promotion_offer_id, lp.offer_version AS promotion_offer_version,
         lp.pack_revision::text AS promotion_pack_revision, lp.discount_amount::text AS promotion_discount_amount,
         ${DISCOUNT_SELECT_SQL}
    FROM sale_lines sl
    LEFT JOIN sale_line_promotions lp ON lp.sale_line_id = sl.id
   WHERE sl.sale_id = $1 AND sl.tenant_id = $2 AND sl.store_id = $3
   ORDER BY sl.line_seq NULLS LAST, sl.line_name, sl.id`;

const TENDERS_SQL = `
  SELECT method, amount::text AS amount, reference, sequence
    FROM sale_tenders WHERE sale_id = $1 AND tenant_id = $2 AND store_id = $3
   ORDER BY sequence NULLS LAST, method, tender_ref, id`;

/**
 * The void and its approver's role; the reversal posting of the void
 * (`source_ref_id` = the void row) is read through the ERP port (RT-1463). The role is not stored on the void, so it
 * is the approver's CURRENT approver-role membership, and only when exactly
 * one exists; otherwise null, never a guess.
 */
const VOID_SQL = `
  SELECT v.id::text AS void_id, v.voided_at, v.void_business_date::text AS void_business_date,
         v.approval_id IS NOT NULL AS approved,
         (SELECT CASE WHEN count(*) = 1 THEN min(r.code) END
            FROM memberships m JOIN roles r ON r.id = m.role_id
           WHERE m.tenant_id = v.tenant_id AND m.user_id = v.approved_by_user_id
             AND m.revoked_at IS NULL AND m.deleted_at IS NULL
             AND r.code IN ('owner', 'tenant_admin', 'store_manager')) AS approver_role
    FROM sale_voids v
   WHERE v.sale_id = $1 AND v.tenant_id = $2 AND v.store_id = $3`;

const RETURNS_SQL = `
  SELECT r.id::text AS return_ref, r.returned_at AS recorded_at, r.business_date::text AS business_date,
         r.return_total::text AS return_total,
         COALESCE(
           (SELECT json_agg(json_build_object('line_ref', rl.sale_line_id::text,
                                              'quantity', rl.quantity::text,
                                              'line_amount', rl.line_amount::text)
                            ORDER BY rl.id)
              FROM sale_return_lines rl WHERE rl.return_id = r.id),
           '[]'::json) AS lines
    FROM sale_returns r
   WHERE r.sale_id = $1 AND r.tenant_id = $2 AND r.store_id = $3
   ORDER BY r.return_seq`;

export interface SaleQuery {
  readonly where: string[];
  readonly params: unknown[];
}

/** tenant, store and visibility: the predicates every read carries. */
export function scopedQuery(scope: SaleHistoryScope): SaleQuery {
  const q: SaleQuery = { where: ["s.tenant_id = $1", "s.store_id = $2"], params: [scope.tenantId, scope.storeId] };
  if (scope.visibility.kind === "own_sales") addPredicate(q, "s.created_by = $?", scope.visibility.userId);
  return q;
}

/** Append a predicate, numbering each `$?` placeholder after the parameters already bound. */
function addPredicate(q: SaleQuery, sql: string, ...values: unknown[]): void {
  const base = q.params.length;
  const numbered = sql.split("$?").map((part, i) => (i === 0 ? part : `$${base + i}${part}`));
  q.where.push(numbered.join(""));
  q.params.push(...values);
}

export function listQuery(input: ListSaleHistoryInput, keyset: SaleHistoryKeyset | null): SaleQuery {
  const q = scopedQuery(input);
  const { filters } = input;
  addPredicate(q, "s.business_date BETWEEN $?::date AND $?::date", filters.from, filters.to);
  if (filters.deviceRef !== null) addPredicate(q, "s.device_id = $?", filters.deviceRef);
  if (filters.operatorUserId !== null) addPredicate(q, "s.created_by = $?", filters.operatorUserId);
  if (filters.saleNumber !== null) addPredicate(q, "s.receipt_sale_number = $?", filters.saleNumber);
  if (keyset !== null) {
    addPredicate(
      q,
      "(s.business_date, s.occurred_at, s.id) < ($?::date, $?::timestamptz, $?::uuid)",
      keyset.businessDate,
      keyset.occurredAtKey,
      keyset.saleId,
    );
  }
  return q;
}

export interface LoadedDetail<R extends SaleHistoryDetailRow = SaleHistoryDetailRow> {
  readonly row: R;
  readonly projection: SaleHistoryDetail;
}

/**
 * The detail of a visible sale, or null when it does not resolve within the
 * caller's visibility. `R` names the extra `SALE_SELECT_SQL` columns a caller
 * reads (the console's `sync_status_version`, RT-1061); the projection never
 * uses them.
 */
export async function loadDetail<R extends SaleHistoryDetailRow = SaleHistoryDetailRow>(
  client: PoolClient,
  scope: SaleHistoryScope,
  saleRef: string,
  erp: SaleErpPort,
): Promise<LoadedDetail<R> | null> {
  const q = scopedQuery(scope);
  addPredicate(q, "s.id = $?", saleRef);
  const sale = await client.query<WithoutSalePosting<R> & { sale_id: string; tender_count: number }>(
    `${SALE_SELECT_SQL} WHERE ${q.where.join(" AND ")}`,
    q.params,
  );
  const found = sale.rows[0];
  if (found === undefined) return null;
  const [row] = (await withSalePostingStates(client, erp, scope.tenantId, [found])) as unknown as [
    R & { tender_count: number },
  ];

  const child = [saleRef, scope.tenantId, scope.storeId];
  const lines = await client.query<DetailLineRow>(LINES_SQL, child);
  // A tender-unknown sale (tender_count 0, every legacy sale) never reads sale_tenders.
  const tenders = row.tender_count > 0 ? (await client.query<DetailTenderRow>(TENDERS_SQL, child)).rows : [];
  if (tenders.length !== row.tender_count) {
    // Never present a partial tender list as the sale's tenders.
    throw new Error("sale history: the sale's tenders are not all visible");
  }
  const voidRow = row.voided ? await loadVoid(client, erp, scope.tenantId, child) : null;
  const returns = row.return_state === "none" ? [] : (await client.query<DetailReturnRow>(RETURNS_SQL, child)).rows;
  return {
    row,
    projection: toSaleHistoryDetail({ sale: row, lines: lines.rows, tenders, voidRow, returns }),
  };
}

/**
 * The void with the status and document reference of its `reversal` posting, read through the ERP port. This is the
 * former `LEFT JOIN erpnext_posting_status p ON p.tenant_id = v.tenant_id AND p.kind = 'reversal' AND
 * p.source_ref_id = v.id` (RT-1463); the void's own id is read for the lookup and not returned.
 */
async function loadVoid(
  client: PoolClient,
  erp: SaleErpPort,
  tenantId: string,
  child: ReadonlyArray<string>,
): Promise<DetailVoidRow | null> {
  type VoidRead = Omit<DetailVoidRow, "reversal_status" | "reversal_document_ref" | "reversal_closed"> & { void_id: string };
  const found = (await client.query<VoidRead>(VOID_SQL, [...child])).rows[0];
  if (found === undefined) return null;
  const { void_id: voidId, ...voidRow } = found;
  const state = (await erp.postingStatesBySource(client, tenantId, "reversal", [voidId])).get(voidId);
  return {
    ...voidRow,
    reversal_status: state?.status ?? null,
    reversal_document_ref: state?.documentRef ?? null,
    reversal_closed: state?.closed ?? false,
  };
}
