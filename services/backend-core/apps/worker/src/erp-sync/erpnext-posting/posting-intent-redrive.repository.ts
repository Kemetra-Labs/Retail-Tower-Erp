/**
 * RT-457 / RT-1551 — the posting-intent half of the sale re-drive sweep, moved here from
 * `sales/sale-redrive.repository.ts` without a change to its statements (RT-1551: it reads the ERP posting rows,
 * which ERP sync owns, and the outbox; the sale tables it reads come from the sales port's fragments, and the outbox
 * from the outbox port's). The composition root hands it to `PgSaleRedriveRepository`, whose doc explains the sweep.
 *
 * (b/c): a processed sale with no `sale_post` posting row, or a void / refund / return with no `reversal` row, whose
 * `erpnext.posting.requested` event DEAD-LETTERED: the live path tried and gave up. An intent with an event still
 * live in the outbox is the drainer's; one that never had an event is not evidence of a failure and is left alone;
 * and one whose events have dead-lettered `SALE_REDRIVE_MAX_DEAD_LETTERS` times is not re-emitted again (the consumer
 * will not accept it; repair is manual). Re-emitting is idempotent downstream (the consumer's O-3 unique on
 * (tenant_id, source_ref_id)); a per-tenant try-lock keeps two overlapping ticks from both emitting.
 *
 * Every statement runs under ONE tenant's GUC (`isPlatformAdmin: false`); the explicit `tenant_id = $1` predicates
 * are belt-and-braces.
 */
import { emit, OUTBOX_EVENT_TYPES, runWithTenantContext } from "@data-pulse-2/db";
import type { Pool, PoolClient } from "pg";

import { outboxEventsRelationSql } from "../../outbox";
import {
  inRedriveWindowSql,
  SALE_REDRIVE_MAX_DEAD_LETTERS,
  saleRefundsRelationSql,
  saleReturnsRelationSql,
  salesRelationSql,
  saleVoidsRelationSql,
  type PostingIntentReemitter,
  type ReemittedIntents,
  type SaleRedriveWindow,
} from "../../sales";

/**
 * The source's posting events: none live (the drainer would own it), at least
 * one dead-lettered (the live path gave up), fewer than the cap ($5).
 */
const DEAD_LETTERED_ONLY = `NOT EXISTS (
         SELECT 1 FROM ${outboxEventsRelationSql("o")}
          WHERE o.tenant_id = $1 AND o.event_type = $4
            AND o.delivery_state IN ('pending', 'claimed', 'failed')
            AND o.payload->>'source_ref_id' = src.id::text)
     AND (SELECT count(*) FROM ${outboxEventsRelationSql("o")}
          WHERE o.tenant_id = $1 AND o.event_type = $4
            AND o.delivery_state = 'dead_lettered'
            AND o.payload->>'source_ref_id' = src.id::text) BETWEEN 1 AND $5::int - 1`;

/** No posting row exists for the source yet. */
const NO_POSTING_ROW = `NOT EXISTS (
         SELECT 1 FROM erpnext_posting_status p
          WHERE p.tenant_id = $1 AND p.source_ref_id = src.id)`;

/** Terminal-event tables that emit a `reversal` posting intent, as `<table> src`. */
const REVERSAL_SOURCES = [saleVoidsRelationSql("src"), saleRefundsRelationSql("src"), saleReturnsRelationSql("src")];

interface SourceRow {
  id: string;
  sale_id: string;
  store_id: string;
}

export class PgPostingIntentRedriveRepository implements PostingIntentReemitter {
  constructor(private readonly pool: Pool) {}

  async reemitMissingIntents(tenantId: string, window: SaleRedriveWindow, limit: number): Promise<ReemittedIntents> {
    return await runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      // Two overlapping ticks (a retry, or a tick slower than the interval)
      // would otherwise both pass the checks below and both emit.
      const locked = await client.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended('sale-redrive:' || $1::text, 0)) AS locked`,
        [tenantId],
      );
      if (!locked.rows[0]?.locked) return { salePost: 0, reversal: 0 };

      const params = [tenantId, window.minAgeMs, window.maxAgeMs, limit];
      const salePosts = await this.missing(
        client,
        `SELECT src.id, src.id AS sale_id, src.store_id, src.created_at FROM ${salesRelationSql("src")}
          WHERE src.tenant_id = $1 AND ${inRedriveWindowSql("src.processed_at")}`,
        params,
      );
      // sequential: intents are emitted under the tenant's advisory lock on one PoolClient (pg runs its queries one at a time).
      for (const row of salePosts) await this.emitIntent(client, tenantId, row, "sale_post");

      let reversal = 0;
      // sequential: intents are emitted under the tenant's advisory lock on one PoolClient (pg runs its queries one at a time).
      for (const source of REVERSAL_SOURCES) {
        const rows = await this.missing(
          client,
          `SELECT src.id, src.sale_id, src.store_id, src.created_at FROM ${source}
            WHERE src.tenant_id = $1 AND ${inRedriveWindowSql("src.created_at")}`,
          params,
        );
        for (const row of rows) await this.emitIntent(client, tenantId, row, "reversal");
        reversal += rows.length;
      }
      return { salePost: salePosts.length, reversal };
    });
  }

  /** Sources selected by `base` with no posting row whose events only dead-lettered. */
  private async missing(client: PoolClient, base: string, params: unknown[]): Promise<SourceRow[]> {
    const r = await client.query<SourceRow>(
      `SELECT id, sale_id, store_id FROM (${base}) src
        WHERE ${NO_POSTING_ROW}
          AND ${DEAD_LETTERED_ONLY}
        ORDER BY src.created_at
        LIMIT $6`,
      [params[0], params[1], params[2], OUTBOX_EVENT_TYPES.ERPNEXT_POSTING_REQUESTED, SALE_REDRIVE_MAX_DEAD_LETTERS, params[3]],
    );
    return r.rows;
  }

  /** The same event the capture / void / refund / return path emits. */
  private async emitIntent(
    client: PoolClient,
    tenantId: string,
    row: SourceRow,
    kind: "sale_post" | "reversal",
  ): Promise<void> {
    await emit(client, {
      eventType: OUTBOX_EVENT_TYPES.ERPNEXT_POSTING_REQUESTED,
      tenantId,
      storeId: row.store_id,
      payload: { sale_id: row.sale_id, store_id: row.store_id, kind, source_ref_id: row.id },
      correlationId: null,
    });
  }
}
