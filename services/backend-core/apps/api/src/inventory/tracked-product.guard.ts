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
  readonly storeId: string;
  readonly tenantProductRef: string | null;
  readonly trackingIdentityId: string | null;
  /** SIGNED exact-decimal quantity. */
  readonly quantity: string;
  readonly position: EffectPosition;
}

/** What the movement names must fit how its product is tracked. */
function assertNamesBatchWhenTracked(mode: string, trackingIdentityId: string | null): void {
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
}

/** The part of a movement that says which product and batch it moves. */
export type TrackedStock = Pick<TrackedMovement, 'tenantProductRef' | 'trackingIdentityId'>;

/**
 * The lock step (RTV-28): each movement names a batch exactly when its product is tracked by batch, and the batch is
 * that product's. Locks the product profiles, then the batches in ascending id, for all movements together. The caller
 * runs `assertMovementHold` for each movement after its remaining locks.
 */
export async function lockTrackedStock(
  client: PoolClient,
  tenantId: string,
  movements: readonly TrackedStock[],
): Promise<void> {
  const products = movements.flatMap((m) => (m.tenantProductRef === null ? [] : [m.tenantProductRef.toLowerCase()]));
  await lockProductProfiles(client, tenantId, products, 'shared');
  const modes = await trackingModesOfProducts(client, [...new Set(products)]);
  const productOfBatch = new Map<string, Set<string>>();
  for (const { tenantProductRef, trackingIdentityId } of movements) {
    const product = tenantProductRef?.toLowerCase() ?? null;
    const mode = product === null ? 'none' : modes.get(product);
    if (mode === undefined) throw new NotFoundException('Not Found');
    assertNamesBatchWhenTracked(mode, trackingIdentityId);
    if (product === null || trackingIdentityId === null) continue;
    const batch = trackingIdentityId.toLowerCase();
    productOfBatch.set(batch, (productOfBatch.get(batch) ?? new Set()).add(product));
  }
  if (productOfBatch.size === 0) return;
  // Placing a hold locks the batch FOR UPDATE, so after this lock the hold read sees it. NO KEY
  // UPDATE also puts two manual movements of one batch in turn, so each sees the other's effect.
  const batches = await client.query<{ id: string; product: string }>(
    `SELECT id::text AS id, tenant_product_ref::text AS product FROM tracking_identities
      WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE`,
    [[...productOfBatch.keys()]],
  );
  const owner = new Map(batches.rows.map((row) => [row.id, row.product]));
  for (const [batch, named] of productOfBatch) {
    for (const product of named) {
      if (owner.get(batch) === product) continue;
      throw new BadRequestException({
        code: 'validation_error',
        message: "trackingIdentityId is not a batch of the movement's product.",
      });
    }
  }
}

/**
 * Stock of a held batch leaves only through the hold's status. Another status
 * may still hold some of the batch (a unit broken before the hold, a customer
 * return, a late sale that left it negative), so a movement there may only
 * bring that position closer to zero: anything else writes held stock off
 * under another name, or adds stock beside the hold. Releasing a recall moves
 * nothing out of `recall_hold`, so for a recalled batch the first half stays;
 * new stock of it may arrive again. Runs after `lockTrackedStock`.
 */
export async function assertMovementHold(
  client: PoolClient,
  { storeId, trackingIdentityId, quantity, position }: TrackedMovement,
): Promise<void> {
  if (trackingIdentityId === null || HOLD_STATUSES.includes(position.inventoryStatus)) return;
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
