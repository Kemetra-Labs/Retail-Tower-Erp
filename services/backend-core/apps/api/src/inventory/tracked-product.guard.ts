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
import { placementMoves } from './safety/hold-move.rules';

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

/** The statuses a hold empties when it is placed: a held batch has no stock there, whatever the hold's kind. */
const EMPTIED_BY_A_HOLD = placementMoves('quality_hold').fromStatuses;

/**
 * The movement names a batch exactly when its product is tracked by batch, and
 * the batch is that product's. While the batch is on hold its stock is in the
 * hold's status, so a movement in a status the hold emptied is refused.
 */
export async function assertMovementTracking(
  client: PoolClient,
  movement: {
    readonly tenantId: string;
    readonly tenantProductRef: string | null;
    readonly trackingIdentityId: string | null;
    readonly inventoryStatus: InventoryStatus;
  },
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
  // Placing a hold locks the batch FOR UPDATE, so after this lock the hold read below sees it.
  const owned = await client.query(
    `SELECT id FROM tracking_identities WHERE id = $1 AND tenant_product_ref = $2 FOR KEY SHARE`,
    [trackingIdentityId, tenantProductRef],
  );
  if (owned.rows.length === 0) {
    throw new BadRequestException({
      code: 'validation_error',
      message: "trackingIdentityId is not a batch of the movement's product.",
    });
  }
  if (!EMPTIED_BY_A_HOLD.includes(movement.inventoryStatus)) return;
  const held = await client.query(
    `SELECT 1 FROM tracking_holds WHERE tracking_identity_id = $1 AND released_at IS NULL LIMIT 1`,
    [trackingIdentityId],
  );
  if (held.rows.length > 0) {
    throw new ConflictException({
      code: 'tracking_identity_held',
      message: "This batch is on hold: name the hold's status in inventoryStatus.",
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
