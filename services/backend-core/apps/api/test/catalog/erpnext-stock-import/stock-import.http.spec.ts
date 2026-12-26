/**
 * RT-1288 — ERP-origin stock import ingestion, end to end over HTTP
 * (`erpnext-connector/stock-import.yaml` 1.1.0-draft; migration 0096).
 *
 * Drives the real controller behind the real `ConnectorAuthGuard` and
 * `ConnectorEnvironmentGuard` against Postgres (Testcontainers), with two
 * activated tenants that each have a mapped bucket warehouse and an anchor.
 *
 * Acceptance criteria covered (RT-1288):
 *   - import exactly once across replays and the run-start overlap;
 *   - a Retail-provenance voucher is not imported;
 *   - a Retail-family voucher without provenance → `unattributed_erp_movement`;
 *   - a correction without its reference → finding; with it → `erp_correction`;
 *   - an ERP-native return → a negative effect;
 *   - a cancellation → a compensating effect keyed `…:cancel`;
 *   - hold landing: an identity with an active hold lands in the hold status;
 *   - the anchor watermark excludes covered rows, at the microsecond boundary,
 *     and an import racing an activation reads the activation's anchor;
 *   - RT-1630 (RT-1384 Option B): a row created within the run's settle margin
 *     before the anchor snapshot is an `anchor_boundary` finding, never covered
 *     and never imported, once across a replay, also when a parked row resolves;
 *   - cross-tenant isolation;
 *   - pending-aware reconciliation (RT-428) expects the imported receipt;
 *   - plus the feed (page 0 / page k+1, refusal, conflicts, findings).
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Pool } from "pg";
import request from "supertest";

import { generateRawToken } from "@data-pulse-2/auth";
import { readPendingAwarePositions, runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";

import { GlobalExceptionFilter } from "../../../src/common/exception.filter";
import { PG_POOL } from "../../../src/database";
import { AuthGuard } from "../../../src/auth/auth.guard";
import { AuthTokenRepository } from "../../../src/auth/auth-token.repository";
import { ConnectorAuthGuard } from "../../../src/auth/connector-auth.guard";
import { SessionRepository } from "../../../src/auth/session.repository";
import { ErpnextStockImportController } from "../../../src/erp-sync/erpnext-stock-import/erpnext-stock-import.controller";
import { ErpnextStockImportService } from "../../../src/erp-sync/erpnext-stock-import/erpnext-stock-import.service";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import {
  ACTOR_A,
  ACTOR_B,
  PRODUCT_A_ACTIVE,
  PRODUCT_B_ACTIVE,
  STORE_A_X,
  STORE_B_X,
  TENANT_A,
  TENANT_B,
} from "../__support__/isolation-harness";
import { RUN_A, RUN_B, seedReconciliationFixture } from "../erpnext-reconciliation/__support__/seed-reconciliation";

const FEED = "/api/connector/v1/erpnext/stock-import-requests";
const WH_A = "ERP-WH-017A"; // seeded by seedReconciliationFixture for STORE_A_X
const WH_B = "ERP-WH-1288B";
const ITEM_A = "ERP-ITEM-1288A";
const ITEM_BATCH = "ERP-ITEM-1288-LOT";
const ITEM_B = "ERP-ITEM-1288B";
const PRODUCT_BATCH = "0a000000-0000-7000-8000-000000128801";
const IDENTITY_LOT1 = "0a000000-0000-7000-8000-000000128811";
const IDENTITY_OTHER = "0a000000-0000-7000-8000-000000128812";
const PRODUCT_OTHER = "0a000000-0000-7000-8000-000000128802";
/** RT-453: a batch product whose profile requires an expiry (its unknown Batch waits for the tracking master read). */
const ITEM_EXP = "ERP-ITEM-453-EXP";
const PRODUCT_EXP = "0a000000-0000-7000-8000-000000045301";
const CONNECTOR_A = "01900000-0000-7000-8000-000000128a01";
const CONNECTOR_B = "01900000-0000-7000-8000-000000128b01";
const ACTOR_USER = "01900000-0000-7000-8000-000000128c01";
/** The anchors' snapshot time (microsecond precision on purpose). */
const ANCHOR_READ_AT = "2026-11-10T00:00:00.123456Z";

let env: PgTestEnv | null = null;
let app: INestApplication | null = null;
let skip = false;
let tokenA = "";
let tokenB = "";

const savedDeploymentEnv = process.env["DEPLOYMENT_ENVIRONMENT"];
beforeAll(() => {
  process.env["DEPLOYMENT_ENVIRONMENT"] = "pilot";
});
afterAll(() => {
  if (savedDeploymentEnv === undefined) delete process.env["DEPLOYMENT_ENVIRONMENT"];
  else process.env["DEPLOYMENT_ENVIRONMENT"] = savedDeploymentEnv;
});

async function issueToken(tokens: AuthTokenRepository, tenantId: string, registrationId: string): Promise<string> {
  const raw = generateRawToken();
  await tokens.issue(raw, {
    id: newId(),
    tenantId,
    userId: ACTOR_USER,
    deviceId: null,
    scope: "connector",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    connectorRegistrationId: registrationId,
  } as Parameters<AuthTokenRepository["issue"]>[1]);
  return raw;
}

async function seedAnchor(tenantId: string, storeId: string, runId: string, warehouse: string, actor: string): Promise<void> {
  const a = env!.admin;
  await a.query(
    `INSERT INTO tenant_inventory_settings (tenant_id, updated_by, sale_effects_activated_at, sale_effects_activated_by)
     VALUES ($1, $2, now(), $2)
     ON CONFLICT (tenant_id) DO UPDATE SET sale_effects_activated_at = now(), sale_effects_activated_by = $2`,
    [tenantId, actor],
  );
  await a.query(
    `INSERT INTO inventory_anchors
       (id, tenant_id, store_id, stock_location_id, inventory_status, generation, source_run_id,
        snapshot_read_at, snapshot_recorded_at, erpnext_warehouse_ref, activated_at, coverage, created_by)
     VALUES ($1, $2, $3, (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable', 1, $4,
             $5::timestamptz, $5::timestamptz, $6, now(), '{}'::jsonb, $7)`,
    [newId(), tenantId, storeId, runId, ANCHOR_READ_AT, warehouse, actor],
  );
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err) {
    // Only a Docker start failure may be skipped; every later setup error fails the suite.
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      skip = true;
      // eslint-disable-next-line no-console
      console.warn(`[stock-import.http.spec] Docker unavailable: ${String(err)}`);
      return;
    }
    throw err;
  }
  {
    await applyAllUpAndCreateAppRole(env);
    await seedReconciliationFixture(env);
    const a = env.admin;
    await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'stock-import@svc.invalid', NULL) ON CONFLICT DO NOTHING`, [
      ACTOR_USER,
    ]);
    await a.query(
      `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref, set_by, version)
       VALUES (gen_random_uuid(), $1, $2, 'stock', $3, $4, 1)`,
      [TENANT_B, STORE_B_X, WH_B, ACTOR_B],
    );
    await a.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by, tracking_mode, expiry_required, is_active, retired_at)
       VALUES ($1, $3, 'Lot product', 'standard', $4, $4, 'batch', false, true, NULL),
              ($2, $3, 'Other lot product', 'standard', $4, $4, 'batch', false, true, NULL),
              ($5, $3, 'Expiry lot product', 'standard', $4, $4, 'batch', true, true, NULL)`,
      [PRODUCT_BATCH, PRODUCT_OTHER, TENANT_A, ACTOR_A, PRODUCT_EXP],
    );
    for (const [tenant, product, item, actor] of [
      [TENANT_A, PRODUCT_A_ACTIVE, ITEM_A, ACTOR_A],
      [TENANT_A, PRODUCT_BATCH, ITEM_BATCH, ACTOR_A],
      [TENANT_A, PRODUCT_EXP, ITEM_EXP, ACTOR_A],
      [TENANT_B, PRODUCT_B_ACTIVE, ITEM_B, ACTOR_B],
    ] as const) {
      await a.query(
        `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
         VALUES (gen_random_uuid(), $1, $2, $3, 'confirmed', 'manual', $4, now())`,
        [tenant, product, item, actor],
      );
    }
    await a.query(
      `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code)
       VALUES ($1, $3, $4, 'batch', 'LOT-1'), ($2, $3, $5, 'batch', 'LOT-OTHER')`,
      [IDENTITY_LOT1, IDENTITY_OTHER, TENANT_A, PRODUCT_BATCH, PRODUCT_OTHER],
    );
    await a.query(
      `INSERT INTO erpnext_tracking_map (id, tenant_id, tracking_identity_id, kind, erpnext_ref)
       VALUES (gen_random_uuid(), $1, $2, 'batch', 'LOT-1'), (gen_random_uuid(), $1, $3, 'batch', 'LOT-OTHER')`,
      [TENANT_A, IDENTITY_LOT1, IDENTITY_OTHER],
    );
    await a.query(
      `INSERT INTO tracking_holds (id, tenant_id, tracking_identity_id, tenant_product_ref, kind, reason_code, command_fingerprint, placed_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'quality_hold', 'quality_check', repeat('a', 64), $4)`,
      [TENANT_A, IDENTITY_LOT1, PRODUCT_BATCH, ACTOR_A],
    );
    await seedAnchor(TENANT_A, STORE_A_X, RUN_A, WH_A, ACTOR_A);
    await seedAnchor(TENANT_B, STORE_B_X, RUN_B, WH_B, ACTOR_B);
    // The anchor's Bin line for product A: 10 ea.
    await a.query(
      `INSERT INTO inventory_anchor_lines (id, anchor_id, tenant_id, tenant_product_ref, quantity, erp_stock_uom, erpnext_item_ref)
       SELECT gen_random_uuid(), id, tenant_id, $2, 10, 'ea', $3 FROM inventory_anchors WHERE store_id = $1`,
      [STORE_A_X, PRODUCT_A_ACTIVE, ITEM_A],
    );
    for (const [id, tenant, actor] of [
      [CONNECTOR_A, TENANT_A, ACTOR_USER],
      [CONNECTOR_B, TENANT_B, ACTOR_USER],
    ] as const) {
      await a.query(
        `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
         VALUES ($1, $2, 'Stock import', $3, 'pilot', $4)`,
        [id, tenant, `erp-${id.slice(-4)}.example`, actor],
      );
    }
    const tokens = new AuthTokenRepository(env.admin);
    tokenA = await issueToken(tokens, TENANT_A, CONNECTOR_A);
    tokenB = await issueToken(tokens, TENANT_B, CONNECTOR_B);

    const moduleRef = await Test.createTestingModule({
      controllers: [ErpnextStockImportController],
      providers: [
        { provide: PG_POOL, useFactory: (): Pool => env!.app },
        ErpnextStockImportService,
        { provide: SessionRepository, useValue: new SessionRepository(env.admin) },
        { provide: AuthTokenRepository, useValue: new AuthTokenRepository(env.admin) },
        AuthGuard,
        ConnectorAuthGuard,
      ],
    }).compile();
    app = moduleRef.createNestApplication({ bufferLogs: true });
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  }
}, 240_000);

afterAll(async () => {
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const http = () => request(app!.getHttpServer());
let seq = 0;
/** A fresh creation after the anchor, strictly increasing across the file. */
function nextCreation(): string {
  seq += 1;
  return new Date(Date.UTC(2026, 10, 11, 8, 0, seq)).toISOString().replace("Z", "+00:00");
}

interface RowOpts {
  ref?: string;
  index?: number;
  voucherType?: string;
  voucherNo?: string;
  detail?: string | null;
  purpose?: string | null;
  isReturn?: boolean;
  returnAgainst?: string | null;
  creation?: string;
  cancelled?: boolean;
  qty?: string;
  uom?: string;
  item?: string;
  batch?: string | null;
  provenance?: boolean;
  correctionRef?: string | null;
  /** RTV-131: the Batch's date (default null: it has none); "unsent": an older Connector. */
  expiry?: string | null;
}

function row(o: RowOpts = {}): Record<string, unknown> {
  return {
    ledgerEntryRef: o.ref ?? `SLE-${newId()}`,
    entryIndex: o.index ?? 0,
    voucherType: o.voucherType ?? "Purchase Receipt",
    voucherNo: o.voucherNo ?? `MAT-PRE-${newId().slice(-8)}`,
    voucherDetailNo: o.detail === undefined ? "row-1" : o.detail,
    purpose: o.purpose ?? null,
    isReturn: o.isReturn ?? false,
    returnAgainst: o.returnAgainst ?? null,
    postingDate: "2026-11-11",
    postingTime: "10:00:00",
    creation: o.creation ?? nextCreation(),
    isCancelled: o.cancelled ?? false,
    actualQty: o.qty ?? "5",
    stockUom: o.uom ?? "ea",
    erpnextItemRef: { doctype: "Item", name: o.item ?? ITEM_A },
    erpnextBatchRef: o.batch ? { doctype: "Batch", name: o.batch } : null,
    hasRetailProvenance: o.provenance ?? false,
    correctionRef: o.correctionRef ?? null,
    ...(o.batch && o.expiry !== "unsent" ? { batchExpiryDate: o.expiry ?? null } : {}),
  };
}

function report(rows: Record<string, unknown>[], exhausted = true): Record<string, unknown> {
  const last = rows[rows.length - 1];
  return {
    rows,
    readThrough: last
      ? { creation: last["creation"], ledgerEntryRef: last["ledgerEntryRef"], entryIndex: last["entryIndex"] }
      : null,
    exhausted: rows.length === 0 ? true : exhausted,
    readAt: "2026-11-11T12:00:00.000Z",
    refusal: null,
  };
}

/** Let the next pull open a new run (the run interval has passed for every closed run). */
async function rewindRuns(): Promise<void> {
  await env!.admin.query(
    `UPDATE erp_stock_import_runs SET started_at = started_at - interval '1 day', ended_at = ended_at - interval '1 day'
      WHERE status <> 'running'`,
  );
}

interface Item {
  requestRef: string;
  runRef: string;
  pageSeq: number;
  storeId: string;
  erpnextWarehouseRef: string;
  after: { creation: string; ledgerEntryRef: string | null; entryIndex: number | null } | null;
  overlapSeconds: number;
  settleSeconds: number;
  maxRows: number;
}

async function pull(token: string): Promise<Item[]> {
  const res = await http().get(FEED).set("Authorization", `Bearer ${token}`).expect(200);
  return res.body.items as Item[];
}

/** The open request for `warehouse`, opening a new run when none is open. */
async function openRequest(token: string, warehouse: string): Promise<Item> {
  await rewindRuns();
  const item = (await pull(token)).find((i) => i.erpnextWarehouseRef === warehouse);
  if (!item) throw new Error(`no open request for ${warehouse}`);
  return item;
}

function post(token: string, requestRef: string, body: object, key = `stockimport-${requestRef}`) {
  return http()
    .post(`${FEED}/${requestRef}/report`)
    .set("Authorization", `Bearer ${token}`)
    .set("Idempotency-Key", key)
    .send(body);
}

/** Report `rows` on a fresh request for tenant A's warehouse; returns the request. */
async function importA(rows: Record<string, unknown>[]): Promise<Item> {
  const item = await openRequest(tokenA, WH_A);
  await post(tokenA, item.requestRef, report(rows)).expect(201);
  return item;
}

async function rowRecord(ledgerEntryRef: string, index = 0) {
  const r = await env!.admin.query(
    `SELECT outcome, effect_key, effect_id, tracking_identity_id FROM erp_stock_import_rows
      WHERE ledger_entry_ref = $1 AND entry_index = $2`,
    [ledgerEntryRef, index],
  );
  return r.rows[0] as
    | { outcome: string; effect_key: string | null; effect_id: string | null; tracking_identity_id: string | null }
    | undefined;
}

async function findingsOf(ledgerEntryRef: string): Promise<string[]> {
  const r = await env!.admin.query(
    `SELECT f.kind FROM erp_stock_import_findings f JOIN erp_stock_import_rows r ON r.id = f.row_id
      WHERE r.ledger_entry_ref = $1`,
    [ledgerEntryRef],
  );
  return r.rows.map((x: { kind: string }) => x.kind);
}

async function effect(effectId: string) {
  const r = await env!.admin.query(
    `SELECT m.origin, m.event_type, m.movement_type, m.quantity::text AS quantity, m.source_system, m.external_id,
            m.inventory_status, m.tracking_identity_id, m.tenant_id, m.store_id,
            (m.stock_location_id = (SELECT id FROM stock_locations WHERE store_id = m.store_id AND kind = 'primary')) AS primary_location,
            i.state, i.erp_confirmed_at, i.posting_status_id
       FROM stock_movements m JOIN inventory_effect_integration i ON i.effect_id = m.id
      WHERE m.id = $1`,
    [effectId],
  );
  return r.rows[0];
}

async function effectsByKeyPrefix(prefix: string): Promise<number> {
  const r = await env!.admin.query(
    `SELECT count(*)::int AS n FROM stock_movements WHERE source_system = 'erpnext' AND external_id LIKE $1`,
    [`${prefix}%`],
  );
  return r.rows[0].n as number;
}

/** The effects of one voucher (any outcome's row), oldest first. */
async function effectsOfVoucher(voucherType: string, voucherNo: string) {
  const prefix = `${encodeURIComponent(voucherType)}:${encodeURIComponent(voucherNo)}:`;
  const r = await env!.admin.query(
    `SELECT id, external_id, quantity::text AS quantity, compensates_effect_id
       FROM stock_movements
      WHERE source_system = 'erpnext' AND starts_with(external_id, $1)
      ORDER BY received_at, id`,
    [prefix],
  );
  return r.rows as { id: string; external_id: string; quantity: string; compensates_effect_id: string | null }[];
}
const sum = (qs: { quantity: string }[]): number => qs.reduce((t, e) => t + Number(e.quantity), 0);

// ---------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------

describe("stockImportPullRequests — the feed", () => {
  it("refuses a non-connector caller (401)", async () => {
    if (skip) return;
    await http().get(FEED).expect(401);
  });

  it("opens a run per mapped warehouse of the caller's tenant only, page 0 with a null `after`", async () => {
    if (skip) return;
    const itemsA = await pull(tokenA);
    const itemsB = await pull(tokenB);
    const a = itemsA.find((i) => i.erpnextWarehouseRef === WH_A)!;
    expect(a).toEqual(
      expect.objectContaining({ pageSeq: 0, storeId: STORE_A_X, after: null, overlapSeconds: 0, settleSeconds: 300, maxRows: 100 }),
    );
    expect(itemsA.every((i) => i.erpnextWarehouseRef !== WH_B)).toBe(true);
    expect(itemsB.map((i) => i.erpnextWarehouseRef)).toEqual([WH_B]);
    // Re-pulling does not open a second run while one is running.
    const again = await pull(tokenA);
    expect(again.filter((i) => i.erpnextWarehouseRef === WH_A).map((i) => i.requestRef)).toEqual([a.requestRef]);
  });

  it("offers page k+1 after page k's report, with `after` = its readThrough as received", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    const r1 = row();
    await post(tokenA, item.requestRef, report([r1], false)).expect(201);
    const next = (await pull(tokenA)).find((i) => i.runRef === item.runRef)!;
    expect(next.pageSeq).toBe(item.pageSeq + 1);
    expect(next.after).toEqual({ creation: r1["creation"], ledgerEntryRef: r1["ledgerEntryRef"], entryIndex: 0 });
    expect(next.overlapSeconds).toBe(0);
    await post(tokenA, next.requestRef, report([])).expect(201);
  });

  it("starts the next run's page 0 at the last readThrough minus the overlap (≥ 3600 + settle)", async () => {
    if (skip) return;
    const last = await env!.admin.query(
      `SELECT read_through_creation FROM erp_stock_import_pages p JOIN erp_stock_import_runs r ON r.id = p.run_id
        WHERE r.erpnext_warehouse_ref = $1 AND p.read_through_creation IS NOT NULL ORDER BY p.recorded_at DESC LIMIT 1`,
      [WH_A],
    );
    const item = await openRequest(tokenA, WH_A);
    expect(item.overlapSeconds).toBe(3900);
    expect(item.after!.ledgerEntryRef).toBeNull();
    expect(item.after!.entryIndex).toBeNull();
    const expected = new Date((last.rows[0].read_through_creation as Date).getTime() - 3900 * 1000);
    expect(new Date(item.after!.creation).getTime()).toBe(expected.getTime());
    await post(tokenA, item.requestRef, report([])).expect(201);
  });
});

// ---------------------------------------------------------------------------
// Import and classification (DC-4)
// ---------------------------------------------------------------------------

describe("stockImportReportRows — DC-4 import", () => {
  it("imports a Purchase Receipt once: erp_external, external, erp_confirmed_at = creation, primary/sellable", async () => {
    if (skip) return;
    const r = row({ voucherNo: "MAT-PRE-0001", detail: "pri-1", qty: "5.25" });
    await importA([r]);
    const rec = (await rowRecord(r["ledgerEntryRef"] as string))!;
    expect(rec.outcome).toBe("imported");
    // 1.1.0-draft: the base tuple, then `ledgerEntryRef` and `entryIndex`.
    expect(rec.effect_key).toBe(`Purchase%20Receipt:MAT-PRE-0001:pri-1:${WH_A}:${encodeURIComponent(r["ledgerEntryRef"] as string)}:0`);
    const e = await effect(rec.effect_id!);
    expect(e).toEqual(
      expect.objectContaining({
        origin: "erp_external",
        event_type: "erp_procurement_receipt",
        movement_type: "inbound",
        quantity: "5.2500",
        source_system: "erpnext",
        inventory_status: "sellable",
        primary_location: true,
        state: "external",
        posting_status_id: null,
        tenant_id: TENANT_A,
        store_id: STORE_A_X,
      }),
    );
    expect((e.erp_confirmed_at as Date).getTime()).toBe(new Date(r["creation"] as string).getTime());
  });

  it("stores the ledger row's posting stamp as read, microseconds kept (RT-1424, condition C)", async () => {
    if (skip) return;
    const r = row({ voucherNo: "MAT-PRE-STAMP", detail: "stamp-1" });
    r["postingDate"] = "2026-11-12";
    r["postingTime"] = "09:59:30.25";
    await importA([r]);
    const stored = await env!.admin.query(
      `SELECT posting_date::text AS d, posting_time::text AS t, outcome FROM erp_stock_import_rows WHERE ledger_entry_ref = $1`,
      [r["ledgerEntryRef"]],
    );
    expect(stored.rows).toEqual([{ d: "2026-11-12", t: "09:59:30.25", outcome: "imported" }]);
  });

  it("imports exactly once across a replay, a re-report and the overlap re-read", async () => {
    if (skip) return;
    const r = row({ voucherNo: "MAT-PRE-ONCE", detail: "once-1" });
    const item = await openRequest(tokenA, WH_A);
    const body = report([r]);
    await post(tokenA, item.requestRef, body).expect(201);
    // Same key, same body: replayed.
    const replay = await post(tokenA, item.requestRef, body).expect(200);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    expect(replay.body).toEqual(expect.objectContaining({ requestRef: item.requestRef, recordedRowCount: 1, exhausted: true }));
    // A later run re-reads the same row (overlap): recorded once, no second effect.
    await importA([r]);
    expect(await effectsByKeyPrefix("Purchase%20Receipt:MAT-PRE-ONCE:")).toBe(1);
    const n = await env!.admin.query(`SELECT count(*)::int AS n FROM erp_stock_import_rows WHERE ledger_entry_ref = $1`, [
      r["ledgerEntryRef"],
    ]);
    expect(n.rows[0].n).toBe(1);
  });

  it("answers 409 import_report_conflict for another key and idempotency_key_conflict for another body", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    const body = report([row()]);
    await post(tokenA, item.requestRef, body).expect(201);
    const other = await post(tokenA, item.requestRef, body, `another-key-${newId()}`).expect(409);
    expect(other.body.error.code).toBe("import_report_conflict");
    const changed = await post(tokenA, item.requestRef, report([row()])).expect(409);
    expect(changed.body.error.code).toBe("idempotency_key_conflict");
  });

  it("never imports a Retail-provenance voucher", async () => {
    if (skip) return;
    const r = row({ voucherType: "Sales Invoice", voucherNo: "SINV-RT-1", qty: "-1", provenance: true });
    await importA([r]);
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("retail_provenance");
    expect(await findingsOf(r["ledgerEntryRef"] as string)).toEqual([]);
    expect(await effectsByKeyPrefix("Sales%20Invoice:SINV-RT-1:")).toBe(0);
  });

  it("raises an unattributed ERP movement for a Retail-family voucher without provenance", async () => {
    if (skip) return;
    const r = row({ voucherType: "Sales Invoice", voucherNo: "SINV-ERP-1", qty: "-2" });
    await importA([r]);
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("finding");
    expect(await findingsOf(r["ledgerEntryRef"] as string)).toEqual(["unattributed_erp_movement"]);
    expect(await effectsByKeyPrefix("Sales%20Invoice:SINV-ERP-1:")).toBe(0);
  });

  it("raises a finding for a correction without its reference and imports one with it", async () => {
    if (skip) return;
    const without = row({ voucherType: "Stock Reconciliation", voucherNo: "RECO-1", purpose: "Stock Reconciliation", qty: "-1" });
    const withRef = row({
      voucherType: "Stock Reconciliation",
      voucherNo: "RECO-2",
      purpose: "Stock Reconciliation",
      qty: "-1",
      correctionRef: "BG-0001",
    });
    await importA([without, withRef]);
    expect(await findingsOf(without["ledgerEntryRef"] as string)).toEqual(["unattributed_erp_movement"]);
    const rec = (await rowRecord(withRef["ledgerEntryRef"] as string))!;
    expect(rec.outcome).toBe("imported");
    expect((await effect(rec.effect_id!)).event_type).toBe("erp_correction");
  });

  it("maps Manufacture, Repack and opening Stock Reconciliation to their ERP event types", async () => {
    if (skip) return;
    const rows = [
      row({ voucherType: "Stock Entry", voucherNo: "STE-MFG-1", purpose: "Manufacture" }),
      row({ voucherType: "Stock Entry", voucherNo: "STE-RPK-1", purpose: "Repack" }),
      row({ voucherType: "Stock Reconciliation", voucherNo: "RECO-OPEN-1", purpose: "Opening Stock" }),
      row({ voucherType: "Stock Entry", voucherNo: "STE-MI-1", purpose: "Material Issue", qty: "-1" }),
    ];
    await importA(rows);
    const types = [];
    for (const r of rows.slice(0, 3)) {
      const rec = (await rowRecord(r["ledgerEntryRef"] as string))!;
      types.push((await effect(rec.effect_id!)).event_type);
    }
    expect(types).toEqual(["erp_manufacturing", "erp_manufacturing", "erp_opening_stock"]);
    expect(await findingsOf(rows[3]!["ledgerEntryRef"] as string)).toEqual(["unattributed_erp_movement"]);
  });

  it("imports an ERP-native Purchase Return as a negative (outbound) procurement effect", async () => {
    if (skip) return;
    const r = row({ voucherNo: "MAT-PRE-RET-1", isReturn: true, returnAgainst: "MAT-PRE-0001", qty: "-2" });
    await importA([r]);
    const e = await effect((await rowRecord(r["ledgerEntryRef"] as string))!.effect_id!);
    expect(e).toEqual(expect.objectContaining({ event_type: "erp_procurement_receipt", movement_type: "outbound", quantity: "-2.0000" }));
  });

  it("compensates a cancellation with a `…:cancel` effect (DC-6)", async () => {
    if (skip) return;
    const original = row({ voucherNo: "MAT-PRE-CXL", detail: "cxl-1", qty: "4", cancelled: true });
    const reverse = row({ voucherNo: "MAT-PRE-CXL", detail: "cxl-1", qty: "-4", cancelled: true });
    await importA([original, reverse]);
    const o = (await rowRecord(original["ledgerEntryRef"] as string))!;
    const v = (await rowRecord(reverse["ledgerEntryRef"] as string))!;
    // The reverse row has its own `ledgerEntryRef`; it takes its original's key plus `cancel` (DC-6).
    expect(o.effect_key).toBe(
      `Purchase%20Receipt:MAT-PRE-CXL:cxl-1:${WH_A}:${encodeURIComponent(original["ledgerEntryRef"] as string)}:0`,
    );
    expect(v.effect_key).toBe(`${o.effect_key}:cancel`);
    expect((await effect(o.effect_id!)).quantity).toBe("4.0000");
    expect((await effect(v.effect_id!)).quantity).toBe("-4.0000");
  });

  it("keeps two ledger rows of one voucher row, warehouse and Batch apart (1.1.0-draft key), never a duplicate", async () => {
    if (skip) return;
    const first = row({ voucherNo: "MAT-PRE-DUP", detail: "dup-1" });
    const second = row({ voucherNo: "MAT-PRE-DUP", detail: "dup-1", ref: `SLE-${newId()}` });
    await importA([first, second]);
    const a = (await rowRecord(first["ledgerEntryRef"] as string))!;
    const b = (await rowRecord(second["ledgerEntryRef"] as string))!;
    expect([a.outcome, b.outcome]).toEqual(["imported", "imported"]);
    expect(a.effect_key).not.toBe(b.effect_key);
    expect(await findingsOf(second["ledgerEntryRef"] as string)).toEqual([]);
  });

  it("RTV-108: imports a listed ERPNext unit in the product's own unit; any other stays uom_mismatch", async () => {
    if (skip) return;
    const listed = row({ uom: "Nos", qty: "3" });
    const other = row({ uom: "box" });
    const item = await openRequest(tokenA, WH_A);
    expect(item).toMatchObject({ acceptsUnitMap: true });
    const unitMap = [{ retailUnit: "ea", erpnextUom: "Nos" }, { retailUnit: "carton", erpnextUom: "box" }];
    await post(tokenA, item.requestRef, { ...report([listed, other]), unitMap }).expect(201);
    const rec = (await rowRecord(listed["ledgerEntryRef"] as string))!;
    expect(rec.outcome).toBe("imported");
    const written = await env!.admin.query(`SELECT quantity::text AS quantity, stocking_unit FROM stock_movements WHERE id = $1`, [rec.effect_id]);
    expect(written.rows[0]).toEqual({ quantity: "3.0000", stocking_unit: "ea" });
    expect(await findingsOf(other["ledgerEntryRef"] as string)).toEqual(["uom_mismatch"]);
    // Without the list (an older Connector) the same unit is a finding, as before.
    const unlisted = row({ uom: "Nos" });
    await importA([unlisted]);
    expect(await findingsOf(unlisted["ledgerEntryRef"] as string)).toEqual(["uom_mismatch"]);
  });

  it("refuses a unit list that names one unit twice", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    const unitMap = [{ retailUnit: "ea", erpnextUom: "Nos" }, { retailUnit: "ea", erpnextUom: "box" }];
    await post(tokenA, item.requestRef, { ...report([]), unitMap }).expect(400);
    await post(tokenA, item.requestRef, report([])).expect(201);
  });

  it("raises unknown_item, uom_mismatch, unkeyable_row and quantity_precision findings", async () => {
    if (skip) return;
    const unknown = row({ item: "NOT-MAPPED" });
    const uom = row({ uom: "box" });
    const unkeyable = row({ detail: null });
    const precise = row({ qty: "1.123456" });
    await importA([unknown, uom, unkeyable, precise]);
    expect(await findingsOf(unknown["ledgerEntryRef"] as string)).toEqual(["unknown_item"]);
    expect(await findingsOf(uom["ledgerEntryRef"] as string)).toEqual(["uom_mismatch"]);
    expect(await findingsOf(unkeyable["ledgerEntryRef"] as string)).toEqual(["unkeyable_row"]);
    expect(await findingsOf(precise["ledgerEntryRef"] as string)).toEqual(["quantity_precision"]);
  });
});

// ---------------------------------------------------------------------------
// Tracking: hold landing and the RT-453 hand-off
// ---------------------------------------------------------------------------

describe("stockImportReportRows — tracking", () => {
  it("lands at the identity's hold status when it has an active hold (G7-4)", async () => {
    if (skip) return;
    const r = row({ item: ITEM_BATCH, batch: "LOT-1", qty: "3" });
    await importA([r]);
    const rec = (await rowRecord(r["ledgerEntryRef"] as string))!;
    expect(rec.tracking_identity_id).toBe(IDENTITY_LOT1);
    const e = await effect(rec.effect_id!);
    expect(e).toEqual(expect.objectContaining({ inventory_status: "quality_hold", tracking_identity_id: IDENTITY_LOT1 }));
  });

  it("refuses another product's Batch and a tracked row without a Batch", async () => {
    if (skip) return;
    const foreignLot = row({ item: ITEM_BATCH, batch: "LOT-OTHER" });
    const noLot = row({ item: ITEM_BATCH });
    await importA([foreignLot, noLot]);
    expect(await findingsOf(foreignLot["ledgerEntryRef"] as string)).toEqual(["tracking_mismatch"]);
    expect(await findingsOf(noLot["ledgerEntryRef"] as string)).toEqual(["tracking_mismatch"]);
  });
});

// ---------------------------------------------------------------------------
// RT-453: identity birth from an import row, and the awaiting-row re-drive
// ---------------------------------------------------------------------------

describe("stockImportReportRows — identity birth (RT-453, G7-3)", () => {
  async function identityOfBatch(batch: string): Promise<{ id: string; code: string; product: string; expiry: string | null } | undefined> {
    const r = await env!.admin.query(
      `SELECT i.id, i.code, i.tenant_product_ref AS product, i.expiry_date::text AS expiry
         FROM erpnext_tracking_map m JOIN tracking_identities i ON i.id = m.tracking_identity_id
        WHERE m.tenant_id = $1 AND m.erpnext_ref = $2`,
      [TENANT_A, batch],
    );
    return r.rows[0];
  }

  async function resolutionOf(ledgerEntryRef: string) {
    const r = await env!.admin.query(
      `SELECT res.outcome, res.effect_key, res.effect_id, res.tracking_identity_id
         FROM erp_stock_import_row_resolutions res JOIN erp_stock_import_rows r ON r.id = res.row_id
        WHERE r.ledger_entry_ref = $1`,
      [ledgerEntryRef],
    );
    return r.rows as Array<{ outcome: string; effect_key: string | null; effect_id: string | null; tracking_identity_id: string }>;
  }

  /** What the tracking master read would birth (identity + edge map), done by hand for the API test. */
  async function bornByMasterRead(batch: string, expiry: string): Promise<string> {
    const id = newId();
    await env!.admin.query(
      `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code, expiry_date, origin)
       VALUES ($1, $2, $3, 'batch', $4, $5::date, 'erp_external')`,
      [id, TENANT_A, PRODUCT_EXP, batch, expiry],
    );
    await env!.admin.query(
      `INSERT INTO erpnext_tracking_map (id, tenant_id, tracking_identity_id, kind, erpnext_ref)
       VALUES (gen_random_uuid(), $1, $2, 'batch', $3)`,
      [TENANT_A, id, batch],
    );
    return id;
  }

  it("births an unknown Batch of a product needing no expiry from the row, and imports at it", async () => {
    if (skip) return;
    const r = row({ item: ITEM_BATCH, batch: "LOT-NEW", qty: "4" });
    await importA([r]);
    const born = await identityOfBatch("LOT-NEW");
    expect(born).toEqual({ id: expect.any(String), code: "LOT-NEW", product: PRODUCT_BATCH, expiry: null });
    const rec = (await rowRecord(r["ledgerEntryRef"] as string))!;
    expect(rec.outcome).toBe("imported");
    expect(rec.tracking_identity_id).toBe(born!.id);
    expect(await effect(rec.effect_id!)).toEqual(
      expect.objectContaining({ tracking_identity_id: born!.id, inventory_status: "sellable", quantity: "4.0000" }),
    );
    const birth = await env!.admin.query(
      `SELECT b.source, b.import_row_id = r.id AS names_row, b.erpnext_item_ref, b.erpnext_batch_ref
         FROM tracking_identity_births b JOIN erp_stock_import_rows r ON r.ledger_entry_ref = $1
        WHERE b.tracking_identity_id = $2`,
      [r["ledgerEntryRef"], born!.id],
    );
    expect(birth.rows).toEqual([
      { source: "stock_import", names_row: true, erpnext_item_ref: ITEM_BATCH, erpnext_batch_ref: "LOT-NEW" },
    ]);
    // A second receipt of the same Batch finds the identity: never a second birth.
    await importA([row({ item: ITEM_BATCH, batch: "LOT-NEW", qty: "1" })]);
    const count = await env!.admin.query(`SELECT count(*)::int AS n FROM erpnext_tracking_map WHERE erpnext_ref = 'LOT-NEW'`);
    expect(count.rows[0].n).toBe(1);
  });

  it.each([
    ["a product needing no expiry", () => ({ item: ITEM_BATCH, product: PRODUCT_BATCH, batch: "LOT-DATED" })],
    ["an expiry-required product", () => ({ item: ITEM_EXP, product: PRODUCT_EXP, batch: "LOT-DATED-EXP" })],
  ])("births the Batch of %s with the date the row carries, already expired or not (RTV-131)", async (_what, who) => {
    if (skip) return;
    const { item, product, batch } = who();
    const r = row({ item, batch, expiry: "2020-01-31" });
    await importA([r]);
    expect(await identityOfBatch(batch)).toEqual(expect.objectContaining({ product, expiry: "2020-01-31" }));
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("imported");
    const erp = await env!.admin.query(
      `SELECT erp_expiry_date::text AS date, erp_expiry_read_at IS NOT NULL AS read, erp_expiry_store_id IS NOT NULL AS store
         FROM erpnext_tracking_map WHERE erpnext_ref = $1`,
      [batch],
    );
    expect(erp.rows).toEqual([{ date: "2020-01-31", read: true, store: true }]);
  });

  it("parks the unknown Batch of a row that says nothing about its date, so no till sells it undated (RTV-131)", async () => {
    if (skip) return;
    const r = row({ item: ITEM_BATCH, batch: "LOT-OLD-CONNECTOR", expiry: "unsent" });
    await importA([r]);
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("awaiting_identity");
    expect(await identityOfBatch("LOT-OLD-CONNECTOR")).toBeUndefined();
  });

  it("refuses a Batch name that is not a lot code (never invented, never trimmed)", async () => {
    if (skip) return;
    const r = row({ item: ITEM_BATCH, batch: "LOT-PAD " });
    await importA([r]);
    expect(await findingsOf(r["ledgerEntryRef"] as string)).toEqual(["tracking_mismatch"]);
    expect(await identityOfBatch("LOT-PAD ")).toBeUndefined();
  });

  it("parks an expiry-required product's unknown Batch, then imports it once the identity is born", async () => {
    if (skip) return;
    const r = row({ item: ITEM_EXP, batch: "EXP-1", qty: "3" });
    await importA([r]);
    const rec = (await rowRecord(r["ledgerEntryRef"] as string))!;
    expect(rec.outcome).toBe("awaiting_identity");
    expect(rec.effect_id).toBeNull();
    expect(await identityOfBatch("EXP-1")).toBeUndefined();
    // The next report finds nothing to resolve yet.
    await importA([]);
    expect(await resolutionOf(r["ledgerEntryRef"] as string)).toEqual([]);

    const identity = await bornByMasterRead("EXP-1", "2027-05-31");
    await importA([]);
    const [res] = await resolutionOf(r["ledgerEntryRef"] as string);
    expect(res).toEqual(expect.objectContaining({ outcome: "imported", tracking_identity_id: identity }));
    expect(await effect(res!.effect_id!)).toEqual(
      expect.objectContaining({
        tracking_identity_id: identity,
        event_type: "erp_procurement_receipt",
        origin: "erp_external",
        quantity: "3.0000",
        state: "external",
      }),
    );
    // The 0096 row record is unchanged; a later report resolves nothing twice.
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("awaiting_identity");
    await importA([]);
    expect(await resolutionOf(r["ledgerEntryRef"] as string)).toHaveLength(1);
  });

  it("RTV-108: a parked row in a listed ERPNext unit is imported later in the product's own unit", async () => {
    if (skip) return;
    const unitMap = [{ retailUnit: "ea", erpnextUom: "Nos" }];
    const send = async (rows: Record<string, unknown>[]) => {
      const item = await openRequest(tokenA, WH_A);
      await post(tokenA, item.requestRef, { ...report(rows), unitMap }).expect(201);
    };
    // The product already holds stock counted in "ea".
    await bornByMasterRead("EXP-UNIT-0", "2027-05-31");
    await importA([row({ item: ITEM_EXP, batch: "EXP-UNIT-0", qty: "1" })]);
    const r = row({ item: ITEM_EXP, batch: "EXP-UNIT", qty: "2", uom: "Nos" });
    await send([r]);
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("awaiting_identity");
    await bornByMasterRead("EXP-UNIT", "2027-05-31");
    await send([]);
    const [res] = await resolutionOf(r["ledgerEntryRef"] as string);
    expect(res!.outcome).toBe("imported");
    const written = await env!.admin.query(`SELECT quantity::text AS quantity, stocking_unit FROM stock_movements WHERE id = $1`, [res!.effect_id]);
    expect(written.rows[0]).toEqual({ quantity: "2.0000", stocking_unit: "ea" });
  });

  it("resolves a parked receipt and its cancellation in recording order (the reverse row compensates)", async () => {
    if (skip) return;
    const original = row({ item: ITEM_EXP, batch: "EXP-CXL", voucherNo: "MAT-PRE-453-CXL", detail: "cxl-1", qty: "5" });
    const reverse = row({
      item: ITEM_EXP,
      batch: "EXP-CXL",
      voucherNo: "MAT-PRE-453-CXL",
      detail: "cxl-1",
      qty: "-5",
      cancelled: true,
    });
    await importA([original, reverse]);
    expect((await rowRecord(original["ledgerEntryRef"] as string))!.outcome).toBe("awaiting_identity");
    expect((await rowRecord(reverse["ledgerEntryRef"] as string))!.outcome).toBe("awaiting_identity");
    await bornByMasterRead("EXP-CXL", "2027-05-31");
    await importA([]);
    const [o] = await resolutionOf(original["ledgerEntryRef"] as string);
    const [v] = await resolutionOf(reverse["ledgerEntryRef"] as string);
    expect(o!.outcome).toBe("imported");
    expect(v!.outcome).toBe("imported");
    expect(v!.effect_key).toBe(`${o!.effect_key}:cancel`);
    const compensates = await env!.admin.query(`SELECT compensates_effect_id FROM stock_movements WHERE id = $1`, [v!.effect_id]);
    expect(compensates.rows[0].compensates_effect_id).toBe(o!.effect_id);
  });

  it("resolves a parked tracked pair on its recorded keys once the identity is born (RT-453 on the new keys)", async () => {
    if (skip) return;
    const voucherNo = "RECO-TRK-PARKED";
    const exp = (o: RowOpts) =>
      row({
        voucherType: "Stock Reconciliation",
        purpose: "Stock Reconciliation",
        correctionRef: "BG-1397",
        item: ITEM_EXP,
        batch: "EXP-1397",
        detail: "park-1",
        voucherNo,
        ...o,
      });
    const out = exp({ qty: "-4" });
    const inn = exp({ qty: "3" });
    const revOut = exp({ qty: "4", cancelled: true });
    await importA([out, inn, revOut]);
    for (const r of [out, inn, revOut]) expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("awaiting_identity");
    await bornByMasterRead("EXP-1397", "2027-05-31");
    await importA([]);
    const res = await Promise.all([out, inn, revOut].map(async (r) => (await resolutionOf(r["ledgerEntryRef"] as string))[0]!));
    expect(res.map((x) => x.outcome)).toEqual(["imported", "imported", "imported"]);
    expect(res[2]!.effect_key).toBe(`${res[0]!.effect_key}:cancel`);
    expect(res[0]!.effect_key).not.toBe(res[1]!.effect_key);
    expect(sum(await effectsOfVoucher("Stock Reconciliation", voucherNo))).toBe(3);
  });

  it("records the event type on every classified row (0103)", async () => {
    if (skip) return;
    const r = row({ item: ITEM_EXP, batch: "EXP-ET", voucherType: "Stock Reconciliation", purpose: "Opening Stock" });
    await importA([r]);
    const et = await env!.admin.query(`SELECT outcome, event_type FROM erp_stock_import_rows WHERE ledger_entry_ref = $1`, [
      r["ledgerEntryRef"],
    ]);
    expect(et.rows).toEqual([{ outcome: "awaiting_identity", event_type: "erp_opening_stock" }]);
  });
});

// ---------------------------------------------------------------------------
// Anchor watermark (DC-8)
// ---------------------------------------------------------------------------

describe("stockImportReportRows — anchor watermark", () => {
  /** A creation `seconds` before the gen-1 anchor snapshot (2026-11-10T00:00:00.123456Z). */
  const beforeAnchor = (seconds: number): string =>
    new Date(Date.parse("2026-11-10T00:00:00.000Z") - seconds * 1000).toISOString().replace(".000Z", ".123456Z");

  async function findingDetail(ledgerEntryRef: string) {
    const r = await env!.admin.query(
      `SELECT f.kind, f.detail FROM erp_stock_import_findings f JOIN erp_stock_import_rows r ON r.id = f.row_id
        WHERE r.ledger_entry_ref = $1`,
      [ledgerEntryRef],
    );
    return r.rows as Array<{ kind: string; detail: Record<string, unknown> }>;
  }

  it("records a row 299 s before the snapshot as an anchor_boundary finding: not covered, not imported (RT-1630)", async () => {
    if (skip) return;
    const r = row({ voucherNo: "MAT-PRE-B299", creation: beforeAnchor(299) });
    await importA([r]);
    const rec = (await rowRecord(r["ledgerEntryRef"] as string))!;
    expect(rec.outcome).toBe("finding");
    expect(rec.effect_id).toBeNull();
    expect(await findingDetail(r["ledgerEntryRef"] as string)).toEqual([
      {
        kind: "anchor_boundary",
        detail: expect.objectContaining({
          voucherType: "Purchase Receipt",
          voucherNo: "MAT-PRE-B299",
          creation: beforeAnchor(299),
          snapshotReadAt: expect.any(String),
          settleSeconds: 300,
        }),
      },
    ]);
    expect(await effectsByKeyPrefix("Purchase%20Receipt:MAT-PRE-B299:")).toBe(0);
  });

  it("keeps a row 301 s, or exactly 300 s, before the snapshot covered (unchanged)", async () => {
    if (skip) return;
    const r301 = row({ voucherNo: "MAT-PRE-B301", creation: beforeAnchor(301) });
    const r300 = row({ voucherNo: "MAT-PRE-B300", creation: beforeAnchor(300) });
    await importA([r301, r300]);
    for (const r of [r301, r300]) {
      expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("covered");
      expect(await findingsOf(r["ledgerEntryRef"] as string)).toEqual([]);
    }
  });

  it("records a row at the anchor snapshot as anchor_boundary and imports one a microsecond later", async () => {
    if (skip) return;
    const at = row({ voucherNo: "MAT-PRE-AT", creation: "2026-11-10T02:00:00.123456+02:00" });
    const after = row({ voucherNo: "MAT-PRE-AFTER", creation: "2026-11-10T00:00:00.123457Z" });
    await importA([at, after]);
    expect((await rowRecord(at["ledgerEntryRef"] as string))!.outcome).toBe("finding");
    expect(await findingsOf(at["ledgerEntryRef"] as string)).toEqual(["anchor_boundary"]);
    expect((await rowRecord(after["ledgerEntryRef"] as string))!.outcome).toBe("imported");
  });

  it("records an anchor_boundary finding once across a replay and the overlap re-read", async () => {
    if (skip) return;
    const r = row({ voucherNo: "MAT-PRE-BREPLAY", creation: beforeAnchor(10) });
    const item = await openRequest(tokenA, WH_A);
    const body = report([r]);
    await post(tokenA, item.requestRef, body).expect(201);
    const replay = await post(tokenA, item.requestRef, body).expect(200);
    expect(replay.headers["idempotent-replayed"]).toBe("true");
    await importA([r]);
    expect(await findingsOf(r["ledgerEntryRef"] as string)).toEqual(["anchor_boundary"]);
    expect(await effectsByKeyPrefix("Purchase%20Receipt:MAT-PRE-BREPLAY:")).toBe(0);
  });

  it("never lets a reverse row compensate an anchor_boundary original under the same anchor", async () => {
    if (skip) return;
    const original = row({ voucherNo: "MAT-PRE-BCANCEL", detail: "bc", qty: "4", cancelled: true, creation: beforeAnchor(60) });
    const reverse = row({ voucherNo: "MAT-PRE-BCANCEL", detail: "bc", qty: "-4", cancelled: true });
    await importA([original, reverse]);
    expect(await findingsOf(original["ledgerEntryRef"] as string)).toEqual(["anchor_boundary"]);
    expect(await findingsOf(reverse["ledgerEntryRef"] as string)).toEqual(["duplicate_effect_key"]);
    expect(await effectsByKeyPrefix("Purchase%20Receipt:MAT-PRE-BCANCEL:")).toBe(0);
  });

  it("reads the anchor an activation commits while the report waits (one consistent read)", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    const r = row({ voucherNo: "MAT-PRE-RACE", creation: "2026-11-10T12:00:00Z" });
    const holder = await env!.admin.connect();
    try {
      await holder.query("BEGIN");
      // What activation does: the settings key EXCLUSIVE, then a new anchor generation.
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended('tenant_inventory_settings' || ':' || $1::text, 0))`, [
        TENANT_A,
      ]);
      const pending = post(tokenA, item.requestRef, report([r])).then((res) => res.status);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const waiting = await env!.admin.query(
        `SELECT count(*)::int AS n FROM erp_stock_import_rows WHERE ledger_entry_ref = $1`,
        [r["ledgerEntryRef"]],
      );
      expect(waiting.rows[0].n).toBe(0);
      await holder.query(
        `INSERT INTO inventory_anchors
           (id, tenant_id, store_id, stock_location_id, inventory_status, generation, source_run_id,
            snapshot_read_at, snapshot_recorded_at, erpnext_warehouse_ref, activated_at, coverage, created_by)
         VALUES ($1, $2, $3, (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable', 2, $4,
                 '2026-11-10T13:00:00Z', '2026-11-10T13:00:00Z', $5, now(), '{}'::jsonb, $6)`,
        [newId(), TENANT_A, STORE_A_X, RUN_A, WH_A, ACTOR_A],
      );
      await holder.query("COMMIT");
      expect(await pending).toBe(201);
    } finally {
      holder.release();
    }
    // Generation 2's snapshot (13:00) contains the 12:00 row: covered, not imported twice.
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("covered");
  });

  it("resolves a parked row inside a newer anchor's settle margin as an anchor_boundary finding (RT-1630)", async () => {
    if (skip) return;
    // Parked under generation 2 (13:00): after it, an unknown Batch of an expiry-required product.
    const r = row({ item: ITEM_EXP, batch: "EXP-1630", qty: "2", creation: "2026-11-10T13:28:20Z" });
    await importA([r]);
    expect((await rowRecord(r["ledgerEntryRef"] as string))!.outcome).toBe("awaiting_identity");
    // A newer generation read at 13:30: the row is 100 s before it, inside the 300 s margin.
    await env!.admin.query(
      `INSERT INTO inventory_anchors
         (id, tenant_id, store_id, stock_location_id, inventory_status, generation, source_run_id,
          snapshot_read_at, snapshot_recorded_at, erpnext_warehouse_ref, activated_at, coverage, created_by)
       SELECT $1, $2, $3, (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable',
              max(generation) + 1, $4, '2026-11-10T13:30:00Z', '2026-11-10T13:30:00Z', $5, now(), '{}'::jsonb, $6
         FROM inventory_anchors WHERE store_id = $3`,
      [newId(), TENANT_A, STORE_A_X, RUN_A, WH_A, ACTOR_A],
    );
    // What the tracking master read would birth, by hand.
    const identity = newId();
    await env!.admin.query(
      `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code, expiry_date, origin)
       VALUES ($1, $2, $3, 'batch', 'EXP-1630', '2027-05-31'::date, 'erp_external')`,
      [identity, TENANT_A, PRODUCT_EXP],
    );
    await env!.admin.query(
      `INSERT INTO erpnext_tracking_map (id, tenant_id, tracking_identity_id, kind, erpnext_ref)
       VALUES (gen_random_uuid(), $1, $2, 'batch', 'EXP-1630')`,
      [TENANT_A, identity],
    );
    await importA([]);
    await importA([]);
    const res = await env!.admin.query(
      `SELECT res.outcome, res.effect_id FROM erp_stock_import_row_resolutions res
         JOIN erp_stock_import_rows r ON r.id = res.row_id WHERE r.ledger_entry_ref = $1`,
      [r["ledgerEntryRef"]],
    );
    expect(res.rows).toEqual([{ outcome: "finding", effect_id: null }]);
    expect(await findingDetail(r["ledgerEntryRef"] as string)).toEqual([
      { kind: "anchor_boundary", detail: expect.objectContaining({ resolution: "awaiting_identity", settleSeconds: 300 }) },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Refusal, cross-tenant, reconciliation
// ---------------------------------------------------------------------------

describe("stockImportReportRows — refusal, isolation and reconciliation", () => {
  it("records a refusal as an unmapped_warehouse finding and does not advance the run", async () => {
    if (skip) return;
    const item = await openRequest(tokenB, WH_B);
    const refusal = { rows: [], readThrough: null, exhausted: false, readAt: "2026-11-11T12:00:00Z", refusal: { reason: "unknown_warehouse" } };
    await post(tokenB, item.requestRef, refusal).expect(201);
    const f = await env!.admin.query(
      `SELECT kind, row_id FROM erp_stock_import_findings WHERE page_id = $1`,
      [item.requestRef],
    );
    expect(f.rows).toEqual([{ kind: "unmapped_warehouse", row_id: null }]);
    const run = await env!.admin.query(`SELECT status FROM erp_stock_import_runs WHERE id = $1`, [item.runRef]);
    expect(run.rows[0].status).toBe("refused");
    // The next run starts again from the same position (nothing was read: `after` null).
    const next = await openRequest(tokenB, WH_B);
    expect(next.runRef).not.toBe(item.runRef);
    expect(next.after).toBeNull();
    await post(tokenB, next.requestRef, report([])).expect(201);
  });

  it("is tenant-isolated: another tenant's requestRef is a non-disclosing 404 and nothing leaks", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    const res = await post(tokenB, item.requestRef, report([row({ item: ITEM_B })])).expect(404);
    expect(res.body.error.code).toBe("not_found");
    expect((await pull(tokenB)).some((i) => i.requestRef === item.requestRef)).toBe(false);
    // Tenant B's own import never lands in tenant A's store.
    const b = await openRequest(tokenB, WH_B);
    const rb = row({ item: ITEM_B, voucherNo: "MAT-PRE-B1" });
    await post(tokenB, b.requestRef, report([rb])).expect(201);
    const e = await effect((await rowRecord(rb["ledgerEntryRef"] as string))!.effect_id!);
    expect(e).toEqual(expect.objectContaining({ tenant_id: TENANT_B, store_id: STORE_B_X }));
    // RLS: tenant A's context sees none of tenant B's import rows.
    const seen = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
      c.query(`SELECT count(*)::int AS n FROM erp_stock_import_rows WHERE tenant_id = $1`, [TENANT_B]),
    );
    expect(seen.rows[0].n).toBe(0);
    await post(tokenA, item.requestRef, report([])).expect(201);
  });

  it("pending-aware reconciliation (RT-428) expects the imported Purchase Receipt (match inputs)", async () => {
    if (skip) return;
    const before = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
      readPendingAwarePositions(c, STORE_A_X),
    );
    // No position yet (the latest anchor has no line for it and nothing moved since) reads as 0.
    const baseBook = Number(before.find((p) => p.tenantProductRef === PRODUCT_A_ACTIVE)?.expectedErpBook ?? "0");
    await importA([row({ voucherNo: "MAT-PRE-RECON", qty: "7" })]);
    const after = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
      readPendingAwarePositions(c, STORE_A_X),
    );
    const p = after.find((x) => x.tenantProductRef === PRODUCT_A_ACTIVE)!;
    // A Bin that already holds the receipt reads expected_erp_book + 7, with no
    // pending term: the classifier's `match` (pending-aware-classify.ts).
    expect(Number(p.expectedErpBook) - baseBook).toBe(7);
    expect(Number(p.pendingErp)).toBe(0);
    expect(Number(p.pendingRetail)).toBe(0);
    expect(p.operationalUnit).toBe("ea");
  });
});

describe("stockImportReportRows — body rules (400)", () => {
  it("refuses a readThrough that is not the last row's position", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    const body = report([row(), row()]);
    (body["readThrough"] as Record<string, unknown>)["entryIndex"] = 7;
    const res = await post(tokenA, item.requestRef, body).expect(400);
    expect(res.body.error.code).toBe("validation_error");
    await post(tokenA, item.requestRef, report([])).expect(201);
  });

  it("refuses a body-supplied store or a float quantity", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    await post(tokenA, item.requestRef, { ...report([]), storeId: STORE_A_X }).expect(400);
    await post(tokenA, item.requestRef, report([{ ...row(), actualQty: 5 }])).expect(400);
    await post(tokenA, item.requestRef, report([])).expect(201);
  });
});

// ---------------------------------------------------------------------------
// Independent-review fixes (RT-1288)
// ---------------------------------------------------------------------------

describe("review fixes", () => {
  it("never compensates an original that was not imported (no stock-out of a receipt never booked)", async () => {
    if (skip) return;
    const LATE_ITEM = "ERP-ITEM-1288-LATE";
    const original = row({ voucherNo: "MAT-PRE-LATE", detail: "late-1", item: LATE_ITEM, qty: "6", cancelled: true });
    await importA([original]);
    expect(await findingsOf(original["ledgerEntryRef"] as string)).toEqual(["unknown_item"]);
    // The item is mapped afterwards; the voucher's cancellation (reverse row) now resolves.
    const product = newId();
    await env!.admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, 'Late', 'standard', $3, $3)`,
      [product, TENANT_A, ACTOR_A],
    );
    await env!.admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'confirmed', 'manual', $4, now())`,
      [TENANT_A, product, LATE_ITEM, ACTOR_A],
    );
    const reverse = row({ voucherNo: "MAT-PRE-LATE", detail: "late-1", item: LATE_ITEM, qty: "-6", cancelled: true });
    await importA([reverse]);
    expect(await findingsOf(reverse["ledgerEntryRef"] as string)).toEqual(["duplicate_effect_key"]);
    expect(await effectsByKeyPrefix("Purchase%20Receipt:MAT-PRE-LATE:")).toBe(0);
  });

  it("links the cancel effect to the effect it compensates", async () => {
    if (skip) return;
    const original = row({ voucherNo: "MAT-PRE-CMP", detail: "cmp-1", qty: "2", cancelled: true });
    const reverse = row({ voucherNo: "MAT-PRE-CMP", detail: "cmp-1", qty: "-2", cancelled: true });
    await importA([original, reverse]);
    const o = (await rowRecord(original["ledgerEntryRef"] as string))!;
    const v = (await rowRecord(reverse["ledgerEntryRef"] as string))!;
    const r = await env!.admin.query(`SELECT compensates_effect_id FROM stock_movements WHERE id = $1`, [v.effect_id]);
    expect(r.rows[0].compensates_effect_id).toBe(o.effect_id);
  });

  it("stores the ERP document as {doctype, name} and keeps erpConfirmedAt's contract meaning in the positions read", async () => {
    if (skip) return;
    const r = row({ voucherNo: "MAT-PRE-DOC" });
    await importA([r]);
    const rec = (await rowRecord(r["ledgerEntryRef"] as string))!;
    const i = await env!.admin.query(`SELECT erp_document_ref FROM inventory_effect_integration WHERE effect_id = $1`, [rec.effect_id]);
    expect(JSON.parse(i.rows[0].erp_document_ref as string)).toEqual({ doctype: "Purchase Receipt", name: "MAT-PRE-DOC" });
    const positions = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
      readPendingAwarePositions(c, STORE_A_X),
    );
    // No `confirmed` effect exists in this store: an external effect's creation is not a posted-ack time.
    expect(positions.every((p) => p.latestErpConfirmedAt === null)).toBe(true);
  });

  it("records an over-long key as unkeyable_row and refuses an entryIndex above INTEGER (400)", async () => {
    if (skip) return;
    const arabic = "م".repeat(140);
    const long = row({ voucherType: arabic, voucherNo: arabic, detail: arabic, item: ITEM_A });
    await importA([long]);
    expect(await findingsOf(long["ledgerEntryRef"] as string)).toEqual(["unkeyable_row"]);
    const item = await openRequest(tokenA, WH_A);
    const big = report([row({ index: 2_147_483_648 })]);
    expect((await post(tokenA, item.requestRef, big).expect(400)).body.error.code).toBe("validation_error");
    await post(tokenA, item.requestRef, report([])).expect(201);
  });

  it("offers an open page below the caller's cursor again once it is two minutes old, and ends pagination there", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    // A later page of the caller's own tenant, as the cursor a pull returned.
    const later = "ffffffff-ffff-7fff-bfff-ffffffffffff";
    const run = newId();
    const map = await env!.admin.query(`SELECT id FROM erpnext_warehouse_map WHERE erpnext_warehouse_ref = $1`, [WH_A]);
    await env!.admin.query(
      `INSERT INTO erp_stock_import_runs (id, tenant_id, store_id, warehouse_map_id, erpnext_warehouse_ref, status, settle_seconds, overlap_seconds, ended_at)
       VALUES ($1, $2, $3, $4, $5, 'completed', 300, 3900, now())`,
      [run, TENANT_A, STORE_A_X, map.rows[0].id, WH_A],
    );
    await env!.admin.query(
      `INSERT INTO erp_stock_import_pages (id, tenant_id, run_id, page_seq, max_rows) VALUES ($1, $2, $3, 0, 100)`,
      [later, TENANT_A, run],
    );
    const ahead = await http().get(`${FEED}?since=${later}`).set("Authorization", `Bearer ${tokenA}`).expect(200);
    expect(ahead.body.items).toEqual([]);
    await env!.admin.query(`UPDATE erp_stock_import_pages SET issued_at = now() - interval '3 minutes' WHERE id = $1`, [
      item.requestRef,
    ]);
    const again = await http().get(`${FEED}?since=${later}&limit=1`).set("Authorization", `Bearer ${tokenA}`).expect(200);
    expect(again.body.items.map((i: Item) => i.requestRef)).toEqual([item.requestRef]);
    expect(again.body.cursor).toBe(later);
    // No forward progress: no continuation token that would repeat the same page.
    expect(again.body.next_page_token).toBeNull();
    await post(tokenA, item.requestRef, report([])).expect(201);
  });

  it("refuses another tenant's cursor (non-disclosing 404) and accepts the from-start sentinel", async () => {
    if (skip) return;
    const item = await openRequest(tokenA, WH_A);
    const foreign = await http().get(`${FEED}?since=${item.requestRef}`).set("Authorization", `Bearer ${tokenB}`).expect(404);
    expect(foreign.body.error.code).toBe("not_found");
    await http().get(`${FEED}?since=00000000-0000-0000-0000-000000000000`).set("Authorization", `Bearer ${tokenB}`).expect(200);
    await post(tokenA, item.requestRef, report([])).expect(201);
  });

  it("checks a product's first movement against its anchor line's ERP unit", async () => {
    if (skip) return;
    const ANCHORED = "ERP-ITEM-1288-ANCHORED";
    const product = newId();
    await env!.admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, 'Anchored', 'standard', $3, $3)`,
      [product, TENANT_A, ACTOR_A],
    );
    await env!.admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'confirmed', 'manual', $4, now())`,
      [TENANT_A, product, ANCHORED, ACTOR_A],
    );
    await env!.admin.query(
      `INSERT INTO inventory_anchor_lines (id, anchor_id, tenant_id, tenant_product_ref, quantity, erp_stock_uom, erpnext_item_ref)
       SELECT gen_random_uuid(), id, tenant_id, $2, 4, 'kg', $3 FROM inventory_anchors
        WHERE store_id = $1 ORDER BY generation DESC LIMIT 1`,
      [STORE_A_X, product, ANCHORED],
    );
    const box = row({ item: ANCHORED, uom: "ea" });
    const kg = row({ item: ANCHORED, uom: "kg" });
    await importA([box, kg]);
    expect(await findingsOf(box["ledgerEntryRef"] as string)).toEqual(["uom_mismatch"]);
    expect((await rowRecord(kg["ledgerEntryRef"] as string))!.outcome).toBe("imported");
  });

  it("compensates an original a later anchor generation holds, even if it was a finding when read", async () => {
    if (skip) return;
    const LATER = "ERP-ITEM-1288-LATER";
    const original = row({ voucherNo: "MAT-PRE-GEN3", detail: "g3", item: LATER, qty: "6", cancelled: true, creation: "2026-11-10T14:00:00Z" });
    await importA([original]);
    expect(await findingsOf(original["ledgerEntryRef"] as string)).toEqual(["unknown_item"]);
    const product = newId();
    await env!.admin.query(
      `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, 'Later', 'standard', $3, $3)`,
      [product, TENANT_A, ACTOR_A],
    );
    await env!.admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'confirmed', 'manual', $4, now())`,
      [TENANT_A, product, LATER, ACTOR_A],
    );
    // A later anchor generation whose snapshot (15:00) holds the 14:00 receipt.
    await env!.admin.query(
      `INSERT INTO inventory_anchors
         (id, tenant_id, store_id, stock_location_id, inventory_status, generation, source_run_id,
          snapshot_read_at, snapshot_recorded_at, erpnext_warehouse_ref, activated_at, coverage, created_by)
       SELECT $1, $2, $3, (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable',
              max(generation) + 1, $4, '2026-11-10T15:00:00Z', '2026-11-10T15:00:00Z', $5, now(), '{}'::jsonb, $6
         FROM inventory_anchors WHERE store_id = $3`,
      [newId(), TENANT_A, STORE_A_X, RUN_A, WH_A, ACTOR_A],
    );
    const reverse = row({ voucherNo: "MAT-PRE-GEN3", detail: "g3", item: LATER, qty: "-6", cancelled: true, creation: "2026-11-10T16:00:00Z" });
    await importA([reverse]);
    const v = (await rowRecord(reverse["ledgerEntryRef"] as string))!;
    expect(v.outcome).toBe("imported");
    // Paired with the earlier read (a finding then): its own key plus `cancel`.
    const o = (await rowRecord(original["ledgerEntryRef"] as string))!;
    expect(v.effect_key).toBe(`${o.effect_key}:cancel`);
    expect(v.effect_key).toBe(
      `Purchase%20Receipt:MAT-PRE-GEN3:g3:${WH_A}:${encodeURIComponent(original["ledgerEntryRef"] as string)}:0:cancel`,
    );
  });
});

// ---------------------------------------------------------------------------
// RT-1397: the 1.1.0-draft key and CANCELLATION PAIRING
// ---------------------------------------------------------------------------

describe("stock-import 1.1.0-draft: per-ledger-row key and cancellation pairing (RT-1397)", () => {
  /** A tracked Stock Reconciliation row (a governed correction), one voucher row, warehouse and Batch. */
  const tracked = (o: RowOpts) =>
    row({
      voucherType: "Stock Reconciliation",
      purpose: "Stock Reconciliation",
      correctionRef: "BG-1397",
      item: ITEM_BATCH,
      batch: "LOT-1",
      detail: "trk-1",
      ...o,
    });

  it("imports the out row and the in row of a tracked Stock Reconciliation under two keys (-4, +3: net -1)", async () => {
    if (skip) return;
    const out = tracked({ voucherNo: "RECO-TRK-PAIR", qty: "-4" });
    const inn = tracked({ voucherNo: "RECO-TRK-PAIR", qty: "3" });
    await importA([out, inn]);
    const a = (await rowRecord(out["ledgerEntryRef"] as string))!;
    const b = (await rowRecord(inn["ledgerEntryRef"] as string))!;
    expect([a.outcome, b.outcome]).toEqual(["imported", "imported"]);
    expect(a.effect_key).not.toBe(b.effect_key);
    expect(await findingsOf(out["ledgerEntryRef"] as string)).toEqual([]);
    expect(await findingsOf(inn["ledgerEntryRef"] as string)).toEqual([]);
    const effects = await effectsOfVoucher("Stock Reconciliation", "RECO-TRK-PAIR");
    expect(effects).toHaveLength(2);
    expect(sum(effects)).toBe(-1);
  });

  it("pairs a pair cancelled before its first read: each reverse row takes its own original's `cancel` key", async () => {
    if (skip) return;
    const voucherNo = "RECO-TRK-CXL";
    const c = [nextCreation(), nextCreation(), nextCreation(), nextCreation()] as const;
    const out = tracked({ voucherNo, qty: "-4", cancelled: true, creation: c[0] });
    const inn = tracked({ voucherNo, qty: "3", cancelled: true, creation: c[1] });
    const revOut = tracked({ voucherNo, qty: "4", cancelled: true, creation: c[2] });
    const revIn = tracked({ voucherNo, qty: "-3", cancelled: true, creation: c[3] });
    await importA([out, inn, revOut, revIn]);
    const [o, i, ro, ri] = await Promise.all(
      [out, inn, revOut, revIn].map(async (r) => (await rowRecord(r["ledgerEntryRef"] as string))!),
    );
    expect([o!.outcome, i!.outcome, ro!.outcome, ri!.outcome]).toEqual(["imported", "imported", "imported", "imported"]);
    expect(ro!.effect_key).toBe(`${o!.effect_key}:cancel`);
    expect(ri!.effect_key).toBe(`${i!.effect_key}:cancel`);
    const links = await env!.admin.query(`SELECT id, compensates_effect_id FROM stock_movements WHERE id = ANY($1::uuid[])`, [
      [ro!.effect_id, ri!.effect_id],
    ]);
    const compensates = new Map(links.rows.map((x: { id: string; compensates_effect_id: string }) => [x.id, x.compensates_effect_id]));
    expect(compensates.get(ro!.effect_id!)).toBe(o!.effect_id);
    expect(compensates.get(ri!.effect_id!)).toBe(i!.effect_id);
    expect(sum(await effectsOfVoucher("Stock Reconciliation", voucherNo))).toBe(0);
  });

  it("pairs reverse rows with originals read live in an earlier page", async () => {
    if (skip) return;
    const voucherNo = "RECO-TRK-LIVE";
    const out = tracked({ voucherNo, qty: "-4" });
    const inn = tracked({ voucherNo, qty: "3" });
    await importA([out, inn]);
    const revOut = tracked({ voucherNo, qty: "4", cancelled: true });
    const revIn = tracked({ voucherNo, qty: "-3", cancelled: true });
    await importA([revOut, revIn]);
    const o = (await rowRecord(out["ledgerEntryRef"] as string))!;
    const i = (await rowRecord(inn["ledgerEntryRef"] as string))!;
    expect((await rowRecord(revOut["ledgerEntryRef"] as string))!.effect_key).toBe(`${o.effect_key}:cancel`);
    expect((await rowRecord(revIn["ledgerEntryRef"] as string))!.effect_key).toBe(`${i.effect_key}:cancel`);
    expect(sum(await effectsOfVoucher("Stock Reconciliation", voucherNo))).toBe(0);
  });

  it("loses and doubles no quantity in the equal-and-opposite ambiguity (-4, +4 first read already cancelled)", async () => {
    if (skip) return;
    const voucherNo = "RECO-TRK-AMBIG";
    const out = tracked({ voucherNo, qty: "-4", cancelled: true });
    const inn = tracked({ voucherNo, qty: "4", cancelled: true });
    const revOut = tracked({ voucherNo, qty: "4", cancelled: true });
    const revIn = tracked({ voucherNo, qty: "-4", cancelled: true });
    await importA([out, inn, revOut, revIn]);
    const recs = await Promise.all(
      [out, inn, revOut, revIn].map(async (r) => (await rowRecord(r["ledgerEntryRef"] as string))!),
    );
    expect(recs.map((x) => x.outcome)).toEqual(["imported", "imported", "imported", "imported"]);
    // The in row pairs as the reverse of the out row (the contract's known ambiguity); every row still keys once.
    expect(recs[1]!.effect_key).toBe(`${recs[0]!.effect_key}:cancel`);
    expect(new Set(recs.map((x) => x.effect_key)).size).toBe(4);
    const effects = await effectsOfVoucher("Stock Reconciliation", voucherNo);
    expect(effects).toHaveLength(4);
    // Each of the four reported movements is booked exactly once: -4 +4 +4 -4.
    expect(effects.map((e) => Number(e.quantity)).sort((x, y) => x - y)).toEqual([-4, -4, 4, 4]);
    expect(sum(effects)).toBe(0);
  });

  it("nets a cancelled untracked Opening Stock (+5, then the reverse -5) to zero", async () => {
    if (skip) return;
    const voucherNo = "RECO-OPEN-CXL";
    const open = row({ voucherType: "Stock Reconciliation", purpose: "Opening Stock", voucherNo, detail: "open-1", qty: "5", cancelled: true });
    const reverse = row({ voucherType: "Stock Reconciliation", purpose: "Opening Stock", voucherNo, detail: "open-1", qty: "-5", cancelled: true });
    await importA([open, reverse]);
    const o = (await rowRecord(open["ledgerEntryRef"] as string))!;
    const v = (await rowRecord(reverse["ledgerEntryRef"] as string))!;
    expect(v.effect_key).toBe(`${o.effect_key}:cancel`);
    const effects = await effectsOfVoucher("Stock Reconciliation", voucherNo);
    expect(effects).toHaveLength(2);
    expect(sum(effects)).toBe(0);
    expect(effects.find((e) => e.id === v.effect_id)!.compensates_effect_id).toBe(o.effect_id);
  });

  it("never pairs a reverse row with an original of the same creation (strictly earlier only)", async () => {
    if (skip) return;
    const voucherNo = "MAT-PRE-SAMETS";
    const at = nextCreation();
    const first = row({ voucherNo, detail: "ts-1", qty: "2", cancelled: true, creation: at });
    const second = row({ voucherNo, detail: "ts-1", qty: "-2", cancelled: true, creation: at });
    await importA([first, second]);
    const a = (await rowRecord(first["ledgerEntryRef"] as string))!;
    const b = (await rowRecord(second["ledgerEntryRef"] as string))!;
    expect(b.effect_key).not.toBe(`${a.effect_key}:cancel`);
    expect(b.effect_key?.endsWith(":cancel")).toBe(false);
  });

  it("compensates an original once: a second equal-and-opposite reverse row keys itself", async () => {
    if (skip) return;
    const voucherNo = "MAT-PRE-ONCEREV";
    const original = row({ voucherNo, detail: "or-1", qty: "2" });
    const reverse1 = row({ voucherNo, detail: "or-1", qty: "-2", cancelled: true });
    const reverse2 = row({ voucherNo, detail: "or-1", qty: "-2", cancelled: true });
    await importA([original, reverse1, reverse2]);
    const o = (await rowRecord(original["ledgerEntryRef"] as string))!;
    const r1 = (await rowRecord(reverse1["ledgerEntryRef"] as string))!;
    const r2 = (await rowRecord(reverse2["ledgerEntryRef"] as string))!;
    expect(r1.effect_key).toBe(`${o.effect_key}:cancel`);
    expect(r2.effect_key?.endsWith(":cancel")).toBe(false);
    expect(new Set([o.effect_key, r1.effect_key, r2.effect_key]).size).toBe(3);
  });

  it("skips the overlap re-read of a pair before any key or pairing (no second effect, no second compensation)", async () => {
    if (skip) return;
    const voucherNo = "RECO-TRK-OVERLAP";
    const out = tracked({ voucherNo, qty: "-4" });
    const inn = tracked({ voucherNo, qty: "3" });
    const revOut = tracked({ voucherNo, qty: "4", cancelled: true });
    await importA([out, inn, revOut]);
    const before = await effectsOfVoucher("Stock Reconciliation", voucherNo);
    expect(before).toHaveLength(3);
    // A later run re-reads all three rows (overlap), then a new reverse row arrives.
    await importA([out, inn, revOut]);
    expect(await effectsOfVoucher("Stock Reconciliation", voucherNo)).toHaveLength(3);
    const rows = await env!.admin.query(
      `SELECT count(*)::int AS n FROM erp_stock_import_rows WHERE ledger_entry_ref = ANY($1::text[])`,
      [[out, inn, revOut].map((r) => r["ledgerEntryRef"])],
    );
    expect(rows.rows[0].n).toBe(3);
    const revIn = tracked({ voucherNo, qty: "-3", cancelled: true });
    await importA([revIn]);
    const o = (await rowRecord(out["ledgerEntryRef"] as string))!;
    const i = (await rowRecord(inn["ledgerEntryRef"] as string))!;
    expect((await rowRecord(revOut["ledgerEntryRef"] as string))!.effect_key).toBe(`${o.effect_key}:cancel`);
    expect((await rowRecord(revIn["ledgerEntryRef"] as string))!.effect_key).toBe(`${i.effect_key}:cancel`);
    expect(sum(await effectsOfVoucher("Stock Reconciliation", voucherNo))).toBe(0);
  });
});
