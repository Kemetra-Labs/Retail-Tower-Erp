/**
 * Closing a shipment Transfer (812), on the caller's client under the Transfer's row lock: Jira RT-1513, RTV-46. Shared by the
 * close command and by a short close that a second person approved.
 */
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';

import { formatQuantity } from '../../common/quantity/decimal-quantity';
import { auditTransfer } from './shipment-transfer.access';
import type { planClose } from './shipment-transfer.rules';
import type { TransferRow } from './shipment-transfer.store';

export interface TransferClosing {
  readonly plan: ReturnType<typeof planClose>;
  /** Null exactly when everything arrived. */
  readonly reason: string | null;
  /** Whoever closes it, or asked for the short close. */
  readonly closedBy: string;
  /** Whoever answers for the goods that are written off: the second person, or the same one when the limit lets it pass. */
  readonly approvedBy: string;
}

/**
 * V1 keeps a short-close in Backend-Core: no ERP work item (the ERP leg is not decided), so the write-off is listed as
 * drift (`erp_state = 'not_emitted'`) for the later reconciliation.
 */
export async function writeTransferClose(client: PoolClient, transfer: TransferRow, closing: TransferClosing): Promise<void> {
  const { plan, closedBy } = closing;
  const reason = plan.shortClose ? closing.reason : null;
  const approvedBy = plan.shortClose ? closing.approvedBy : null;
  for (const s of plan.lines) {
    await client.query(
      `INSERT INTO shipment_transfer_discrepancies (id, tenant_id, transfer_id, transfer_line_id, kind, quantity, reason, approved_by)
       VALUES ($1, $2, $3, $4, 'short_close', $5::numeric(19,4), $6, $7)`,
      [newId(), transfer.tenant_id, transfer.id, s.transferLineId, formatQuantity(s.quantity), reason, approvedBy],
    );
    await client.query(
      `UPDATE shipment_transfer_lines SET short_closed_quantity = short_closed_quantity + $2::numeric(19,4) WHERE id = $1`,
      [s.transferLineId, formatQuantity(s.quantity)],
    );
  }
  await client.query(
    `UPDATE shipment_transfers
        SET state = 'closed', closed_by = $2, closed_at = now(), short_close_reason = $3, short_close_approved_by = $4::uuid,
            short_close_approved_at = CASE WHEN $4::uuid IS NULL THEN NULL ELSE now() END, updated_at = now()
      WHERE id = $1`,
    [transfer.id, closedBy, reason, approvedBy],
  );
  await auditTransfer(client, { tenantId: transfer.tenant_id, userId: approvedBy ?? closedBy }, 'close', transfer, {
    shortClose: plan.shortClose,
    shortCloseReason: reason,
    writtenOff: plan.lines.map((s) => ({ lineId: s.transferLineId, quantity: formatQuantity(s.quantity) })),
    erpState: plan.shortClose ? 'not_emitted' : null,
    ...(approvedBy === null || approvedBy === closedBy ? {} : { recordedBy: closedBy }),
  });
}
