/**
 * RT-457 — Postgres side of the sale re-drive sweep.
 *
 * RLS posture (the RT-123 lesson: a sweep without a GUC sees nothing under
 * FORCE RLS): `listTenantIds` is the only platform-admin read and reads tenant
 * ids only. Every other statement runs under ONE tenant's GUC
 * (`isPlatformAdmin: false`); the explicit `tenant_id = $1` predicates are
 * belt-and-braces.
 *
 * Only items inside the age window are touched: older than the minimum age
 * (the live pipeline always gets the first chance) and younger than the
 * maximum age (history is never posted to ERPNext by surprise). For a repaired
 * sale the clock is the repair (the dead-letter's `resolved_at`), not capture.
 *
 * What counts as stranded:
 *   - (a) a sale with `processed_at IS NULL` — its sale-processing job ran out
 *     of retries or was lost with Redis. A sale quarantined for operator
 *     repair (`failed-needs-repair`) is left to the operator.
 *   - (a') RT-1250: a sale the operator REPAIRED through the Console. The
 *     repair only resolves its needs-repair dead-letter and moves the sale to
 *     `failed-retryable`; nothing enqueues a job. So the sweep also selects an
 *     unprocessed `failed-retryable` sale whose needs-repair row was RESOLVED
 *     inside the age window, whatever the sale's `created_at`: a repair made
 *     more than `SALE_REDRIVE_MAX_AGE_MS` after capture is still processed,
 *     while the max age keeps guarding automatic re-drive of history (a sale
 *     nobody repaired is still selected by `created_at` only).
 *   - (b/c) a processed sale with no `sale_post` posting row, or a void /
 *     refund / return with no `reversal` row, whose `erpnext.posting.requested`
 *     event DEAD-LETTERED: the live path tried and gave up. An intent with an
 *     event still live in the outbox is the drainer's; one that never had an
 *     event is not evidence of a failure and is left alone; and one whose
 *     events have dead-lettered `SALE_REDRIVE_MAX_DEAD_LETTERS` times is not
 *     re-emitted again (the consumer will not accept it; repair is manual).
 *     RT-1551: this half reads ERP sync and outbox tables, so its statements
 *     live in `erp-sync/erpnext-posting/posting-intent-redrive.repository.ts`
 *     (`PostingIntentReemitter`, below).
 * Re-emitting is idempotent downstream (the consumer's O-3 unique on
 * (tenant_id, source_ref_id)); a per-tenant try-lock keeps two overlapping
 * ticks from both emitting.
 */
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { listLiveTenantIds } from "../tenants";
import { inRedriveWindowSql, type SaleRedriveWindow } from "./sale-redrive.config";

/** A sale the sweep re-processes. */
export interface StrandedSale {
  readonly saleId: string;
  readonly storeId: string;
}

/** Posting intents re-emitted for one tenant. */
export interface ReemittedIntents {
  readonly salePost: number;
  readonly reversal: number;
}

export interface SaleRedriveRepository {
  listTenantIds(): Promise<string[]>;
  findUnprocessedSales(tenantId: string, window: SaleRedriveWindow, limit: number): Promise<StrandedSale[]>;
  reemitMissingIntents(tenantId: string, window: SaleRedriveWindow, limit: number): Promise<ReemittedIntents>;
}

/**
 * RT-1551: the posting-intent half of the sweep, (b/c) above. It reads the ERP posting rows and the outbox, which
 * ERP sync and the outbox own, so it lives in ERP sync (`erp-sync/erpnext-posting/posting-intent-redrive.repository.ts`)
 * and the composition root hands it to `PgSaleRedriveRepository`. ERP sync imports sales (the posting consumer reads
 * the sale tables), so sales must not import ERP sync back (RT-1454).
 */
export type PostingIntentReemitter = Pick<SaleRedriveRepository, "reemitMissingIntents">;

export class PgSaleRedriveRepository implements SaleRedriveRepository {
  constructor(
    private readonly pool: Pool,
    private readonly intents: PostingIntentReemitter,
  ) {}

  async listTenantIds(): Promise<string[]> {
    return await runWithTenantContext(this.pool, { tenantId: null, isPlatformAdmin: true }, (client) =>
      listLiveTenantIds(client),
    );
  }

  /**
   * Unprocessed sales to re-drive for one tenant, at most `limit`: (a) those
   * captured inside the age window, and (a') RT-1250 those whose needs-repair
   * dead-letter was resolved (a Console repair) inside it. Each candidate is
   * ordered by the timestamp that governs ITS window (capture, or repair), the
   * earliest first, so the item closest to leaving its window goes first and
   * old-capture repaired sales cannot crowd unrepaired ones out of the batch.
   */
  async findUnprocessedSales(tenantId: string, window: SaleRedriveWindow, limit: number): Promise<StrandedSale[]> {
    return await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      // Two branches (not one OR) so each keeps its own plan. A sale matched
      // more than once (captured AND repaired in the window, or repaired
      // twice) is one row, keyed by its earliest window timestamp.
      const r = await client.query<{ id: string; store_id: string }>(
        `SELECT id, store_id FROM (
           SELECT s.id, s.store_id, s.created_at AS window_at FROM sales s
            WHERE s.tenant_id = $1 AND s.processed_at IS NULL
              AND s.sync_status <> 'failed-needs-repair'
              AND ${inRedriveWindowSql("s.created_at")}
           UNION ALL
           SELECT s.id, s.store_id, d.resolved_at AS window_at FROM sale_sync_deadletters d
             JOIN sales s ON s.id = d.sale_id AND s.tenant_id = d.tenant_id
            WHERE d.tenant_id = $1
              AND d.classification = 'needs-repair'
              AND d.resolved_at IS NOT NULL
              AND ${inRedriveWindowSql("d.resolved_at")}
              AND s.processed_at IS NULL
              AND s.sync_status = 'failed-retryable'
         ) stranded
          GROUP BY id, store_id
          ORDER BY min(window_at), id
          LIMIT $4`,
        [tenantId, window.minAgeMs, window.maxAgeMs, limit],
      );
      return r.rows.map((row) => ({ saleId: row.id, storeId: row.store_id }));
    });
  }

  /** (b/c): delegated to the ERP sync half (see `PostingIntentReemitter`). */
  reemitMissingIntents(tenantId: string, window: SaleRedriveWindow, limit: number): Promise<ReemittedIntents> {
    return this.intents.reemitMissingIntents(tenantId, window, limit);
  }
}

/** No-DB path (non-production, no pool): the sweep is an empty pass. */
export class NoOpSaleRedriveRepository implements SaleRedriveRepository {
  listTenantIds(): Promise<string[]> {
    return Promise.resolve([]);
  }

  findUnprocessedSales(): Promise<StrandedSale[]> {
    return Promise.resolve([]);
  }

  reemitMissingIntents(): Promise<ReemittedIntents> {
    return Promise.resolve({ salePost: 0, reversal: 0 });
  }
}
