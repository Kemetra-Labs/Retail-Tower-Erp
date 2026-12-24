/**
 * StockCountService — the physical stock count write path (009-US6),
 * extracted from InventoryService in RT-1221 PR 2. InventoryService builds it
 * on its own pool and delegates `recordStockCount` to it; the SQL, the RLS
 * context, the single transaction, the audit row and the outbox event are
 * unchanged. Not a Nest provider: the module wiring is unchanged.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import { runWithTenantContext } from '@data-pulse-2/db';
import { newId } from '@data-pulse-2/shared';
import type { Pool, PoolClient } from 'pg';

import type { SellPathPricingPort } from '../catalog';
import { formatQuantity, parseQuantity } from '../common/quantity/decimal-quantity';
import { asNotPosted, toMovementBody } from './inventory.mappers';
import {
  MOVEMENT_COLUMNS,
  type EffectPosition,
  type RecordStockCountInput,
  type StockCountResultBody,
  type StockMovementBody,
} from './inventory.types';
import {
  assertReferencesInTenant,
  assertUnitMatchesEstablished,
  emitMovementCreated,
  insertMovementRow,
  recordNotPosted,
  resolvePosition,
} from './inventory-write.helpers';
import { writeAudit } from './position-events/position-event.writer';
import { assertCountableProduct } from './tracked-product.guard';
import {
  readWriteOffLimit,
  recentUnapprovedTotal,
  recordWriteOff,
  refuseWithoutApproval,
  valueLines,
  type ValuedLine,
} from './write-off-approvals/write-off-evidence';
import { approvalNeeded, type WriteOffLimit } from './write-off-approvals/write-off-limit.rules';
import { lockRecorder, lockStock, lockTenantSetting } from './write-off-approvals/write-off-locks';

const AUDIT_ACTION_COUNT_RECORD = 'inventory.count.record';
const AUDIT_TARGET_TYPE_COUNT = 'stock_count';

export class StockCountService {
  constructor(
    private readonly pool: Pool,
    private readonly pricing: SellPathPricingPort | null,
  ) {}

  /**
   * Record a physical stock count and append a `count_correction` movement for
   * any variance (009-US6, FR-021). The history is NEVER rewritten: the variance
   * (counted − derived on-hand) is an APPEND-ONLY signed correction movement
   * linked to the recorded count via `stock_count_id`. After the count, the
   * derived on-hand equals the counted quantity (SC-005). A zero-variance count
   * is deterministic — the count is recorded but NO correction movement is
   * appended (`correctionMovement: null`). The stock_counts insert + the optional
   * correction + the audit all run in ONE `runWithTenantContext` transaction.
   *
   * The store is the PATH-scoped target (authorized at the controller), never a
   * body field (§XII). The count_correction movement is the ONLY movement type
   * that may carry a `stock_count_id` (and MUST, when it is that type) — the
   * 0014 biconditional CHECK enforces it; the composite FK ties it to a count in
   * the SAME tenant + store.
   */
  async recordStockCount(input: RecordStockCountInput): Promise<StockCountResultBody> {
    const counted = parseQuantity(input.countedQuantity, 'countedQuantity');
    if (counted < 0n) {
      throw new BadRequestException('countedQuantity must be non-negative');
    }
    const stockingUnit = input.stockingUnit.trim();
    if (stockingUnit.length === 0) {
      throw new BadRequestException('stockingUnit is required');
    }

    const stockCountId = newId();

    return await runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<StockCountResultBody> => {
        // RT-1423 (G6-7): once the tenant has activated Count Sessions the legacy immediate count is refused,
        // so there is exactly one count writer. Before activation (the default) it works as it always did.
        // The SHARED settings advisory lock conflicts with the exclusive one `setCountSessionsSetting` holds, so a
        // legacy count that read OFF cannot commit after an activation commits: one writer, never two.
        await lockTenantSetting(client, input.tenantId, 'shared');
        const active = await client.query<{ on: boolean }>(
          `SELECT count_sessions_enabled AS on FROM tenant_inventory_settings WHERE tenant_id = $1`,
          [input.tenantId],
        );
        if (active.rows[0]?.on === true) {
          throw new ConflictException({
            code: 'count_sessions_active',
            message: 'This tenant counts through Count Sessions; the immediate stock count is no longer accepted.',
          });
        }
        await assertReferencesInTenant(client, {
          storeIds: [input.storeId],
          tenantProductRef: input.tenantProductRef,
        });
        await lockRecorder(client, input);
        // RTV-35: one correction for the whole product cannot say which batch differs.
        await assertCountableProduct(client, input.tenantId, input.tenantProductRef);
        // ---- Established-unit check (FR-022) ------------------------------
        await assertUnitMatchesEstablished(
          client,
          input.storeId,
          input.tenantProductRef,
          stockingUnit,
        );

        // ---- Derived on-hand at count time (signed SUM) -------------------
        // RTV-28: after the stock lock, so a write-off of the same product is either in this sum or waits.
        await lockStock(client, input.storeId, [input.tenantProductRef]);
        const onHandRow = await client.query<{ quantity: string }>(
          `SELECT COALESCE(SUM(quantity), 0)::numeric(19,4)::text AS quantity
             FROM stock_movements
            WHERE store_id = $1 AND tenant_product_ref = $2`,
          [input.storeId, input.tenantProductRef],
        );
        const derivedOnHand = parseQuantity(onHandRow.rows[0]?.quantity ?? '0.0000');
        // Check the calculated variance before attempting a numeric(19,4) insert.
        const variance = counted - derivedOnHand;
        const varianceStr = formatQuantity(variance, 'variance');

        // RT-432 (RT-290 G4-6): the immediate count corrects the store's
        // primary location, sellable; Gate 6 (RT-292) scopes counts by position.
        const position = await resolvePosition(client, input.storeId);
        await assertOnePosition(client, input, position);

        // ---- A count that lowers stock is a write-off (RTV-28) ------------
        const passed =
          variance < 0n ? await this.assertMayLower(client, input, { stockingUnit, variance: varianceStr, position }) : null;

        // ---- Record the count (provenance for the correction) -------------
        await client.query(
          `INSERT INTO stock_counts
             (id, tenant_id, store_id, tenant_product_ref, counted_quantity,
              derived_on_hand_at_count, stocking_unit, counted_at, created_by)
           VALUES ($1, $2, $3, $4, $5::numeric(19,4), $6::numeric(19,4), $7,
                   COALESCE($8::timestamptz, now()), $9)`,
          [
            stockCountId,
            input.tenantId,
            input.storeId,
            input.tenantProductRef,
            formatQuantity(counted),
            formatQuantity(derivedOnHand),
            stockingUnit,
            input.countedAt ?? null,
            input.userId,
          ],
        );

        // ---- Append the count_correction ONLY for a non-zero variance ----
        let correctionMovement: StockMovementBody | null = null;
        if (variance !== 0n) {
          const corr = await insertMovementRow(
            client,
            `INSERT INTO stock_movements
               (id, tenant_id, store_id, movement_type, quantity, stocking_unit,
                tenant_product_ref, stock_count_id, reason, occurred_at, created_by,
                event_type, event_ref_id, stock_location_id, inventory_status)
             VALUES
               ($1, $2, $3, 'count_correction', $4::numeric(19,4), $5, $6, $7,
                'count variance', now(), $8, 'count', $7, $9, $10)
             RETURNING ${MOVEMENT_COLUMNS}`,
            [
              newId(),
              input.tenantId,
              input.storeId,
              varianceStr,
              stockingUnit,
              input.tenantProductRef,
              stockCountId,
              input.userId,
              position.stockLocationId,
              position.inventoryStatus,
            ],
            {
              storeId: input.storeId,
              tenantProductRef: input.tenantProductRef,
              suppliedUnit: stockingUnit,
            },
          );
          const row = corr.rows[0];
          if (!row) {
            throw new Error('InventoryService.recordStockCount: correction INSERT returned no row');
          }
          // RT-425: the correction is the `count` Business Event's effect
          // (the recorded count) and starts `not_posted`, in this transaction.
          await recordNotPosted(client, input.tenantId, [row.id]);
          if (passed !== null) {
            await recordWriteOff(client, {
              movementId: row.id,
              tenantId: input.tenantId,
              storeId: input.storeId,
              recordedBy: input.userId,
              ...passed,
              source: { kind: 'count', stockCountId },
            });
          }
          correctionMovement = toMovementBody(asNotPosted(row));
        }

        // ---- Audit the count in the SAME transaction ----------------------
        await writeAudit(client, {
          tenantId: input.tenantId,
          userId: input.userId,
          action: AUDIT_ACTION_COUNT_RECORD,
          targetType: AUDIT_TARGET_TYPE_COUNT,
          targetId: stockCountId,
          metadata: { variance: varianceStr, hasCorrection: variance !== 0n },
        });

        // Emit the movement event ONLY when a correction movement was appended
        // (a zero-variance count records the count + audits it but writes NO
        // movement — so there is no movement.created to emit).
        if (correctionMovement !== null) {
          await emitMovementCreated(client, {
            tenantId: input.tenantId,
            storeId: input.storeId,
            movementIds: [correctionMovement.id],
            movementType: correctionMovement.movementType,
            tenantProductRef: input.tenantProductRef,
            provenance: { stockCountId },
          });
        }

        return {
          stockCountId,
          countedQuantity: formatQuantity(counted),
          variance: varianceStr,
          correctionMovement,
        };
      },
    );
  }

  /**
   * A count that lowers stock (RTV-28): the shortage follows the write-off limit like a manual write-off.
   */
  private async assertMayLower(
    client: PoolClient,
    input: RecordStockCountInput,
    count: { readonly stockingUnit: string; readonly variance: string; readonly position: EffectPosition },
  ): Promise<{ readonly limit: WriteOffLimit; readonly valued: ValuedLine }> {
    const { tenantId, storeId, userId, tenantProductRef } = input;
    const { position } = count;
    const limit = await readWriteOffLimit(client, tenantId);
    const [valued] = await valueLines(client, this.pricing, input, [
      { tenantProductRef, stockingUnit: count.stockingUnit, quantity: count.variance },
    ]);
    const cause = approvalNeeded({
      kind: 'write_off',
      limit,
      lines: [{ value: valued!.value, status: position.inventoryStatus }],
      recentTotal: await recentUnapprovedTotal(client, input),
      recorderIsSenior: false, // only matters for held stock, and this position is sellable
    });
    if (cause !== null) {
      await refuseWithoutApproval(client, {
        tenantId,
        storeId,
        userId,
        cause,
        limit,
        statuses: [position.inventoryStatus],
        // Count Sessions are off here (`count_sessions_active` is refused first), so a request is the open route.
        route: 'write_off_request',
        shortage: count.variance.replace(/^-/, ''),
      });
    }
    return { limit, valued: valued! };
  }
}

/**
 * The count is compared with the product's stock in every position and corrected in the primary location as `sellable`,
 * so while any other position holds stock it cannot say which stock was counted. It is refused at any size, whether it
 * lowers stock (RTV-28), matches it or raises it (RTV-60).
 */
async function assertOnePosition(client: PoolClient, input: RecordStockCountInput, position: EffectPosition): Promise<void> {
  // A movement from before 0044 names no position and counts as primary, sellable (G4-5).
  const positions = await client.query<{ stockLocationId: string; inventoryStatus: string; quantity: string }>(
    `SELECT COALESCE(stock_location_id, $3)::text AS "stockLocationId",
            COALESCE(inventory_status, $4) AS "inventoryStatus",
            SUM(quantity)::numeric(19,4)::text AS quantity
       FROM stock_movements
      WHERE store_id = $1 AND tenant_product_ref = $2
      GROUP BY 1, 2 HAVING SUM(quantity) <> 0
      ORDER BY 1, 2`,
    [input.storeId, input.tenantProductRef, position.stockLocationId, position.inventoryStatus],
  );
  const elsewhere = positions.rows.some(
    (p) => p.stockLocationId !== position.stockLocationId || p.inventoryStatus !== position.inventoryStatus,
  );
  if (!elsewhere) return;
  throw new ConflictException({
    code: 'count_position_ambiguous',
    message:
      'Some of this product is in another location or status, so this count cannot say which stock was counted. Record a shortage as a write-off request, or stock that was found as an adjustment, naming its location and status.',
    details: { positions: positions.rows },
  });
}
