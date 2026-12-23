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
import type { PoolClient } from 'pg';

import { trackingModesOfProducts } from '../catalog';

async function trackingModeOrThrow(client: PoolClient, tenantProductRef: string): Promise<string> {
  const mode = (await trackingModesOfProducts(client, [tenantProductRef])).get(tenantProductRef);
  if (mode === undefined) throw new NotFoundException('Not Found');
  return mode;
}

/** The movement names a batch exactly when its product is tracked by batch, and the batch is that product's. */
export async function assertMovementTracking(
  client: PoolClient,
  movement: { readonly tenantProductRef: string | null; readonly trackingIdentityId: string | null },
): Promise<void> {
  const { tenantProductRef, trackingIdentityId } = movement;
  const mode = tenantProductRef === null ? 'none' : await trackingModeOrThrow(client, tenantProductRef);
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
  const owned = await client.query(
    `SELECT 1 FROM tracking_identities WHERE id = $1 AND tenant_product_ref = $2`,
    [trackingIdentityId, tenantProductRef],
  );
  if (owned.rows.length === 0) {
    throw new BadRequestException({
      code: 'validation_error',
      message: "trackingIdentityId is not a batch of the movement's product.",
    });
  }
}

/** 409 `count_tracked_product_refused` for a batch or serial product. */
export async function assertCountableProduct(client: PoolClient, tenantProductRef: string): Promise<void> {
  if ((await trackingModeOrThrow(client, tenantProductRef)) !== 'none') {
    throw new ConflictException({
      code: 'count_tracked_product_refused',
      message: 'A tracked product (batch or serial) cannot be counted yet.',
    });
  }
}
