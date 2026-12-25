/**
 * RTV-101 — persistence of a close's void cash (0185_shift_void_cash):
 * `shift_void_claims` (a void is paid out by one shift only) and
 * `shift_void_lines` (every line, as received). Append-only.
 *
 * Every function takes the caller's tenant-scoped client. The voids' sales
 * belong to `sales` and are read through the inverted port
 * (`shift-refund-settlements.port.ts`).
 */
import type { PoolClient } from "pg";

import type { VoidCash, VoidPayoutOutcome } from "./shift-void-cash";

/** The close the rows belong to (their composite FK target). */
export interface VoidCashClose {
  readonly shiftId: string;
  readonly tenantId: string;
  readonly storeId: string;
}

/** Which of `voidIds` a shift's close claimed, with that shift. */
export async function readVoidClaims(
  client: PoolClient,
  tenantId: string,
  voidIds: ReadonlyArray<string>,
): Promise<Map<string, string>> {
  if (voidIds.length === 0) return new Map();
  const r = await client.query<{ void_id: string; shift_id: string }>(
    `SELECT void_id, shift_id FROM shift_void_claims WHERE tenant_id = $1 AND void_id = ANY($2::uuid[])`,
    [tenantId, [...voidIds]],
  );
  return new Map(r.rows.map((row) => [row.void_id, row.shift_id]));
}

/**
 * Claims `voidIds` for `close` and returns the ones it got. Taken in `void_id`
 * order, so two closes naming the same voids wait on each other instead of
 * deadlocking; a void another close claimed meanwhile is left to it.
 */
export async function claimVoids(
  client: PoolClient,
  close: VoidCashClose,
  voidIds: ReadonlyArray<string>,
): Promise<Set<string>> {
  if (voidIds.length === 0) return new Set();
  const r = await client.query<{ void_id: string }>(
    `INSERT INTO shift_void_claims (void_id, shift_id, tenant_id, store_id)
     SELECT ref.void_id, $1, $2, $3
       FROM unnest($4::uuid[]) AS ref(void_id)
      ORDER BY ref.void_id
     ON CONFLICT (void_id) DO NOTHING
     RETURNING void_id`,
    [close.shiftId, close.tenantId, close.storeId, [...voidIds]],
  );
  return new Set(r.rows.map((row) => row.void_id));
}

/** Records every line as sent: the payouts with their outcome, then the exceptions. */
export async function insertVoidLines(
  client: PoolClient,
  close: VoidCashClose,
  recorded: { readonly voids: VoidCash; readonly outcomes: ReadonlyArray<VoidPayoutOutcome> },
): Promise<void> {
  const { payouts, exceptions } = recorded.voids;
  const lines = [
    ...payouts.map((line, i) => ({
      kind: "payout",
      amount: line.amount,
      void_ref: line.voidRef,
      outcome: recorded.outcomes[i],
    })),
    ...exceptions.map((line) => ({
      kind: "exception",
      amount: line.amount,
      sale_external_id: line.saleExternalId,
      reason: line.reason,
      paid_at: line.paidAt,
      approval_id: line.approvalId,
      approved_by_user_id: line.approvedByUserId,
      requested_by_user_id: line.requestedByUserId,
    })),
  ].map((line, position) => ({ position, ...line }));
  if (lines.length === 0) return;
  await client.query(
    `INSERT INTO shift_void_lines
       (shift_id, tenant_id, store_id, position, kind, amount, void_ref, outcome, sale_external_id,
        reason, paid_at, approval_id, approved_by_user_id, requested_by_user_id)
     SELECT $1, $2, $3, l.position, l.kind, l.amount, l.void_ref, l.outcome, l.sale_external_id,
            l.reason, l.paid_at, l.approval_id, l.approved_by_user_id, l.requested_by_user_id
       FROM jsonb_to_recordset($4::jsonb) AS l(
              position integer, kind text, amount numeric, void_ref uuid, outcome text,
              sale_external_id text, reason text, paid_at timestamptz, approval_id uuid,
              approved_by_user_id uuid, requested_by_user_id uuid)`,
    [close.shiftId, close.tenantId, close.storeId, JSON.stringify(lines)],
  );
}

/**
 * True for a `shift_closes` row, aliased `close` in the caller's query, with a
 * line other than a plainly claimed payout: an exception, an unresolved payout
 * or one whose sale came without its tenders (`idx_shift_void_lines_to_check`).
 */
export const voidCashToCheckSql = (close: string): string => `EXISTS (
    SELECT 1 FROM shift_void_lines l
     WHERE l.shift_id = ${close}.shift_id AND l.tenant_id = ${close}.tenant_id
       AND l.outcome IS DISTINCT FROM 'claimed')`;

interface VoidCashLineBase {
  /** Exact `numeric(19,4)` text, in the close's currency. */
  readonly amount: string;
}

/** One recorded line, as read back. */
export type VoidCashLineRow =
  | (VoidCashLineBase & {
      readonly kind: "payout";
      readonly void_ref: string;
      readonly outcome: VoidPayoutOutcome;
    })
  | (VoidCashLineBase & {
      readonly kind: "exception";
      readonly sale_external_id: string;
      readonly reason: "void_refused" | "void_unconfirmed" | "payout_window_closed" | "none";
      readonly paid_at: Date;
      readonly approval_id: string;
      readonly approved_by_user_id: string;
      readonly requested_by_user_id: string;
    });

/** The lines of a close in the order the till sent them. */
export async function readVoidCashLines(client: PoolClient, close: VoidCashClose): Promise<VoidCashLineRow[]> {
  const r = await client.query<VoidCashLineRow>(
    `SELECT kind, amount::text AS amount, void_ref, outcome, sale_external_id, reason, paid_at,
            approval_id, approved_by_user_id, requested_by_user_id
       FROM shift_void_lines
      WHERE shift_id = $1 AND tenant_id = $2 AND store_id = $3
      ORDER BY position`,
    [close.shiftId, close.tenantId, close.storeId],
  );
  return r.rows;
}

/** Which of `approvalIds` more than one recorded line of the tenant carries. */
export async function reusedApprovals(
  client: PoolClient,
  tenantId: string,
  approvalIds: ReadonlyArray<string>,
): Promise<Set<string>> {
  if (approvalIds.length === 0) return new Set();
  const r = await client.query<{ approval_id: string }>(
    `SELECT approval_id
       FROM shift_void_lines
      WHERE tenant_id = $1 AND approval_id = ANY($2::uuid[])
      GROUP BY approval_id
     HAVING count(*) > 1`,
    [tenantId, [...approvalIds]],
  );
  return new Set(r.rows.map((row) => row.approval_id));
}
