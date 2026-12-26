/**
 * The one writer of a manual movement (RTV-28), shared by the manual route and the write-off requests, so both leave the
 * same rows: the append-only movement, its integration record, the audit row and the outbox event, all in
 * the caller's transaction. The caller has already checked the movement and taken its locks.
 */
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';

import { asNotPosted, asPending, toMovementBody } from './inventory.mappers';
import { MOVEMENT_COLUMNS, type EffectPosition, type StockMovementBody } from './inventory.types';
import {
  AUDIT_TARGET_TYPE_MOVEMENT,
  emitMovementCreated,
  flagIfNegativeOnHand,
  insertMovementRow,
  recordNotPosted,
} from './inventory-write.helpers';
import type { PostWriteOff } from './write-off-posting/write-off-posting';
import { writeAudit } from './position-events/position-event.writer';

const AUDIT_ACTION_MOVEMENT_CREATE = 'inventory.movement.create';

export interface ManualMovement {
  readonly tenantId: string;
  readonly storeId: string;
  /** Who recorded it (`created_by`). */
  readonly userId: string;
  readonly movementType: string;
  /** SIGNED exact-decimal quantity. */
  readonly quantity: string;
  readonly stockingUnit: string;
  readonly tenantProductRef: string | null;
  readonly reason: string | null;
  /** Null: now. */
  readonly occurredAt: string | null;
  readonly saleId: string | null;
  readonly saleLineId: string | null;
  readonly terminalEventRef: string | null;
  readonly position: EffectPosition;
  readonly trackingIdentityId: string | null;
}

/** Whose action the audit row records, and what it adds to the movement's own facts. */
export interface MovementAudit {
  readonly actorUserId: string;
  readonly metadata?: Record<string, unknown>;
}

export async function writeManualMovement(
  client: PoolClient,
  m: ManualMovement,
  audit: MovementAudit,
  /** RTV-32: null while the tenant does not send write-offs to ERPNext. */
  post: PostWriteOff | null = null,
): Promise<StockMovementBody> {
  // RT-425: a manual movement is its own governed `adjustment` Business Event (RT-289 G2-1, decision 838), identified by
  // the movement id. occurred_at defaults to now(); received_at defaults in the schema (security clock).
  // RTV-32: a loss ERPNext books by its own dated entry cannot be later than its recording. Dated after a count that
  // already holds it, ERPNext would take it off a second time.
  const capped = post !== null && m.quantity.startsWith('-');
  const inserted = await insertMovementRow(
    client,
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit,
        tenant_product_ref, reason, occurred_at, sale_id, sale_line_id,
        terminal_event_ref, created_by, event_type, event_ref_id,
        stock_location_id, inventory_status, tracking_identity_id)
     VALUES
       ($1, $2, $3, $4, $5::numeric(19,4), $6, $7, $8,
        CASE WHEN $17 THEN LEAST($9::timestamptz, now()) ELSE COALESCE($9::timestamptz, now()) END, $10, $11, $12, $13, 'adjustment', $1,
        $14, $15, $16)
     RETURNING ${MOVEMENT_COLUMNS}`,
    [
      newId(),
      m.tenantId,
      m.storeId,
      m.movementType,
      m.quantity,
      m.stockingUnit,
      m.tenantProductRef,
      m.reason,
      m.occurredAt,
      m.saleId,
      m.saleLineId,
      m.terminalEventRef,
      m.userId,
      m.position.stockLocationId,
      m.position.inventoryStatus,
      m.trackingIdentityId,
      capped,
    ],
    { storeId: m.storeId, tenantProductRef: m.tenantProductRef, suppliedUnit: m.stockingUnit },
  );
  const row = inserted.rows[0];
  if (!row) throw new Error('writeManualMovement: INSERT returned no row');
  await recordNotPosted(client, m.tenantId, [row.id]);
  await writeAudit(client, {
    tenantId: m.tenantId,
    userId: audit.actorUserId,
    action: AUDIT_ACTION_MOVEMENT_CREATE,
    targetType: AUDIT_TARGET_TYPE_MOVEMENT,
    targetId: row.id,
    metadata: {
      storeId: m.storeId,
      movementType: m.movementType,
      quantity: m.quantity,
      tenantProductRef: m.tenantProductRef,
      inventoryStatus: m.position.inventoryStatus,
      ...audit.metadata,
    },
  });
  // Outbox emit in the movement's transaction (issue #465 B).
  await emitMovementCreated(client, {
    tenantId: m.tenantId,
    storeId: m.storeId,
    movementIds: [row.id],
    movementType: row.movement_type,
    tenantProductRef: m.tenantProductRef,
  });
  // FR-024: an outbound that drove on-hand below zero is flagged, never rejected.
  if (m.movementType === 'outbound') await flagIfNegativeOnHand(client, m.storeId, m.tenantProductRef);
  const waits = post !== null && (await post(row.id));
  return toMovementBody(waits ? asPending(row) : asNotPosted(row));
}
