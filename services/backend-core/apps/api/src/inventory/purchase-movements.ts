/**
 * RT-1691 (W10 I-10b): the operational stock effect of a purchase document, as an inventory port. Goods received from a
 * supplier append one `inbound` movement per line (`event_type = purchase_receipt`); goods returned to the supplier
 * append one `outbound` movement per line (`event_type = purchase_return`). Each movement belongs to the document
 * (`event_ref_id` = the document id) and lands at the store's primary location, `sellable`.
 *
 * Runs on the CALLER's client, inside the caller's transaction and tenant context, so the document, its movements, their
 * integration records, the outbox event and the posting intent commit or roll back together. The same primitives as a
 * manual movement (`inventory-write.helpers.ts`): the established-unit rule (a different unit is 400, never converted),
 * the position, the unit-guard backstop, the `inventory.movement.created` event and the negative-balance signal.
 *
 * Every effect starts `not_posted`; `linkPurchaseEffects` moves it to `pending` against the document's posting intent
 * when one is written (posting enabled for the tenant). A tenant without purchase posting keeps the explicit
 * divergence, as a manual movement does.
 */
import { BadRequestException } from '@nestjs/common';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';

import { markEffectsPending } from './effect-integration-link';
import {
  CrossUnitError,
  assertUnitMatchesEstablished,
  emitMovementCreated,
  flagIfNegativeOnHand,
  insertMovementRow,
  readEstablishedUnits,
  recordNotPosted,
  resolvePosition,
} from './inventory-write.helpers';

type PurchaseMovementEvent = 'purchase_receipt' | 'purchase_return';

export interface PurchaseMovementInput {
  readonly tenantId: string;
  readonly storeId: string;
  readonly actorUserId: string;
  readonly eventType: PurchaseMovementEvent;
  /** The purchase document the movements belong to (goods receipt or supplier return id). */
  readonly eventRefId: string;
  readonly lines: readonly {
    readonly tenantProductRef: string;
    /** A strictly positive decimal at numeric(19,4) scale; the sign comes from `eventType`. */
    readonly quantity: string;
    readonly stockingUnit: string;
  }[];
}

const validation = (message: string): Error => new BadRequestException({ code: 'validation_error', message });

/** Append the document's movements, one per line in order, and return their ids in the same order. */
export async function appendPurchaseMovements(client: PoolClient, input: PurchaseMovementInput): Promise<string[]> {
  const inbound = input.eventType === 'purchase_receipt';
  const ids: string[] = [];
  try {
    for (const line of input.lines) {
      await assertUnitMatchesEstablished(client, input.storeId, line.tenantProductRef, line.stockingUnit);
      const position = await resolvePosition(client, input.storeId);
      const id = newId();
      await insertMovementRow(
        client,
        `INSERT INTO stock_movements
           (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at,
            created_by, event_type, event_ref_id, stock_location_id, inventory_status)
         VALUES ($1, $2, $3, $4, $5::numeric(19,4), $6, $7, now(), $8, $9, $10, $11, $12)
         RETURNING id`,
        [
          id,
          input.tenantId,
          input.storeId,
          inbound ? 'inbound' : 'outbound',
          inbound ? line.quantity : `-${line.quantity}`,
          line.stockingUnit,
          line.tenantProductRef,
          input.actorUserId,
          input.eventType,
          input.eventRefId,
          position.stockLocationId,
          position.inventoryStatus,
        ],
        { storeId: input.storeId, tenantProductRef: line.tenantProductRef, suppliedUnit: line.stockingUnit },
      );
      ids.push(id);
    }
  } catch (err: unknown) {
    if (err instanceof CrossUnitError) throw validation(err.message);
    throw err;
  }
  await recordNotPosted(client, input.tenantId, ids);
  await emitMovementCreated(client, {
    tenantId: input.tenantId,
    storeId: input.storeId,
    movementIds: ids,
    movementType: inbound ? 'inbound' : 'outbound',
    correlationId: input.eventRefId,
    provenance: { eventType: input.eventType, eventRefId: input.eventRefId },
  });
  if (!inbound) {
    for (const productRef of new Set(input.lines.map((l) => l.tenantProductRef))) {
      await flagIfNegativeOnHand(client, input.storeId, productRef);
    }
  }
  return ids;
}

/** `not_posted -> pending` for the document's effects against its posting intent. Throws if any is not `not_posted`. */
export async function linkPurchaseEffects(client: PoolClient, intentId: string, effectIds: readonly string[]): Promise<void> {
  if (!(await markEffectsPending(client, intentId, effectIds))) {
    throw new Error('PurchaseMovements: a purchase effect is not in the not_posted state');
  }
}

/** RTV-59: the unit each of the products is stocked in at the store; a product without a movement there has none yet. */
export async function establishedUnitsOfStore(
  client: PoolClient,
  storeId: string,
  productIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const rows = await readEstablishedUnits(client, [storeId], productIds);
  return new Map(rows.map((r) => [r.productId, r.unit]));
}
