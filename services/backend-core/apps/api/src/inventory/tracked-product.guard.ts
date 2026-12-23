/**
 * Tracked products on the single-product inventory writes (RTV-35).
 *
 * A manual movement of a batch product names the batch it moves, so the ledger
 * keeps saying which batch is where (G7-4). Serial numbers are not supported
 * there: one serial is one piece, and nothing on the route checks that. The
 * immediate count writes one correction for the whole product, so it cannot
 * say which batch differs and refuses every tracked product, as Count Sessions
 * do. Both run on the caller's tenant client, before anything is written.
 */
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { InventoryStatus } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import { lockProductProfiles, trackingModesOfProducts } from '../catalog';
import { parseQuantity } from '../common/quantity/decimal-quantity';
import type { EffectPosition } from './inventory.types';

/**
 * The product's tracking mode, held for the transaction: the shared profile
 * lock keeps the mode from changing between this read and the write (a profile
 * locks itself once the product has history).
 */
async function trackingModeOrThrow(client: PoolClient, tenantId: string, tenantProductRef: string): Promise<string> {
  await lockProductProfiles(client, tenantId, [tenantProductRef], 'shared');
  // The map is keyed by the database's lower-case id; a caller may send upper case.
  const mode = (await trackingModesOfProducts(client, [tenantProductRef])).get(tenantProductRef.toLowerCase());
  if (mode === undefined) throw new NotFoundException('Not Found');
  return mode;
}

/** The statuses a hold keeps stock in; the RTV-29 role rule governs what leaves them. */
const HOLD_STATUSES: readonly InventoryStatus[] = ['quality_hold', 'recall_hold'];

export interface TrackedMovement {
  readonly tenantId: string;
  readonly storeId: string;
  readonly tenantProductRef: string | null;
  readonly trackingIdentityId: string | null;
  /** SIGNED exact-decimal quantity. */
  readonly quantity: string;
  readonly position: EffectPosition;
}

/**
 * The movement names a batch exactly when its product is tracked by batch, and
 * the batch is that product's. A batch on hold, or ever recalled, also passes
 * `assertHeldBatchMovement`.
 */
export async function assertMovementTracking(
  client: PoolClient,
  movement: TrackedMovement,
): Promise<void> {
  const { tenantId, tenantProductRef, trackingIdentityId } = movement;
  const mode = tenantProductRef === null ? 'none' : await trackingModeOrThrow(client, tenantId, tenantProductRef);
  if (mode === 'serial') {
    throw new ConflictException({
      code: 'serial_movement_not_supported',
      message: 'A product tracked by serial number cannot be moved by hand yet.',
    });
  }
  if (mode === 'none') {
    if (trackingIdentityId === null) return;
    throw new BadRequestException({
      code: 'validation_error',
      message: 'trackingIdentityId is only for a product tracked by batch.',
    });
  }
  if (trackingIdentityId === null) {
    throw new ConflictException({
      code: 'tracking_identity_required',
      message: 'A product tracked by batch needs the batch being moved (trackingIdentityId).',
    });
  }
  // Placing a hold locks the batch FOR UPDATE, so after this lock the hold read sees it. NO KEY
  // UPDATE also puts two manual movements of one batch in turn, so each sees the other's effect.
  const owned = await client.query(
    `SELECT id FROM tracking_identities WHERE id = $1 AND tenant_product_ref = $2 FOR NO KEY UPDATE`,
    [trackingIdentityId, tenantProductRef],
  );
  if (owned.rows.length === 0) {
    throw new BadRequestException({
      code: 'validation_error',
      message: "trackingIdentityId is not a batch of the movement's product.",
    });
  }
  await assertHeldBatchMovement(client, trackingIdentityId, movement);
}

/**
 * Stock of a held batch leaves only through the hold's status. Another status
 * may still hold some of the batch (a unit broken before the hold, a customer
 * return, a late sale that left it negative), so a movement there may only
 * bring that position closer to zero: anything else writes held stock off
 * under another name, or adds stock beside the hold. Releasing a recall moves
 * nothing out of `recall_hold`, so for a recalled batch the first half stays;
 * new stock of it may arrive again.
 */
async function assertHeldBatchMovement(
  client: PoolClient,
  trackingIdentityId: string,
  { storeId, quantity, position }: TrackedMovement,
): Promise<void> {
  if (HOLD_STATUSES.includes(position.inventoryStatus)) return;
  const hold = await client.query<{ active: boolean }>(
    `SELECT bool_or(released_at IS NULL) AS active FROM tracking_holds
      WHERE tracking_identity_id = $1 AND (released_at IS NULL OR kind = 'recall_hold')
     HAVING COUNT(*) > 0`,
    [trackingIdentityId],
  );
  const row = hold.rows[0];
  if (!row) return;
  const change = parseQuantity(quantity);
  if (change > 0n && !row.active) return;
  const balance = await client.query<{ quantity: string }>(
    `SELECT COALESCE(SUM(quantity), 0)::numeric(19,4)::text AS quantity
       FROM stock_movements
      WHERE store_id = $1 AND tracking_identity_id = $2 AND stock_location_id = $3 AND inventory_status = $4`,
    [storeId, trackingIdentityId, position.stockLocationId, position.inventoryStatus],
  );
  const before = parseQuantity(balance.rows[0]?.quantity ?? '0');
  const after = before + change;
  const closerToZero = change < 0n ? after >= 0n : after <= 0n;
  if (!closerToZero) {
    throw new ConflictException({
      code: 'tracking_identity_held',
      message:
        change > 0n
          ? "This batch is on hold, so stock of it can only be added in the hold's status."
          : "This batch is on hold or was recalled, and does not have that quantity in this status. Name the hold's status.",
    });
  }
}

/** 409 `count_tracked_product_refused` for a batch or serial product. */
export async function assertCountableProduct(
  client: PoolClient,
  tenantId: string,
  tenantProductRef: string,
): Promise<void> {
  if ((await trackingModeOrThrow(client, tenantId, tenantProductRef)) !== 'none') {
    throw new ConflictException({
      code: 'count_tracked_product_refused',
      message: 'A tracked product (batch or serial) cannot be counted yet.',
    });
  }
}
