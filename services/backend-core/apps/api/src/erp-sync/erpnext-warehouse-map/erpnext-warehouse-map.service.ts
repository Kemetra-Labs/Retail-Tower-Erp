/**
 * ErpnextWarehouseMapService — 014-CRUD (T031, T033).
 *
 * The tenant-admin store↔ERPNext-Warehouse mapping set/list/retire/re-point
 * engine. Links a DP2 `stores` row to an ERPNext **Warehouse** reference
 * (`erpnext_warehouse_map`, migration 0018) — a PURE MAPPING / RECONCILIATION
 * layer, NOT a stock-authority handover (OQ-1, §IX, the SIGNED stock-impact
 * decision): DP2's 009 ledger stays the OPERATIONAL on-hand authority; ERPNext
 * owns VALUATION.
 *
 * Every write runs inside a single `runWithTenantContext` transaction so
 * `app.current_tenant` is set (fail-closed RLS) and partial state can never be
 * persisted. Discriminated-union results (`{ kind: "ok" | "not_found" |
 * "conflict" }`) are mapped to HTTP by the controller — mirrors
 * ErpnextItemMapService.
 *
 * Invariants enforced here:
 *   - §XII: `tenant_id` + actor come from `input` (controller sets them from
 *     `ctx`, never the body). The strict Zod DTO rejects body-smuggled fields.
 *   - OQ-2 forward-compat 1:1: a 2nd ACTIVE set for the same
 *     (tenant, store, 'stock') trips the `UQ_idx_erpnext_warehouse_map_active`
 *     partial-unique (23505) → conflict. v1 only ever writes `purpose='stock'`.
 *   - RT-433 (RT-290 M-2/M-3): one store per ERPNext Warehouse. A set whose
 *     ref is already held by an ACTIVE mapping in the tenant trips
 *     `UQ_idx_erpnext_warehouse_map_ref_active` (migration 0075) →
 *     warehouse_conflict. Retired rows never count (partial index).
 *   - §III optimistic concurrency: retire uses
 *     `... WHERE id = $1 AND version = $2 AND retired_at IS NULL`, incrementing
 *     version; a 0-row result (stale version, wrong-tenant RLS, or already
 *     retired) is a conflict / not_found.
 *   - NO ERPNext Bin/quantity is fetched or stored (OQ-1) — the reconciliation
 *     run is 017.
 *
 * RT-688 (RT-187 §5.1) — retiring a `stock` map ends the store's in-flight
 * stock reconciliation run in the same transaction: a bin-view request pulled
 * under the retired map can no longer be reported (its `requestRef` is bound to
 * the map), so the run could never complete and would block the scheduled
 * sweep (`skipped_running`) until the 2 h expiry. The run moves to `failed`
 * (`summary.failure.reason = warehouse_remapped`, one
 * `erpnext_reconciliation.run.failed` audit row) unless its Bin report is
 * already complete (it then waits for the reconciliation worker). The next
 * scheduled or on-demand run starts under the new mapping.
 *
 * 014 adds NO outbox event (the §8 carve, T002): the happy-path audit subjects
 * (`erpnext_warehouse_map.set` / `.retired`) are emitted by the `@Auditable`
 * decorator + AuditEmitterInterceptor on the controller routes (success-gated,
 * so effectively transaction-gated).
 */
import { Inject, Injectable, Optional } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";

import { failStockReconciliationRun, runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { Logger } from "@data-pulse-2/shared";

import {
  AUDIT_JOB_ENQUEUER,
  type AuditJobEnqueuer,
} from "../../audit/audit-job.enqueuer";
import { PG_POOL } from "../../database";
import { ROOT_LOGGER } from "../../common/logging.interceptor";
import type { ErpnextTransitWarehouseMapRow } from "./dto/erpnext-transit-warehouse-mapping.dto";
import type { ErpnextWarehouseMapRow } from "./dto/erpnext-warehouse-mapping.dto";

// ---------------------------------------------------------------------------
// DB row shape (snake_case) → service row (camelCase)
// ---------------------------------------------------------------------------

interface DbRow {
  id: string;
  store_id: string;
  purpose: "stock" | "returns";
  erpnext_warehouse_ref: string;
  version: number;
  set_by: string | null;
  set_at: Date;
  retired_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT_COLS = `id, store_id, purpose, erpnext_warehouse_ref, version,
  set_by, set_at, retired_at, created_at, updated_at`;

function toRow(r: DbRow): ErpnextWarehouseMapRow {
  return {
    id: r.id,
    storeId: r.store_id,
    purpose: r.purpose,
    erpnextWarehouseRef: r.erpnext_warehouse_ref,
    version: r.version,
    setBy: r.set_by,
    setAt: r.set_at,
    retiredAt: r.retired_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// ---------------------------------------------------------------------------
// Result discriminated unions
// ---------------------------------------------------------------------------

export type SetResult =
  | { kind: "ok"; row: ErpnextWarehouseMapRow }
  | { kind: "not_found" }
  | { kind: "conflict" }
  | { kind: "warehouse_conflict" };

export type RetireResult =
  | { kind: "ok"; row: ErpnextWarehouseMapRow }
  | { kind: "not_found" }
  | { kind: "conflict" };

// RT-1574: the tenant transit warehouse (`purpose = 'transit'`, `store_id` NULL, at most one active per tenant).

interface TransitDbRow {
  id: string;
  erpnext_warehouse_ref: string;
  version: number;
  set_by: string | null;
  set_at: Date;
  retired_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const TRANSIT_SELECT_COLS = `id, erpnext_warehouse_ref, version, set_by, set_at, retired_at, created_at, updated_at`;

function toTransitRow(r: TransitDbRow): ErpnextTransitWarehouseMapRow {
  return {
    id: r.id,
    erpnextWarehouseRef: r.erpnext_warehouse_ref,
    version: r.version,
    setBy: r.set_by,
    setAt: r.set_at,
    retiredAt: r.retired_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export type SetTransitResult =
  | { kind: "ok"; row: ErpnextTransitWarehouseMapRow }
  | { kind: "conflict" }
  | { kind: "warehouse_conflict" };

export type RetireTransitResult =
  | { kind: "ok"; row: ErpnextTransitWarehouseMapRow }
  | { kind: "not_found" }
  | { kind: "conflict" };

function isPgCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: unknown }).code === code
  );
}

/** RT-433: the unique active reverse index (one store per ERPNext Warehouse). */
const WAREHOUSE_REF_ACTIVE_INDEX = "UQ_idx_erpnext_warehouse_map_ref_active";

function violatedConstraint(err: unknown): unknown {
  return typeof err === "object" && err !== null && "constraint" in err
    ? (err as { constraint: unknown }).constraint
    : undefined;
}

@Injectable()
export class ErpnextWarehouseMapService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Optional()
    @Inject(AUDIT_JOB_ENQUEUER)
    private readonly auditEnqueuer?: AuditJobEnqueuer,
    @Optional() @Inject(ROOT_LOGGER) private readonly logger?: Logger,
  ) {}

  /**
   * Set a MANUAL mapping (`purpose='stock'` in v1). Scope-checks the store
   * first (non-disclosing 404 if absent/cross-tenant). The 1:1 active
   * partial-unique (OQ-2, on (tenant, store, purpose)) surfaces a 2nd active
   * set as conflict; a ref already held by an active mapping (RT-433) as
   * warehouse_conflict.
   */
  set(input: {
    readonly tenantId: string;
    readonly storeId: string;
    readonly erpnextWarehouseRef: string;
    readonly actorUserId: string;
  }): Promise<SetResult> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<SetResult> => {
        // Scope-check the store (RLS-filtered → cross-tenant returns 0 rows).
        const store = await client.query<{ id: string }>(
          `SELECT id FROM stores WHERE id = $1 LIMIT 1`,
          [input.storeId],
        );
        if (!store.rows[0]) {
          return { kind: "not_found" };
        }

        try {
          const inserted = await client.query<DbRow>(
            `INSERT INTO erpnext_warehouse_map
               (id, tenant_id, store_id, purpose, erpnext_warehouse_ref,
                set_by, version)
             VALUES ($1, $2, $3, 'stock', $4, $5, 1)
             RETURNING ${SELECT_COLS}`,
            [
              newId(),
              input.tenantId,
              input.storeId,
              input.erpnextWarehouseRef,
              input.actorUserId,
            ],
          );
          const row = toRow(inserted.rows[0]!);
          this.logger?.info(
            {
              tenant_id: input.tenantId,
              mapping_id: row.id,
              store_id: row.storeId,
              action: "erpnext_warehouse_map.set",
            },
            "erpnext-warehouse-map: set",
          );
          return { kind: "ok", row };
        } catch (err: unknown) {
          // 23505 = an active partial-unique: the Warehouse is already mapped
          // (RT-433), or the store/purpose already has an active mapping.
          if (isPgCode(err, "23505")) {
            return violatedConstraint(err) === WAREHOUSE_REF_ACTIVE_INDEX
              ? { kind: "warehouse_conflict" }
              : { kind: "conflict" };
          }
          // 23503 = FK violation: the store was deleted between the scope-check
          // SELECT and this INSERT (a narrow TOCTOU window under READ
          // COMMITTED). A vanished parent is correctly a non-disclosing
          // not_found, not a 500 — mirrors the 23505 handling.
          if (isPgCode(err, "23503")) {
            return { kind: "not_found" };
          }
          throw err;
        }
      },
    );
  }

  /** RTV-97: the store of a store mapping, or null. A mapping never changes its store. */
  storeOf(input: { readonly tenantId: string; readonly id: string }): Promise<string | null> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<string | null> => {
        const r = await client.query<{ store_id: string }>(
          `SELECT store_id FROM erpnext_warehouse_map WHERE id = $1 AND purpose <> 'transit'`,
          [input.id],
        );
        return r.rows[0]?.store_id ?? null;
      },
    );
  }

  /**
   * Retire an active mapping (soft-delete: set retired_at). Append-only —
   * a re-point is a retire here followed by a fresh `set` (never an in-place
   * identity rewrite; data-model §2). Optimistic concurrency:
   * `WHERE id = $1 AND version = $2 AND retired_at IS NULL`, version++. A
   * 0-row result is a conflict (stale version / already retired) or
   * not_found (RLS-filtered / fabricated id).
   *
   * Retiring a `stock` map also fails the store's in-flight stock run whose
   * report is not complete (RT-688, see the module doc), attributed to
   * `actorUserId` on its audit row.
   */
  retire(input: {
    readonly tenantId: string;
    readonly id: string;
    readonly version: number;
    /** The operator retiring the map (audit actor of a failed run). */
    readonly actorUserId?: string | null;
  }): Promise<RetireResult> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<RetireResult> => {
        const updated = await client.query<DbRow>(
          `UPDATE erpnext_warehouse_map
              SET retired_at = now(),
                  version    = version + 1,
                  updated_at = now()
            WHERE id          = $1
              AND version     = $2
              AND retired_at IS NULL
              AND purpose    <> 'transit'
           RETURNING ${SELECT_COLS}`,
          [input.id, input.version],
        );
        if (updated.rows[0]) {
          const row = toRow(updated.rows[0]);
          if (row.purpose === "stock") {
            await this.failInFlightStockRuns(client, input.tenantId, row, input.actorUserId ?? null);
          }
          this.logger?.info(
            {
              tenant_id: input.tenantId,
              mapping_id: row.id,
              action: "erpnext_warehouse_map.retired",
            },
            "erpnext-warehouse-map: retired",
          );
          return { kind: "ok", row };
        }
        // Disambiguate conflict (row exists but wrong version/state) from
        // not_found (no such row in this tenant — RLS-filtered / fabricated id).
        // The tenant transit row is not a store mapping (RT-1574): not_found here.
        const exists = await client.query<{ id: string }>(
          `SELECT id FROM erpnext_warehouse_map WHERE id = $1 AND purpose <> 'transit' LIMIT 1`,
          [input.id],
        );
        return exists.rows[0] ? { kind: "conflict" } : { kind: "not_found" };
      },
    );
  }

  /**
   * RT-688: fail the store's `running` stock runs whose report is not complete
   * (`warehouse_remapped`). Each run is re-checked under its row lock by
   * `failStockReconciliationRun`, so a report completing concurrently wins.
   */
  private async failInFlightStockRuns(
    client: PoolClient,
    tenantId: string,
    map: ErpnextWarehouseMapRow,
    actorUserId: string | null,
  ): Promise<void> {
    const running = await client.query<{ id: string }>(
      `SELECT id FROM erpnext_reconciliation_run
        WHERE store_id = $1 AND kind = 'stock' AND status = 'running'
        ORDER BY started_at, id`,
      [map.storeId],
    );
    // sequential: fails each in-flight run on one PoolClient (pg runs its queries one at a time).
    for (const { id } of running.rows) {
      const failed = await failStockReconciliationRun(client, {
        runId: id,
        auditEventId: newId(),
        tenantId,
        reason: "warehouse_remapped",
        actorUserId,
        actorLabel: null,
      });
      if (failed) {
        this.logger?.info(
          {
            tenant_id: tenantId,
            mapping_id: map.id,
            store_id: map.storeId,
            run_id: id,
            action: "erpnext_reconciliation.run.failed",
            reason: "warehouse_remapped",
          },
          "erpnext-warehouse-map: in-flight stock run failed on retire",
        );
      }
    }
  }

  /** List the tenant's ACTIVE store mappings (the transit row has its own read, RT-1574). */
  list(input: {
    readonly tenantId: string;
  }): Promise<ErpnextWarehouseMapRow[]> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<ErpnextWarehouseMapRow[]> => {
        const rows = await client.query<DbRow>(
          `SELECT ${SELECT_COLS} FROM erpnext_warehouse_map
            WHERE retired_at IS NULL AND purpose <> 'transit'
            ORDER BY set_at DESC, id`,
        );
        return rows.rows.map(toRow);
      },
    );
  }

  /** RT-1574: the tenant's active transit warehouse mapping, or null. */
  getTransit(input: { readonly tenantId: string }): Promise<ErpnextTransitWarehouseMapRow | null> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<ErpnextTransitWarehouseMapRow | null> => {
        const r = await client.query<TransitDbRow>(
          `SELECT ${TRANSIT_SELECT_COLS} FROM erpnext_warehouse_map
            WHERE purpose = 'transit' AND retired_at IS NULL
            LIMIT 1`,
        );
        return r.rows[0] ? toTransitRow(r.rows[0]) : null;
      },
    );
  }

  /**
   * RT-1574: set the tenant's transit warehouse (`purpose = 'transit'`, no store). A second active one trips
   * `UQ_idx_erpnext_warehouse_map_transit_active` (0125) → conflict; a Warehouse already held by any active mapping
   * trips the RT-433 ref index → warehouse_conflict.
   */
  setTransit(input: {
    readonly tenantId: string;
    readonly erpnextWarehouseRef: string;
    readonly actorUserId: string;
  }): Promise<SetTransitResult> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<SetTransitResult> => {
        try {
          const inserted = await client.query<TransitDbRow>(
            `INSERT INTO erpnext_warehouse_map
               (id, tenant_id, store_id, purpose, erpnext_warehouse_ref, set_by, version)
             VALUES ($1, $2, NULL, 'transit', $3, $4, 1)
             RETURNING ${TRANSIT_SELECT_COLS}`,
            [newId(), input.tenantId, input.erpnextWarehouseRef, input.actorUserId],
          );
          const row = toTransitRow(inserted.rows[0]!);
          this.logger?.info(
            { tenant_id: input.tenantId, mapping_id: row.id, action: "erpnext_warehouse_map.set", purpose: "transit" },
            "erpnext-warehouse-map: transit set",
          );
          return { kind: "ok", row };
        } catch (err: unknown) {
          if (isPgCode(err, "23505")) {
            return violatedConstraint(err) === WAREHOUSE_REF_ACTIVE_INDEX
              ? { kind: "warehouse_conflict" }
              : { kind: "conflict" };
          }
          throw err;
        }
      },
    );
  }

  /** RT-1574: retire the tenant's active transit row (optimistic `version`). Any other id is not_found. */
  retireTransit(input: {
    readonly tenantId: string;
    readonly id: string;
    readonly version: number;
  }): Promise<RetireTransitResult> {
    return runWithTenantContext(
      this.pool,
      { tenantId: input.tenantId, isPlatformAdmin: false },
      async (client): Promise<RetireTransitResult> => {
        const updated = await client.query<TransitDbRow>(
          `UPDATE erpnext_warehouse_map
              SET retired_at = now(), version = version + 1, updated_at = now()
            WHERE id = $1 AND version = $2 AND retired_at IS NULL AND purpose = 'transit'
           RETURNING ${TRANSIT_SELECT_COLS}`,
          [input.id, input.version],
        );
        if (updated.rows[0]) {
          const row = toTransitRow(updated.rows[0]);
          this.logger?.info(
            { tenant_id: input.tenantId, mapping_id: row.id, action: "erpnext_warehouse_map.retired", purpose: "transit" },
            "erpnext-warehouse-map: transit retired",
          );
          return { kind: "ok", row };
        }
        const exists = await client.query<{ id: string }>(
          `SELECT id FROM erpnext_warehouse_map WHERE id = $1 AND purpose = 'transit' LIMIT 1`,
          [input.id],
        );
        return exists.rows[0] ? { kind: "conflict" } : { kind: "not_found" };
      },
    );
  }
}
