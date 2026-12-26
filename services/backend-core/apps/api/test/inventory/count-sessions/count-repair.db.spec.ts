/**
 * Jira RTV-32 — a count repairs what ERPNext never learned, against real Postgres (Testcontainers, every migration, the
 * NOBYPASSRLS `app_test` role). ERPNext itself is the acknowledgement: `adjusted` means it took the counted quantity.
 *
 *   1. which lines are sent (G6-2): agreeing with Retail Tower is not enough when ERPNext is known to miss something;
 *   2. what an answer settles: the hand movements move with the line, and only when ERPNext really holds the count;
 *   3. a refused or failed answer keeps them owed, and the next count takes them over;
 *   4. an answered session holds neither its products, nor the off switch, nor the store; and it can no longer be
 *      compensated once a later count covers the product;
 *   5. (RTV-40) stock that already differed when sale effects were switched on: shown as different by the real stock
 *      reconciliation, and settled by one count that ERPNext answered, without losing or doubling a sale.
 *
 * Docker policy: hard failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import {
  compareAnchorsToBin,
  hasHeldErpStock,
  latestAnchorActivatedAt,
  openDivergenceReadAt,
  readPendingAwarePositions,
  readSwitchDifferences,
  runWithTenantContext,
  unansweredCountWorkItems,
  wasCutBeforeAnchor,
} from '@data-pulse-2/db';
import { Pool, type PoolClient } from 'pg';

import type { MembershipRepository } from '../../../src/context/membership.repository';
import { ErpnextPostingService } from '../../../src/erp-sync/erpnext-posting/erpnext-posting.service';
import { ErpnextReconciliationService } from '../../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service';
import { countOpenCountSessionsOfStore, listOpenCountSessionsOfStore } from '../../../src/inventory';
import { CountSessionsSettingService } from '../../../src/inventory/count-sessions/count-sessions-setting.service';
import { CountSessionsService, type CountCaller } from '../../../src/inventory/count-sessions/count-sessions.service';
import { CountLateCompensationService } from '../../../src/inventory/count-sessions/late-compensation.service';
import { InventoryService } from '../../../src/inventory/inventory.service';
import { WriteOffRequestsService } from '../../../src/inventory/write-off-approvals/write-off-requests.service';
import { writeOffErpAdapter } from '../../../src/erp-sync/write-off/write-off-erp.adapter';
import { WriteOffPostingActivationService } from '../../../src/erp-sync/write-off/write-off-posting-activation.service';
import { inventoryCountSales } from '../../../src/sales/count-sales';
import { inventoryOpenQuarantine } from '../../../src/sales/quarantine/open-quarantine-devices';
import { liveAndNamedStores, lockStoreZone, stockHoldingStoreIds, stockHoldingStoreProfiles } from '../../../src/stores';
import {
  ACTOR_A,
  PRODUCT_A_ACTIVE,
  PRODUCT_A_RETIRED,
  STORE_A_X,
  STORE_A_Y,
  TENANT_A,
  TENANT_B,
  seedCatalogIsolationFixture,
} from '../../catalog/__support__/isolation-harness';
import { ReconciliationRunProcessor } from '../../../../worker/src/erp-sync/erpnext-reconciliation/reconciliation-run.processor';
import { ReportBackedBinView } from '../../../../worker/src/erp-sync/erpnext-reconciliation/report-backed-bin-view';
import { inventoryStoreDirectory, reportSiteZone } from './__support__/seed-site-zone';
import { startPgEnvOrSkip } from '../../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../../_helpers/postgres-container';
import { deleteWriteOffEvidence, switchWriteOffCheckOff } from '../__support__/write-off-limit';

const COUNTER = ACTOR_A;
const APPROVER = '0a000000-0000-7000-8000-00000000c0a1';
const P = PRODUCT_A_ACTIVE;
const OTHER = PRODUCT_A_RETIRED;
const DOC = { doctype: 'Stock Reconciliation', name: 'MAT-RECO-2026-00032' };
const HOUR_AGO = (): Date => new Date(Date.now() - 3_600_000);

let env: PgTestEnv | null = null;
let admin: Pool;
let counts: CountSessionsService;
let setting: CountSessionsSettingService;
let compensation: CountLateCompensationService;
let posting: ErpnextPostingService;
let inventory: InventoryService;
let memberships: MembershipRepository;
let primary = '';
let uid = 0;

const as = (userId: string): CountCaller => ({ tenantId: TENANT_A, userId });
const skipped = (): boolean => env === null;
const nextId = (): string => `0a000000-0000-7000-8000-${(0x320000000 + ++uid).toString(16).padStart(12, '0')}`;
const inTenant = <T>(fn: (c: PoolClient) => Promise<T>): Promise<T> =>
  runWithTenantContext(env!.app as unknown as Pool, { tenantId: TENANT_A, isPlatformAdmin: false }, fn);

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const r = (e as { getResponse?: () => unknown }).getResponse?.();
    return (r as { code?: string } | undefined)?.code ?? (e as Error).constructor.name;
  }
  return 'ok';
}

interface Movement {
  readonly quantity: string;
  readonly eventType: string | null;
  readonly state: string | null;
  readonly product?: string;
  readonly store?: string;
  readonly at?: Date;
  readonly receivedAt?: Date;
  readonly transferGroup?: string;
  readonly intent?: string;
  readonly confirmedAt?: Date;
}

/** A stock movement as its own writer leaves it, with its integration row. */
async function movement(m: Movement): Promise<string> {
  const id = nextId();
  const erp = m.eventType?.startsWith('erp_') ?? false;
  const store = m.store ?? STORE_A_X;
  const transferType = Number(m.quantity) < 0 ? 'transfer_out' : 'transfer_in';
  await admin.query(
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at, received_at, created_by,
        origin, event_type, event_ref_id, transfer_group_id, stock_location_id, inventory_status, reason)
     VALUES ($1, $2, $3, $4, $5::numeric(19,4), 'each', $6, $7, $8, $9, $10, $11, $12, $13,
             (SELECT id FROM stock_locations WHERE store_id = $3 AND kind = 'primary'), 'sellable', 'test')`,
    [
      id, TENANT_A, store, m.eventType === 'transfer' ? transferType : Number(m.quantity) < 0 ? 'outbound' : 'inbound', m.quantity,
      m.product ?? P, m.at ?? HOUR_AGO(), m.receivedAt ?? m.at ?? HOUR_AGO(), COUNTER, erp ? 'erp_external' : 'retail', m.eventType,
      m.eventType === null ? null : id, m.transferGroup ?? null,
    ],
  );
  if (m.state !== null) {
    const confirmed = m.state === 'confirmed' ? (m.confirmedAt ?? HOUR_AGO()) : m.state === 'external' ? (m.at ?? HOUR_AGO()) : null;
    await admin.query(
      `INSERT INTO inventory_effect_integration (effect_id, tenant_id, state, posting_status_id, erp_document_ref, erp_confirmed_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, TENANT_A, m.state, m.intent ?? null, m.state === 'confirmed' ? '{"doctype":"Sales Invoice","name":"SINV-1"}' : null, confirmed],
    );
  }
  return id;
}

/** ERPNext and Retail Tower both hold `quantity`. */
const bothHold = (quantity: string, product = P): Promise<string> =>
  movement({ quantity, eventType: 'erp_procurement_receipt', state: 'external', product, at: new Date('2020-01-01T00:00:00Z') });

/** A person corrects stock through the real route's service. */
async function byHand(quantity: string): Promise<string> {
  const r = await inventory.createStockMovement({
    tenantId: TENANT_A, storeId: STORE_A_X, movementType: quantity.startsWith('-') ? 'outbound' : 'inbound', quantity,
    stockingUnit: 'each', tenantProductRef: P, reason: 'damaged', userId: COUNTER,
  });
  return r.id;
}

/** A work item of a movement that has its own ERPNext posting. */
async function workItem(status: string): Promise<string> {
  const saleId = nextId();
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, 'EGP', 0, now(), current_date, 'pos', $4, repeat('0', 64), $5)`,
    [saleId, TENANT_A, STORE_A_X, saleId, COUNTER],
  );
  const r = await admin.query(
    `INSERT INTO erpnext_posting_status (tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status, document_ref, posted_at, rejection_category)
     VALUES ($1, $2, $3, 'sale_post', $3, 'pos', $4, repeat('0', 64), $5, $6, $7, $8) RETURNING id`,
    [TENANT_A, STORE_A_X, saleId, saleId, status, status === 'posted' ? '{"doctype":"Sales Invoice","name":"SINV-1"}' : null,
      status === 'posted' ? new Date() : null, status === 'permanently_rejected' ? 'other' : null],
  );
  return r.rows[0].id as string;
}

/** open -> cut -> count -> submit; one line per product. */
async function submitted(quantities: Record<string, string>): Promise<string> {
  const products = Object.keys(quantities);
  const id = (await counts.createSession(as(COUNTER), STORE_A_X, products, null)).id;
  await counts.takeCut(as(COUNTER), STORE_A_X, id);
  await counts.recordObservations(as(COUNTER), STORE_A_X, id, products.map((productId) => ({
    productId, locationId: primary, inventoryStatus: 'sellable', countedQuantity: quantities[productId]!, stockingUnit: 'each',
  })));
  await counts.submit(as(COUNTER), STORE_A_X, id);
  return id;
}

const linesOf = async (id: string) => (await counts.listVarianceLines(as(COUNTER), STORE_A_X, id, null, null, 50)).items;

async function approve(id: string): Promise<string> {
  const acks = (await linesOf(id)).filter((l) => l.acknowledgementRequired).map((l) => ({ productId: l.productId, lineVersion: l.lineVersion, note: null }));
  await counts.approve(as(APPROVER), STORE_A_X, id, acks);
  return id;
}

const counted = async (quantity: string, product = P): Promise<string> => approve(await submitted({ [product]: quantity }));

const sent = async (id: string): Promise<number[]> =>
  (
    await admin.query(
      `SELECT l.counted_quantity AS q FROM count_posting_lines l JOIN erpnext_posting_status p ON p.id = l.intent_id
        WHERE p.count_session_id = $1 ORDER BY l.line_seq`,
      [id],
    )
  ).rows.map((r) => Number(r.q));

const chunkOf = async (id: string): Promise<string> =>
  (await admin.query(`SELECT id FROM erpnext_posting_status WHERE count_session_id = $1`, [id])).rows[0].id as string;

const stateOf = async (effectId: string) =>
  (await admin.query(`SELECT state, posting_status_id AS intent, erp_document_ref AS doc, state_reason AS reason FROM inventory_effect_integration WHERE effect_id = $1`, [effectId])).rows[0];

const correctionsOf = async (id: string): Promise<string[]> =>
  (await admin.query(`SELECT unnest(correction_effect_ids) AS e FROM count_session_lines WHERE session_id = $1`, [id])).rows.map((r) => r.e as string);

type Result = 'adjusted' | 'verified_noop' | 'rejected';
const lineResult = (lineSeq: number, result: Result) => ({
  lineSeq, result, verifiedQtyAfter: result === 'rejected' ? null : '8.0000', refusal: result === 'rejected' ? { code: 'uom_mismatch', message: 'unit' } : null,
});

const ack = async (sessionId: string, body: Record<string, unknown>) =>
  posting.ackOutcome({ tenantId: TENANT_A, workItemRef: await chunkOf(sessionId), ...body } as never);

const answer = (sessionId: string, ...results: Result[]) =>
  results.every((r) => r === 'verified_noop')
    ? ack(sessionId, { outcome: 'verified_noop', lines: results.map((r, i) => lineResult(i + 1, r)) })
    : ack(sessionId, { outcome: 'posted', documentRef: DOC, lines: results.map((r, i) => lineResult(i + 1, r)) });

const deadLetter = (sessionId: string, extra: Record<string, unknown> = {}) =>
  ack(sessionId, { outcome: 'permanently_rejected', reason: { category: 'closed_period', message: 'Stock frozen' }, ...extra });

/** Sale effects on, and an Inventory Anchor that copied ERPNext's `quantity` at `at`. */
async function anchor(quantity: number, at: Date | string = '2025-01-01T00:00:00Z', store = STORE_A_X): Promise<void> {
  const run = await reconciled({ readAt: new Date('2025-01-01T00:00:00Z') });
  const a = await admin.query(
    `INSERT INTO inventory_anchors
       (id, tenant_id, store_id, stock_location_id, inventory_status, generation, source_run_id, snapshot_read_at, snapshot_recorded_at,
        erpnext_warehouse_ref, activated_at, coverage, created_by)
     VALUES (gen_random_uuid(), $1, $2, (SELECT id FROM stock_locations WHERE store_id = $2 AND kind = 'primary'), 'sellable', 1, $3,
             '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z', 'Stores - CR', $5, '{}'::jsonb, $4) RETURNING id`,
    [TENANT_A, store, run, COUNTER, at],
  );
  await admin.query(
    `INSERT INTO inventory_anchor_lines (id, anchor_id, tenant_id, tenant_product_ref, quantity, erp_stock_uom, erpnext_item_ref)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 'each', $5)`,
    [a.rows[0].id, TENANT_A, P, quantity, `ITEM-${P}`],
  );
  await admin.query(
    `UPDATE tenant_inventory_settings SET sale_effects_activated_at = '2025-01-01T00:00:00Z', sale_effects_activated_by = $2 WHERE tenant_id = $1`,
    [TENANT_A, COUNTER],
  );
}

/** A completed stock reconciliation, with an open result for the product when `mismatch` is given. */
async function reconciled(o: { readAt: Date; mismatch?: string; balance?: string }): Promise<string> {
  const at = o.readAt.toISOString();
  const entries = o.balance ? [{ erpnextItemRef: { name: `ITEM-${P}` }, quantity: o.balance, stockUom: 'each' }] : [];
  const r = await admin.query(
    `INSERT INTO erpnext_reconciliation_run (id, tenant_id, store_id, kind, trigger, status, finished_at, summary)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'on_demand', 'completed', clock_timestamp(), $3::jsonb) RETURNING id`,
    [TENANT_A, STORE_A_X, JSON.stringify({ bin_view_report: { erpnextWarehouseRef: 'Stores - CR', readAt: at, recordedAt: at, complete: true, entries } })],
  );
  const run = r.rows[0].id as string;
  if (o.mismatch) {
    await admin.query(
      `INSERT INTO erpnext_reconciliation_result (id, run_id, tenant_id, mismatch_class, source_ref_id, result_state)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'open')`,
      [run, TENANT_A, o.mismatch, P],
    );
  }
  return run;
}

const book = async () => {
  const p = (await inTenant((c) => readPendingAwarePositions(c, STORE_A_X))).find((x) => x.tenantProductRef === P)!;
  return { retail: Number(p.operationalPosition), erpExpected: Number(p.expectedErpBook), pendingErp: Number(p.pendingErp), pendingRetail: Number(p.pendingRetail) };
};

beforeAll(async () => {
  env = await startPgEnvOrSkip('RTV-32 count repair');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await reportSiteZone(env.admin, TENANT_A, ACTOR_A, 'UTC');
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'cr-counter@fixture.invalid', NULL), ($2, 'cr-approver@fixture.invalid', NULL) ON CONFLICT DO NOTHING`,
    [COUNTER, APPROVER],
  );
  primary = (await admin.query(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X])).rows[0].id;
  for (const p of [P, OTHER]) {
    await admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, $4, 'confirmed', 'manual', $3, now()) ON CONFLICT DO NOTHING`,
      [TENANT_A, p, COUNTER, `ITEM-${p}`],
    );
  }
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref) VALUES (gen_random_uuid(), $1, $2, 'stock', 'Stores - CR') ON CONFLICT DO NOTHING`,
    [TENANT_A, STORE_A_X],
  );
  await admin.query(
    `INSERT INTO erp_stock_import_runs (id, tenant_id, store_id, warehouse_map_id, erpnext_warehouse_ref, status, settle_seconds, overlap_seconds, started_at, ended_at)
     SELECT gen_random_uuid(), tenant_id, store_id, id, erpnext_warehouse_ref, 'completed', 0, 0, now() + interval '1 hour', now() + interval '1 hour'
       FROM erpnext_warehouse_map WHERE store_id = $1 AND purpose = 'stock' AND retired_at IS NULL`,
    [STORE_A_X],
  );
  memberships = { findRoleCodeForUserInTenant: async () => 'owner' } as unknown as MembershipRepository;
  const app = env.app as unknown as Pool;
  counts = new CountSessionsService(app, memberships, inventoryOpenQuarantine, inventoryCountSales, inventoryStoreDirectory);
  setting = new CountSessionsSettingService(app, memberships, { liveAndNamedStores, lockStoreZone, stockHoldingStoreIds, stockHoldingStoreProfiles });
  compensation = new CountLateCompensationService(app, memberships);
  posting = new ErpnextPostingService(app);
  inventory = new InventoryService(app);
}, 240_000);

afterAll(async () => {
  if (admin) await admin.end().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (skipped()) return;
  await admin.query(`DELETE FROM count_posting_lines`);
  await admin.query(`DELETE FROM write_off_postings`);
  await admin.query(`DELETE FROM tenant_write_off_posting_settings`);
  await admin.query(`DELETE FROM books_start_dates WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`DELETE FROM inventory_effect_integration WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`DELETE FROM erpnext_posting_status WHERE store_id = $1`, [STORE_A_X]);
  for (const t of ['count_late_compensations', 'count_late_event_findings', 'count_observations', 'count_session_expected', 'count_session_lines', 'count_sessions']) await admin.query(`DELETE FROM ${t}`);
  for (const t of ['inventory_anchor_lines', 'inventory_anchors']) await admin.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`DELETE FROM erpnext_reconciliation_result WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`DELETE FROM erpnext_reconciliation_run WHERE tenant_id = $1`, [TENANT_A]);
  await deleteWriteOffEvidence(admin);
  await admin.query(`DELETE FROM stock_movements WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`DELETE FROM shipment_transfers WHERE tenant_id = $1`, [TENANT_A]);
  await admin.query(`DELETE FROM sales WHERE store_id = $1`, [STORE_A_X]);
  await admin.query(
    `INSERT INTO tenant_inventory_settings (tenant_id, count_sessions_enabled, updated_by) VALUES ($1, true, $2)
     ON CONFLICT (tenant_id) DO UPDATE SET count_sessions_enabled = true, sale_effects_activated_at = NULL, sale_effects_activated_by = NULL`,
    [TENANT_A, COUNTER],
  );
  await switchWriteOffCheckOff(admin, TENANT_A);
});

describe('which lines are sent', () => {
  it('row 1 of the issue: 2 of 10 removed by hand, 8 counted: the 8 is sent, because ERPNext holds 10', async () => {
    if (skipped()) return;
    await bothHold('10');
    const writeOff = await byHand('-2');
    expect(await stateOf(writeOff)).toMatchObject({ state: 'not_posted', intent: null });
    const id = await submitted({ [P]: '8' });
    expect((await linesOf(id))[0]).toMatchObject({ varianceQuantity: '0.0000', flags: ['pending'], acknowledgementRequired: true, refusal: null });
    await approve(id);
    expect(await sent(id)).toEqual([8]);
    expect(await correctionsOf(id)).toEqual([]);
    // Linked, never confirmed, at approval.
    expect(await stateOf(writeOff)).toMatchObject({ state: 'pending', intent: await chunkOf(id) });
  });

  it('row 2 of the issue: 7 counted: both systems end at 7 and nothing stays pending', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await byHand('-2');
    const id = await counted('7');
    expect(await sent(id)).toEqual([7]);
    expect(await book()).toEqual({ retail: 7, erpExpected: 10, pendingErp: -3, pendingRetail: 0 });
    await answer(id, 'adjusted');
    expect(await book()).toEqual({ retail: 7, erpExpected: 7, pendingErp: 0, pendingRetail: 0 });
  });

  it('nothing owed: a count that agrees is not sent, and a second one after a repair neither', async () => {
    if (skipped()) return;
    await bothHold('10');
    expect(await sent(await counted('10'))).toEqual([]);
    await byHand('-2');
    await answer(await counted('8'), 'adjusted');
    expect(await sent(await counted('8'))).toEqual([]);
  });

  it('sends when hand movements cancel out, because one of them may already be in ERPNext', async () => {
    if (skipped()) return;
    await bothHold('10');
    await byHand('-2');
    await byHand('2');
    expect(await sent(await counted('10'))).toEqual([10]);
  });

  it.each([
    ['a manual increase', { quantity: '3', eventType: 'adjustment', state: 'not_posted' }],
    ['an older count correction', { quantity: '-3', eventType: 'count', state: 'not_posted' }],
    ['an old restock row without an event', { quantity: '3', eventType: null, state: 'not_posted' }],
    ['an old instant-transfer leg', { quantity: '-3', eventType: 'transfer', state: 'not_posted', transferGroup: nextId() }],
  ] as Array<[string, Movement]>)('settles %s', async (_name, m) => {
    if (skipped()) return;
    await bothHold('10');
    const effect = await movement(m);
    const id = await counted(String(10 + Number(m.quantity)));
    expect(await sent(id)).toEqual([10 + Number(m.quantity)]);
    await answer(id, 'adjusted');
    expect(await stateOf(effect)).toMatchObject({ state: 'confirmed', doc: JSON.stringify(DOC) });
  });

  it.each([
    ['a sale without a work item', 'sale', 'not_posted', null],
    ['a rejected sale', 'sale', 'rejected', 'permanently_rejected'],
    ['a receipt recorded while purchase posting is off (RTV-31 slice 2a)', 'purchase_receipt', 'not_posted', null],
  ])('leaves %s alone: it is not sent for it and does not touch it', async (_name, eventType, state, item) => {
    if (skipped()) return;
    await bothHold('10');
    const effect = await movement({ quantity: '-2', eventType, state, ...(item ? { intent: await workItem(item) } : {}) });
    const before = await stateOf(effect);
    expect(await sent(await counted('8'))).toEqual([]);
    expect(await stateOf(effect)).toEqual(before);
  });

  it('leaves the leg of a shipment transfer alone', async () => {
    if (skipped()) return;
    await bothHold('10');
    const transfer = nextId();
    await admin.query(`INSERT INTO shipment_transfers (id, tenant_id, source_store_id, destination_store_id, created_by) VALUES ($1, $2, $3, $4, $5)`, [transfer, TENANT_A, STORE_A_Y, STORE_A_X, COUNTER]);
    await movement({ quantity: '2', eventType: 'transfer', state: 'not_posted', transferGroup: transfer });
    expect(await sent(await counted('12'))).toEqual([]);
  });

  it('leaves a write-off of another store and of another product alone', async () => {
    if (skipped()) return;
    await bothHold('10');
    await movement({ quantity: '5', eventType: 'adjustment', state: 'not_posted', store: STORE_A_Y });
    await movement({ quantity: '5', eventType: 'adjustment', state: 'not_posted', product: OTHER });
    expect(await sent(await counted('10'))).toEqual([]);
  });

  it('leaves alone what the Inventory Anchor already covers', async () => {
    if (skipped()) return;
    await bothHold('10');
    await movement({ quantity: '-2', eventType: 'adjustment', state: 'not_posted', at: new Date('2024-06-01T00:00:00Z') });
    await anchor(8);
    expect(await sent(await counted('8'))).toEqual([]);
  });

  it('leaves alone a write-off made after the count', async () => {
    if (skipped()) return;
    await bothHold('10');
    const id = await submitted({ [P]: '10' });
    // Dated after the count: the product is not unclear, and the count did not include it.
    const later = await byHand('-2');
    await approve(id);
    expect(await sent(id)).toEqual([]);
    expect(await stateOf(later)).toMatchObject({ state: 'not_posted', intent: null });
  });

  it('a skipped product is not sent and nothing of it is settled', async () => {
    if (skipped()) return;
    await bothHold('10');
    const effect = await byHand('-2');
    const id = await submitted({ [P]: '8' });
    await movement({ quantity: '-1', eventType: 'adjustment', state: 'not_posted', receivedAt: new Date() });
    await approve(id);
    expect((await linesOf(id))[0]!.refusal?.code).toBe('count_line_movement_unclear');
    expect(await sent(id)).toEqual([]);
    expect(await stateOf(effect)).toMatchObject({ state: 'not_posted' });
  });
});

describe('an open divergence', () => {
  it('sends a count that agrees, once: not again on the finding that count settled', async () => {
    if (skipped()) return;
    await bothHold('10');
    await reconciled({ readAt: new Date(), mismatch: 'quantity_divergence' });
    const id = await counted('10');
    expect(await sent(id)).toEqual([10]);
    await answer(id, 'adjusted');
    expect(await sent(await counted('10'))).toEqual([]);
    await reconciled({ readAt: new Date(Date.now() + 1000), mismatch: 'quantity_divergence' });
    expect(await sent(await counted('10'))).toEqual([10]);
  });

  it('a refused line settled nothing, so the finding still counts', async () => {
    if (skipped()) return;
    await bothHold('10');
    await reconciled({ readAt: new Date(), mismatch: 'quantity_divergence' });
    await answer(await counted('10'), 'rejected');
    expect(await sent(await counted('10'))).toEqual([10]);
  });

  it('a "no change" answer while an earlier sale is on its way settled nothing, so the finding still counts', async () => {
    if (skipped()) return;
    await bothHold('10');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted' });
    await reconciled({ readAt: new Date(), mismatch: 'quantity_divergence' });
    await answer(await counted('9'), 'verified_noop');
    expect(await sent(await counted('9'))).toEqual([9]);
  });

  it.each(['expected_pending_erp', 'erp_snapshot_stale'])('%s does not send', async (mismatch) => {
    if (skipped()) return;
    await bothHold('10');
    await reconciled({ readAt: new Date(), mismatch });
    expect(await sent(await counted('10'))).toEqual([]);
  });
});

describe('a rise of an item ERPNext never stocked', () => {
  const refusal = async (id: string) => (await linesOf(id))[0]!.refusal?.code ?? null;

  it('is refused before approval, also when the rise is only the hand increase, and stays refused on later reads', async () => {
    if (skipped()) return;
    const effect = await byHand('5');
    const id = await submitted({ [P]: '5' });
    expect(await refusal(id)).toBe('count_up_without_valuation_history');
    await approve(id);
    expect(await refusal(id)).toBe('count_up_without_valuation_history');
    expect(await sent(id)).toEqual([]);
    expect(await stateOf(effect)).toMatchObject({ state: 'not_posted' });
  });

  it('is not refused when the count is lower than Retail Tower: Retail Tower is corrected, and ERPNext refuses its side', async () => {
    if (skipped()) return;
    const effect = await byHand('5');
    const id = await submitted({ [P]: '4' });
    expect(await refusal(id)).toBeNull();
    await approve(id);
    expect(await sent(id)).toEqual([4]);
    expect(await correctionsOf(id)).toHaveLength(1);
    await answer(id, 'rejected');
    expect(await stateOf(effect)).toMatchObject({ state: 'rejected' });
  });

  it('is not refused when the hand decrease is larger than the rise', async () => {
    if (skipped()) return;
    await byHand('5');
    await admin.query(`UPDATE inventory_effect_integration SET state = 'erp_neutral'`);
    await byHand('-3');
    expect(await refusal(await submitted({ [P]: '3' }))).toBeNull();
  });

  it.each([
    ['the anchor', () => anchor(4)],
    ['the latest balance report', () => reconciled({ readAt: new Date(), balance: '4' })],
  ])('is not refused when %s shows that ERPNext held it', async (_name, seed) => {
    if (skipped()) return;
    await byHand('5');
    await seed();
    expect(await refusal(await submitted({ [P]: '5' }))).toBeNull();
  });
});

describe('the answer "no change" while an earlier movement is still on its way', () => {
  /** 10 in both, 2 removed by hand, and an earlier movement of -1; 6 counted, so the count has its own correction too. */
  async function answeredNoChange(early: Partial<Movement> & { eventType: string; state: string | null }) {
    await bothHold('10');
    const hand = await byHand('-2');
    await movement({ quantity: '-1', ...early });
    const id = await counted('6');
    await answer(id, 'verified_noop');
    return { hand: await stateOf(hand), own: await stateOf((await correctionsOf(id))[0]!), session: id };
  }
  const open = { state: 'not_posted', intent: null, doc: null };
  const settled = { state: 'confirmed', doc: null, reason: 'count_verified_noop' };

  it.each([
    ['a sale without a work item yet', async () => ({ eventType: 'sale', state: 'not_posted' })],
    ['a sale without an integration row', async () => ({ eventType: 'sale', state: null })],
    ['a waiting sale', async () => ({ eventType: 'sale', state: 'pending', intent: await workItem('pending') })],
    ['a rejected sale, which can still be repaired', async () => ({ eventType: 'sale', state: 'rejected', intent: await workItem('permanently_rejected') })],
    ['a sale ERPNext booked only after the approval', async () => ({ eventType: 'sale', state: 'confirmed', intent: await workItem('posted'), confirmedAt: new Date(Date.now() + 60_000) })],
    ['a waiting void', async () => ({ eventType: 'sale_void', state: 'pending', intent: await workItem('pending') })],
    ['a waiting return', async () => ({ eventType: 'sale_return', state: 'pending', intent: await workItem('pending') })],
    ['a waiting purchase return', async () => ({ eventType: 'purchase_return', state: 'pending', intent: await workItem('pending') })],
  ])('%s: what the count found stays owed, and the next count repairs it', async (_name, early) => {
    if (skipped()) return;
    const r = await answeredNoChange((await early()) as never);
    expect(r.hand).toMatchObject(open);
    expect(r.own).toMatchObject(open);
    // ERPNext books the movement later and drops below the count; the next count, equal in Retail Tower, sends 6 again.
    const next = await counted('6');
    expect(await sent(next)).toEqual([6]);
    await answer(next, 'adjusted');
    expect((await stateOf((await correctionsOf(r.session))[0]!)).state).toBe('confirmed');
  });

  it('a shipment receipt that waits for its dispatch counts as on its way', async () => {
    if (skipped()) return;
    const transfer = nextId();
    await admin.query(`INSERT INTO shipment_transfers (id, tenant_id, source_store_id, destination_store_id, created_by) VALUES ($1, $2, $3, $4, $5)`, [transfer, TENANT_A, STORE_A_Y, STORE_A_X, COUNTER]);
    const r = await answeredNoChange({ eventType: 'transfer', state: 'not_posted', transferGroup: transfer });
    expect(r.hand).toMatchObject(open);
  });

  it.each([
    ['a sale ERPNext had booked before the approval', async () => ({ eventType: 'sale', state: 'confirmed', intent: await workItem('posted') })],
    ['a purchase recorded while posting is off', async () => ({ eventType: 'purchase_return', state: 'not_posted' })],
  ])('%s does not matter: the count is settled', async (_name, early) => {
    if (skipped()) return;
    const r = await answeredNoChange((await early()) as never);
    expect(r.hand).toMatchObject(settled);
    expect(r.own).toMatchObject(settled);
  });

  it('a sale that reaches Retail Tower after the submit is not in the count: the count is settled', async () => {
    if (skipped()) return;
    await bothHold('10');
    const hand = await byHand('-2');
    const id = await counted('8');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted', receivedAt: new Date() });
    await answer(id, 'verified_noop');
    expect(await stateOf(hand)).toMatchObject(settled);
  });

  it('when ERPNext changed instead, its document holds the movement: the count is settled', async () => {
    if (skipped()) return;
    await bothHold('10');
    const hand = await byHand('-2');
    await movement({ quantity: '-1', eventType: 'sale', state: 'pending', intent: await workItem('pending') });
    await answer(await counted('7'), 'adjusted');
    expect(await stateOf(hand)).toMatchObject({ state: 'confirmed', doc: JSON.stringify(DOC) });
  });

  it('a session from before 0164 (no submit snapshot) is judged by its cut', async () => {
    if (skipped()) return;
    await bothHold('10');
    const hand = await byHand('-2');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted' });
    const id = await counted('7');
    await admin.query(`UPDATE count_sessions SET submit_snapshot = NULL, cut_snapshot = NULL WHERE id = $1`, [id]);
    await answer(id, 'verified_noop');
    expect(await stateOf(hand)).toMatchObject(open);
  });

  it('a session with a cut snapshot only: a sale that arrived after the cut does not matter', async () => {
    if (skipped()) return;
    await bothHold('10');
    const hand = await byHand('-2');
    const id = await counted('8');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted' });
    await admin.query(`UPDATE count_sessions SET submit_snapshot = NULL WHERE id = $1`, [id]);
    await answer(id, 'verified_noop');
    expect((await stateOf(hand)).state).toBe('confirmed');
  });
});

describe('a refused or failed answer: still owed, and the next count takes it over', () => {
  const failures: Array<[string, string, (id: string) => Promise<unknown>]> = [
    ['a refused line', 'rejected', (id) => answer(id, 'rejected')],
    ['a dead-lettered work item with its lines', 'rejected', (id) => deadLetter(id, { lines: [lineResult(1, 'rejected')] })],
    ['a dead-lettered work item without lines', 'rejected', (id) => deadLetter(id)],
    ['a work item that needs reconciliation', 'reconciliation_required', (id) => ack(id, { outcome: 'reconciliation_required', documentRef: DOC, reason: { category: 'other', message: 'x' } })],
  ];

  it.each(failures)('%s', async (_name, state, fail) => {
    if (skipped()) return;
    await bothHold('10');
    const hand = await byHand('-2');
    const first = await counted('7');
    const own = (await correctionsOf(first))[0]!;
    await fail(first);
    expect((await stateOf(hand)).state).toBe(state);
    expect((await stateOf(own)).state).toBe(state);
    const next = await counted('7');
    expect(await sent(next)).toEqual([7]);
    for (const e of [hand, own]) expect(await stateOf(e)).toEqual({ state: 'pending', intent: await chunkOf(next), doc: null, reason: null });
    await answer(next, 'adjusted');
    for (const e of [hand, own]) expect((await stateOf(e)).state).toBe('confirmed');
  });

  it('what may already be in ERPNext is sent again after "no change" sent it back, even if a new movement cancels it', async () => {
    if (skipped()) return;
    await bothHold('10');
    await byHand('-2');
    await movement({ quantity: '-1', eventType: 'sale', state: 'pending', intent: await workItem('pending') });
    await failures[3]![2](await counted('7'));
    await answer(await counted('7'), 'verified_noop');
    await byHand('2');
    expect(await sent(await counted('9'))).toEqual([9]);
  });

  it('a late reconciliation report on the old work item does not touch what the next count took over', async () => {
    if (skipped()) return;
    await bothHold('10');
    const hand = await byHand('-2');
    const first = await counted('8');
    await deadLetter(first);
    const next = await counted('8');
    await ack(first, { outcome: 'reconciliation_required', documentRef: DOC, reason: { category: 'other', message: 'x' } });
    expect(await stateOf(hand)).toMatchObject({ state: 'pending', intent: await chunkOf(next) });
  });

  it('an operator cannot send a dead-lettered count again (its target is old by then)', async () => {
    if (skipped()) return;
    await bothHold('10');
    await byHand('-2');
    const first = await counted('8');
    await deadLetter(first);
    const repair = new ErpnextReconciliationService(env!.app as unknown as Pool, memberships);
    const r = await repair.repairPosting({ tenantId: TENANT_A, actorUserId: COUNTER, workItemRef: await chunkOf(first), context: { userId: COUNTER, tenantId: TENANT_A, storeId: null, storeAccess: { kind: 'all' }, isPlatformAdmin: true, source: 'session' } } as never);
    expect(r).toMatchObject({ repair: { outcome: 'still_failing' } });
    expect((await admin.query(`SELECT status FROM erpnext_posting_status WHERE id = $1`, [await chunkOf(first)])).rows[0].status).toBe('permanently_rejected');
  });

  it('one work item: each line settles only its own product', async () => {
    if (skipped()) return;
    await bothHold('10');
    await bothHold('10', OTHER);
    const mine = await byHand('-2');
    const other = await movement({ quantity: '-2', eventType: 'adjustment', state: 'not_posted', product: OTHER });
    const id = await approve(await submitted({ [P]: '8', [OTHER]: '8' }));
    const order = (await admin.query(`SELECT tenant_product_ref AS p FROM count_posting_lines ORDER BY line_seq`)).rows.map((r) => r.p as string);
    await answer(id, ...order.map((p): Result => (p === P ? 'adjusted' : 'rejected')));
    expect((await stateOf(mine)).state).toBe('confirmed');
    expect((await stateOf(other)).state).toBe('rejected');
    expect((await counts.getSession(as(COUNTER), STORE_A_X, id)).state).toBe('needs_attention');
  });

  it('a replayed answer changes nothing', async () => {
    if (skipped()) return;
    await bothHold('10');
    const hand = await byHand('-2');
    const id = await counted('8');
    await answer(id, 'adjusted');
    const before = await stateOf(hand);
    expect(await answer(id, 'adjusted')).toMatchObject({ replayed: true });
    expect(await stateOf(hand)).toEqual(before);
  });
});

describe('when a session stops holding things', () => {
  const caller = { tenantId: TENANT_A, userId: COUNTER, isPlatformAdmin: false, allStores: true };
  const off = () => code(setting.setSetting(caller, false));
  const again = () => code(counts.createSession(as(COUNTER), STORE_A_X, [P], null));
  const heldInStore = () => inTenant(async (c) => [await countOpenCountSessionsOfStore(c, STORE_A_X), (await listOpenCountSessionsOfStore(c, STORE_A_X, 10)).length]);

  it('holds its product, the off switch and the store until ERPNext answers, whatever the answer', async () => {
    if (skipped()) return;
    await bothHold('10');
    await byHand('-2');
    const id = await counted('8');
    expect([await again(), await off(), await heldInStore()]).toEqual(['count_scope_in_use', 'count_sessions_open', [1, 1]]);
    await answer(id, 'rejected');
    expect((await counts.getSession(as(COUNTER), STORE_A_X, id)).state).toBe('needs_attention');
    expect([await heldInStore(), await off()]).toEqual([[0, 0], 'ok']);
    await admin.query(`UPDATE tenant_inventory_settings SET count_sessions_enabled = true WHERE tenant_id = $1`, [TENANT_A]);
    expect(await again()).toBe('ok');
  });

  it('a late sale that needs attention does not free a product whose work item is still waiting', async () => {
    if (skipped()) return;
    await bothHold('10');
    await byHand('-2');
    const id = await counted('8');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted', receivedAt: new Date() });
    expect((await counts.getSession(as(COUNTER), STORE_A_X, id)).state).toBe('needs_attention');
    expect([await again(), await off()]).toEqual(['count_scope_in_use', 'count_sessions_open']);
  });

  it('an open or submitted session holds them', async () => {
    if (skipped()) return;
    await bothHold('10');
    await submitted({ [P]: '10' });
    expect([await again(), await off(), await heldInStore()]).toEqual(['count_scope_in_use', 'count_sessions_open', [1, 1]]);
  });
});

describe('a late sale, and a later count of the product', () => {
  /** A count of 7 that ERPNext took, then a sale from before it arrives: Retail Tower is 1 too low. */
  async function lateSale() {
    await bothHold('10');
    const sessionId = await counted('7');
    await answer(sessionId, 'adjusted');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted', receivedAt: new Date() });
    const finding = (await counts.listLateEventFindings(as(COUNTER), STORE_A_X, sessionId, null, 50)).items[0]!;
    return { sessionId, resolve: () => compensation.resolve(as(APPROVER), STORE_A_X, sessionId, finding.id, 'reason') };
  }
  const refusalOf = (p: Promise<unknown>) => p.then(() => null, (e: { getResponse(): unknown }) => e.getResponse());
  /** What refuses it once no later count does: a till sale is never compensated (RTV-57). */
  const TILL_SALE = { code: 'compensation_link_invalid', message: expect.stringContaining('till') };
  const LATER = { code: 'compensation_link_invalid', message: expect.stringContaining('later count') };

  it('compensating the old session is refused while a later count covers the product, and judged as before once that is cancelled', async () => {
    if (skipped()) return;
    const s = await lateSale();
    const later = (await counts.createSession(as(COUNTER), STORE_A_X, [P], null)).id;
    expect(await refusalOf(s.resolve())).toMatchObject(LATER);
    await counts.cancel(as(COUNTER), STORE_A_X, later, 'mistake');
    expect(await refusalOf(s.resolve())).toMatchObject(TILL_SALE);
  });

  it('a later count that was approved without the product settles nothing, so it is not what refuses the old session', async () => {
    if (skipped()) return;
    const s = await lateSale();
    const later = await submitted({ [P]: '6' });
    expect(await refusalOf(s.resolve())).toMatchObject(LATER);
    await admin.query(`UPDATE count_sessions SET state = 'needs_attention', approved_at = now(), approved_by = $2, approval_policy = 'strict_separation', self_approved = false WHERE id = $1`, [later, APPROVER]);
    await admin.query(`UPDATE count_session_lines SET refusal_code = 'count_line_movement_unclear' WHERE session_id = $1`, [later]);
    expect(await refusalOf(s.resolve())).toMatchObject(TILL_SALE);
  });

  it('a session opened at the same moment is seen: the compensation waits for it', async () => {
    if (skipped()) return;
    const s = await lateSale();
    const opener = await admin.connect();
    try {
      await opener.query('BEGIN');
      await opener.query(`SELECT pg_advisory_xact_lock(hashtextextended('count_sessions:' || $1::text, 0))`, [STORE_A_X]);
      const id = nextId();
      await opener.query(`INSERT INTO count_sessions (id, tenant_id, store_id, state, scope_product_ids, opened_by, opened_at) VALUES ($1, $2, $3, 'open', $4::uuid[], $5, now())`, [id, TENANT_A, STORE_A_X, [P], COUNTER]);
      await opener.query(`INSERT INTO count_session_lines (session_id, tenant_id, store_id, tenant_product_ref) VALUES ($1, $2, $3, $4)`, [id, TENANT_A, STORE_A_X, P]);
      const running = refusalOf(s.resolve());
      const waiting = Symbol('waiting');
      expect(await Promise.race([running, new Promise((r) => setTimeout(() => r(waiting), 400))])).toBe(waiting);
      await opener.query('COMMIT');
      expect(await running).toMatchObject(LATER);
    } finally {
      await opener.query('ROLLBACK').catch(() => undefined);
      opener.release();
    }
  });

  it.each([false, true])('the new count puts Retail Tower right (the late sale booked in ERPNext first: %s)', async (booked) => {
    if (skipped()) return;
    await anchor(10);
    const first = await lateSale();
    if (booked) {
      const intent = await workItem('posted');
      await admin.query(
        `UPDATE inventory_effect_integration SET state = 'confirmed', posting_status_id = $1, erp_document_ref = '{"doctype":"Sales Invoice","name":"SINV-1"}', erp_confirmed_at = now()
          WHERE effect_id IN (SELECT id FROM stock_movements WHERE event_type = 'sale')`,
        [intent],
      );
    }
    expect((await book()).retail).toBe(6);
    const next = await counted('7');
    expect(await sent(next)).toEqual([7]);
    // ERPNext holds 7 in both cases: its first count document absorbs the earlier-dated sale.
    await answer(next, 'verified_noop');
    expect((await book()).retail).toBe(7);
    // "No change" settles nothing while the sale is still on its way to ERPNext.
    expect(await settledBy(first.sessionId)).toEqual([booked ? next : null]);
  });

  const settledBy = async (id: string) =>
    (await counts.listLateEventFindings(as(COUNTER), STORE_A_X, id, null, 50)).items.map((f) => f.settledBySessionId);

  it('RTV-43: both systems show the same wrong figure: a count that agrees is sent, and settles the finding once', async () => {
    if (skipped()) return;
    const { sessionId } = await lateSale();
    const next = await counted('6');
    expect(await sent(next)).toEqual([6]);
    expect(await settledBy(sessionId)).toEqual([null]);
    await answer(next, 'adjusted');
    expect(await settledBy(sessionId)).toEqual([next]);
    expect(await sent(await counted('6'))).toEqual([]);
  });

  it.each([['before', true], ['after', false]])('RTV-43: a later count with no snapshot at all knows a movement that arrived %s its cut: %s', async (_when, known) => {
    if (skipped()) return;
    const { sessionId } = await lateSale();
    const next = await counted('6');
    await answer(next, 'adjusted');
    await admin.query(`UPDATE count_sessions SET submit_snapshot = NULL, cut_snapshot = NULL WHERE id = $1`, [next]);
    if (!known) await admin.query(`UPDATE stock_movements SET received_at = now() + interval '1 minute' WHERE event_type = 'sale'`);
    expect(await settledBy(sessionId)).toEqual([known ? next : null]);
  });

  it('RTV-43: the approver sees the open late event as the reason, with no amount: ERPNext is not known to be right', async () => {
    if (skipped()) return;
    await anchor(10);
    await lateSale();
    const id = await submitted({ [P]: '6' });
    expect((await linesOf(id))[0]!.erpChange).toEqual({ quantity: null, reasons: ['late_event'] });
    await answer(await approve(id), 'adjusted');
    const next = await submitted({ [P]: '6' });
    expect((await linesOf(next))[0]!.erpChange).toBeNull();
  });

  it('RTV-43: also when nobody opened the old session after the sale arrived', async () => {
    if (skipped()) return;
    await bothHold('10');
    const old = await counted('7');
    await answer(old, 'adjusted');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted', receivedAt: new Date() });
    const next = await counted('6');
    expect(await sent(next)).toEqual([6]);
    expect((await admin.query(`SELECT session_id FROM count_late_event_findings`)).rows).toEqual([{ session_id: old }]);
  });

  it('RTV-43: a line ERPNext refused settles nothing, and the next count is sent again', async () => {
    if (skipped()) return;
    const { sessionId } = await lateSale();
    await answer(await counted('6'), 'rejected');
    expect(await settledBy(sessionId)).toEqual([null]);
    expect(await sent(await counted('6'))).toEqual([6]);
  });

  it.each(['the late sale itself', 'an older sale'])('RTV-43: "no change" settles the finding although ERPNext refused %s for good', async (which) => {
    if (skipped()) return;
    const refusedIntent = await workItem('permanently_rejected');
    if (which === 'an older sale') {
      await movement({ quantity: '-3', eventType: 'sale', state: 'rejected', intent: refusedIntent, at: new Date('2025-06-01T00:00:00Z') });
      await bothHold('3');
    }
    const { sessionId } = await lateSale();
    await admin.query(
      `UPDATE inventory_effect_integration SET state = $2, posting_status_id = $1, erp_confirmed_at = CASE WHEN $2 = 'confirmed' THEN now() END,
              erp_document_ref = CASE WHEN $2 = 'confirmed' THEN '{"doctype":"Sales Invoice","name":"SINV-1"}' END
        WHERE state = 'not_posted' AND effect_id IN (SELECT id FROM stock_movements WHERE event_type = 'sale')`,
      which === 'an older sale' ? [await workItem('posted'), 'confirmed'] : [refusedIntent, 'rejected'],
    );
    const next = await counted('6');
    expect(await sent(next)).toEqual([6]);
    await answer(next, 'verified_noop');
    expect(await settledBy(sessionId)).toEqual([next]);
    expect(await sent(await counted('6'))).toEqual([]);
    // Posted again after all: ERPNext will move once more.
    await admin.query(`UPDATE inventory_effect_integration SET state = 'pending' WHERE state = 'rejected'`);
    expect(await settledBy(sessionId)).toEqual([null]);
  });

  it('RTV-43: a movement late for two counts and given back once shows it on both, and is not owed any more', async () => {
    if (skipped()) return;
    await bothHold('10');
    const first = await counted('7');
    await answer(first, 'adjusted');
    const second = await counted('5');
    await answer(second, 'adjusted');
    const late = await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted', receivedAt: new Date() });
    expect([await settledBy(first), await settledBy(second)]).toEqual([[null], [null]]);
    const back = await movement({ quantity: '1', eventType: 'adjustment', state: 'erp_neutral', at: new Date() });
    await admin.query(
      `INSERT INTO count_late_compensations (id, tenant_id, store_id, session_id, tenant_product_ref, late_effect_id, count_effect_id,
                                             compensation_effect_id, quantity, absorbing_document_ref, reason, approved_by, idempotency_key, evidence)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, 1, '{"doctype":"Stock Reconciliation","name":"x"}', 'r', $8, repeat('a', 64), '{}')`,
      [TENANT_A, STORE_A_X, second, P, late, (await correctionsOf(second))[0], back, APPROVER],
    );
    const given = async (id: string) =>
      (await counts.listLateEventFindings(as(COUNTER), STORE_A_X, id, null, 50)).items.map((f) => f.compensation !== null);
    expect([await given(first), await given(second)]).toEqual([[true], [true]]);
    expect(await sent(await counted('5'))).toEqual([]);
  });

  it('RTV-43: a later count that was submitted before the sale arrived settles nothing', async () => {
    if (skipped()) return;
    await bothHold('10');
    const first = await counted('7');
    await answer(first, 'adjusted');
    const second = await counted('5');
    await answer(second, 'adjusted');
    await movement({ quantity: '-1', eventType: 'sale', state: 'not_posted', receivedAt: new Date() });
    expect([await settledBy(first), await settledBy(second)]).toEqual([[null], [null]]);
    const third = await counted('5');
    await answer(third, 'adjusted');
    expect([await settledBy(first), await settledBy(second)]).toEqual([[third], [third]]);
  });
});

describe('what ERPNext refused (RTV-43)', () => {
  const refusals = async (id: string) => (await linesOf(id)).map((l) => l.erpRefusal);

  it('a refused line shows why; the others, and a line before its answer, show nothing', async () => {
    if (skipped()) return;
    await bothHold('10');
    await bothHold('10', OTHER);
    const id = await approve(await submitted({ [P]: '8', [OTHER]: '8' }));
    expect(await refusals(id)).toEqual([null, null]);
    await answer(id, 'rejected', 'adjusted');
    expect(await refusals(id)).toEqual([{ code: 'uom_mismatch', message: 'unit' }, null]);
  });

  it('a document refused as a whole shows its reason on every line it carried', async () => {
    if (skipped()) return;
    await bothHold('10');
    await bothHold('10', OTHER);
    const id = await approve(await submitted({ [P]: '8', [OTHER]: '10' }));
    await deadLetter(id);
    const shown = new Map((await linesOf(id)).map((l) => [l.productId, l.erpRefusal]));
    expect(shown.get(P)).toEqual({ code: 'closed_period', message: 'Stock frozen' });
    expect(shown.get(OTHER)).toBeNull();
  });

  it('a credential in the message is not shown, also in an answer stored before this rule', async () => {
    if (skipped()) return;
    await bothHold('10');
    const id = await counted('8');
    await answer(id, 'rejected');
    await admin.query(`UPDATE count_posting_lines SET refusal_message = 'no: password=' || 'abc'`);
    expect(await refusals(id)).toEqual([{ code: 'uom_mismatch', message: 'no: password=[redacted]' }]);
  });
});

describe('a hand decrease at the same moment as an approval (RTV-43)', () => {
  it('the approval waits for it, then skips the product instead of taking it off twice', async () => {
    if (skipped()) return;
    await bothHold('10');
    const id = await submitted({ [P]: '8' });
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(`SELECT pg_advisory_xact_lock(hashtextextended('stock_position:' || $1::uuid || ':' || $2::uuid, 0))`, [STORE_A_X, P]);
      await writer.query(
        `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at, created_by,
                                      origin, event_type, event_ref_id, stock_location_id, inventory_status, reason)
         VALUES ($1, $2, $3, 'outbound', -2, 'each', $4, $5, $6, 'retail', 'adjustment', $1, $7, 'sellable', 'test')`,
        [nextId(), TENANT_A, STORE_A_X, P, HOUR_AGO(), COUNTER, primary],
      );
      const approving = approve(id);
      const waiting = Symbol('waiting');
      expect(await Promise.race([approving, new Promise((r) => setTimeout(() => r(waiting), 700))])).toBe(waiting);
      await writer.query('COMMIT');
      await approving;
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      writer.release();
    }
    const [line] = await linesOf(id);
    expect(line!.refusal).toMatchObject({ code: 'count_line_movement_unclear', message: expect.stringContaining('clocks of the tills') });
    expect(await sent(id)).toEqual([]);
  });
});

const BEFORE_SWITCH = new Date('2024-06-01T00:00:00Z');
/** Moved by hand before the switch: the anchor copied ERPNext's figure, which never learned of it. */
const beforeSwitch = (quantity: string) => movement({ quantity, eventType: 'adjustment', state: 'not_posted', at: BEFORE_SWITCH });
/** A sale that waits for ERPNext. */
const sale = async (at = HOUR_AGO(), quantity = '-1') =>
  movement({ quantity, eventType: 'sale', state: 'pending', intent: await workItem('pending'), at, receivedAt: new Date() });
const booked = (effectId: string) =>
  admin.query(`UPDATE inventory_effect_integration SET state = 'confirmed', erp_document_ref = '{"name":"SINV"}', erp_confirmed_at = clock_timestamp() WHERE effect_id = $1`, [effectId]);

/** What the real stock reconciliation says of the product when ERPNext holds `bin` (null: no entry). */
async function reconcile(bin: string | null, o: { readAt?: Date; uom?: string; unitMap?: Record<string, string> } = {}): Promise<{ cls: string; reasons: string[]; difference: number } | undefined> {
  const at = (o.readAt ?? new Date()).toISOString();
  const entries = bin === null ? [] : [{ erpnextItemRef: `ITEM-${P}`, tenant_product_ref: P, quantity: bin, stockUom: o.uom ?? 'each' }];
  const run = await admin.query(
    `INSERT INTO erpnext_reconciliation_run (id, tenant_id, store_id, kind, trigger, status, actor_user_id, summary)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'on_demand', 'running', $3, $4::jsonb) RETURNING id`,
    [TENANT_A, STORE_A_X, COUNTER, JSON.stringify({ bin_view_report: { runRef: 'r', erpnextWarehouseRef: 'Stores - CR', readAt: at, recordedAt: at, complete: true, entries, unitMap: o.unitMap } })],
  );
  const app = env!.app as never;
  const res = await new ReconciliationRunProcessor(app, new ReportBackedBinView(app)).process({ runId: run.rows[0].id, tenantId: TENANT_A });
  expect(res.status).toBe('completed');
  const r = await admin.query(`SELECT mismatch_class, detail FROM erpnext_reconciliation_result WHERE run_id = $1 AND source_ref_id = $2`, [run.rows[0].id, P]);
  const row = r.rows[0];
  return row && { cls: row.mismatch_class, reasons: row.detail.reasons, difference: Number(row.detail.switch_difference) };
}
const MATCH = { cls: 'match', reasons: [], difference: 0 };
const unsettled = (difference: number, ...more: string[]) => ({ cls: 'quantity_divergence', reasons: [...more, 'not_settled_since_switch'], difference });

describe('stock that already differed when sale effects were switched on (RTV-40)', () => {
  it('written off before the switch: shown, and a count that ERPNext answered with a document settles it', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    expect(await reconcile('10')).toEqual(unsettled(-2));
    const id = await counted('7');
    expect(await sent(id)).toEqual([7]);
    expect(await reconcile('10')).toEqual(unsettled(-2)); // not answered yet
    await answer(id, 'adjusted');
    expect(await book()).toEqual({ retail: 7, erpExpected: 7, pendingErp: 0, pendingRetail: 0 });
    expect(await reconcile('7')).toEqual(MATCH);
  });

  it('sold before the switch, when a sale wrote no movement: a "no change" answer settles it', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(7);
    expect(await reconcile('7')).toEqual(unsettled(3));
    const id = await counted('7');
    await answer(id, 'verified_noop');
    expect(await reconcile('7')).toEqual(MATCH);
  });

  it('a count that agrees with Retail Tower is sent for the switch difference, once', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    const id = await counted('8');
    expect(await sent(id)).toEqual([8]);
    expect(await correctionsOf(id)).toEqual([]);
    await answer(id, 'adjusted');
    expect(await reconcile('8')).toEqual(MATCH);
    expect(await sent(await counted('8'))).toEqual([]);
  });

  it.each([['0', 'adjusted'], ['8', 'adjusted'], ['10', 'verified_noop'], ['12', 'adjusted']] as const)(
    'opening stock of 10 that only ERPNext knew, counted as %s: accepted and settled',
    async (quantity, result) => {
      if (skipped()) return;
      await anchor(10);
      expect(await reconcile('10')).toEqual(unsettled(-10));
      const id = await submitted({ [P]: quantity });
      expect((await linesOf(id))[0]!.refusal).toBeNull();
      await approve(id);
      expect(await sent(id)).toEqual([Number(quantity)]);
      await answer(id, result);
      expect(await reconcile(quantity)).toEqual(MATCH);
    },
  );

  it('an anchor finer than a stock quantity: the count still goes through and settles it', async () => {
    if (skipped()) return;
    await bothHold('10.3333');
    await anchor(10.333333);
    expect((await reconcile('10.333333'))!.reasons).toEqual(['not_settled_since_switch']);
    const id = await counted('10.3333');
    expect(await sent(id)).toEqual([10.3333]);
    await answer(id, 'adjusted');
    expect(await reconcile('10.3333')).toEqual(MATCH);
  });

  it('stock that only Retail Tower has, of an item ERPNext never stocked, is refused like any rise', async () => {
    if (skipped()) return;
    await beforeSwitch('10');
    await anchor(0);
    expect(await reconcile('0')).toEqual(unsettled(10));
    const id = await submitted({ [P]: '10' });
    expect((await linesOf(id))[0]).toMatchObject({ varianceQuantity: '0.0000', refusal: { code: 'count_up_without_valuation_history' } });
  });

  it('a new fault is told apart, before the count and after it, and only a fault reaches the approver as a flag', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    const flagged = async () => {
      const id = await submitted({ [P]: '7' });
      const flags = (await linesOf(id))[0]!.flags;
      await counts.cancel(as(COUNTER), STORE_A_X, id, 'look only');
      return flags.includes('divergence');
    };
    expect(await reconcile('10')).toEqual(unsettled(-2));
    expect(await flagged()).toBe(false);
    expect(await reconcile('9')).toEqual(unsettled(-2, 'erp_book_differs'));
    expect(await flagged()).toBe(true);
    await answer(await counted('7'), 'adjusted');
    expect(await reconcile('6')).toEqual({ cls: 'quantity_divergence', reasons: ['erp_book_differs'], difference: 0 });
  });

  it('opening stock sold below zero on hand: ERPNext wrong still reaches the approver, ERPNext right is no negative alarm', async () => {
    if (skipped()) return;
    await anchor(10);
    await booked(await sale(undefined, '-3'));
    expect(await reconcile('7')).toEqual(unsettled(-10));
    expect(await reconcile('5')).toEqual(unsettled(-10, 'erp_book_differs'));
    expect((await linesOf(await submitted({ [P]: '7' })))[0]!.flags).toContain('divergence');
  });

  it('9 sold before the switch, 1 counted, no answer yet: no false negative alarm', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(1);
    await counted('1');
    expect(await reconcile('1')).toEqual(unsettled(9));
  });

  it('a late answer and a sale after the count: never doubled, never lost', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    const id = await counted('7');
    const later = await sale(new Date());
    expect(await reconcile('10')).toEqual(unsettled(-2));
    await answer(id, 'adjusted');
    expect(await reconcile('7')).toEqual({ ...MATCH, cls: 'expected_pending_erp' });
    await booked(later);
    expect(await book()).toEqual({ retail: 6, erpExpected: 6, pendingErp: 0, pendingRetail: 0 });
    expect(await reconcile('6')).toEqual(MATCH);
  });

  it('an earlier sale that the count document absorbs: explained until ERPNext books the sale', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(7);
    const earlier = await sale();
    await answer(await counted('6'), 'adjusted');
    expect((await reconcile('6'))!.reasons).toEqual(['pending_covered_by_count']); // RTV-41 says why
    await booked(earlier);
    expect(await reconcile('6')).toEqual(MATCH);
  });

  it('"no change" while an earlier sale was open settles nothing, also after the sale is booked; the next count does', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(7);
    const earlier = await sale();
    await answer(await counted('7'), 'verified_noop'); // the shelf holds 7; ERPNext will go to 6
    expect((await reconcile('7'))!.reasons).toContain('not_settled_since_switch');
    await booked(earlier);
    expect((await reconcile('6'))!.reasons).toContain('not_settled_since_switch');
    const next = await counted('7');
    expect(await sent(next)).toEqual([7]);
    await answer(next, 'adjusted');
    expect(await reconcile('7')).toEqual(MATCH);
  });

  it('an older sale that arrives after the answer does not unsettle the product', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(7);
    await answer(await counted('7'), 'verified_noop');
    const late = await sale();
    expect(await reconcile('7')).toEqual({ ...MATCH, cls: 'expected_pending_erp' });
    await booked(late);
    expect(await reconcile('6')).toEqual(MATCH);
  });

  it('a refused line and a failed document settle nothing; the next count settles', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    await answer(await counted('8'), 'rejected');
    expect(await reconcile('10')).toEqual(unsettled(-2));
    await deadLetter(await counted('8'));
    expect(await reconcile('10')).toEqual(unsettled(-2));
    await answer(await counted('8'), 'adjusted');
    expect(await reconcile('8')).toEqual(MATCH);
  });

  it('ERPNext read before the settling answer is a stale snapshot, not a difference; the latest count decides', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    await answer(await counted('8'), 'adjusted');
    const between = new Date();
    await byHand('-1');
    await answer(await counted('7'), 'adjusted');
    expect(await reconcile('8', { readAt: between })).toEqual({ cls: 'erp_snapshot_stale', reasons: [], difference: 0 });
  });

  it('the settling answer alone makes an older ERPNext reading stale, also when it settled no movement', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    const before = new Date();
    await answer(await counted('8'), 'adjusted');
    expect(await reconcile('10', { readAt: before })).toEqual({ cls: 'erp_snapshot_stale', reasons: [], difference: 0 });
  });

  it('a count settles its own store only', async () => {
    if (skipped()) return;
    for (const store of [STORE_A_X, STORE_A_Y]) {
      await movement({ quantity: '8', eventType: 'adjustment', state: 'not_posted', at: BEFORE_SWITCH, store });
      await anchor(10, undefined, store);
    }
    await answer(await counted('8'), 'adjusted');
    const all = await inTenant((c) => readPendingAwarePositions(c, null));
    const difference = (store: string) => all.filter((p) => p.storeId === store && p.tenantProductRef === P).map((p) => Number(p.switchDifference));
    expect([difference(STORE_A_X), difference(STORE_A_Y)]).toEqual([[0], [-2]]);
  });

  it('a count answered before the switch settles nothing', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    await answer(await counted('8'), 'adjusted');
    await admin.query(`UPDATE inventory_anchors SET activated_at = now() WHERE tenant_id = $1`, [TENANT_A]);
    expect(await reconcile('10')).toEqual(unsettled(-2));
  });

  it('moved only before the switch, with nothing in ERPNext: a row when stock is left, none when it cancels out', async () => {
    if (skipped()) return;
    await anchor(0);
    await admin.query(`DELETE FROM inventory_anchor_lines WHERE tenant_id = $1`, [TENANT_A]);
    await beforeSwitch('5');
    expect(await reconcile(null)).toEqual({ cls: 'dp2_only', reasons: ['not_settled_since_switch'], difference: 5 });
    await beforeSwitch('-5');
    expect(await reconcile(null)).toBeUndefined();
  });

  it('counted in another unit before the switch: a unit mismatch, not a difference to count', async () => {
    if (skipped()) return;
    await beforeSwitch('2');
    await anchor(20);
    expect((await reconcile('20', { uom: 'box' }))!.cls).toBe('uom_mismatch');
    expect((await linesOf(await submitted({ [P]: '2' })))[0]!.refusal).toMatchObject({ code: 'count_line_uom_mismatch' });
  });

  it("RTV-108: a unit the connector's list pairs is counted and sent; an unlisted one is refused with its cause", async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    expect((await reconcile('10', { uom: 'Nos' }))!.cls).toBe('uom_mismatch');
    const id = await submitted({ [P]: '9' });
    expect((await linesOf(id))[0]!.refusal!.message).toContain("connector's unit list");
    expect(await reconcile('10', { uom: 'Nos', unitMap: { each: 'Nos' } })).toEqual(MATCH); // the operator listed the pair
    expect((await linesOf(id))[0]).toMatchObject({ refusal: null, flags: [] });
    expect(await sent(await approve(id))).toEqual([9]);
  });

  it("RTV-108: subtracts quantities in listed units on the results list", async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await reconcile('12', { uom: 'Nos', unitMap: { each: 'Nos' } });
    const service = new ErpnextReconciliationService(env!.app as unknown as Pool, memberships);
    const context = { userId: COUNTER, tenantId: TENANT_A, storeId: null, storeAccess: { kind: 'all' }, isPlatformAdmin: true, source: 'session' } as never;
    const run = (await admin.query(`SELECT run_id FROM erpnext_reconciliation_result WHERE source_ref_id = $1`, [P])).rows[0].run_id as string;
    const { items } = await service.listResults({ tenantId: TENANT_A, runId: run, limit: 50, context } as never);
    expect(items.map((i) => [i.mismatchClass, Number(i.differenceQuantity)])).toEqual([['quantity_divergence', 2]]);
  });

  it('a batch product cannot be counted, so it is not marked; the amount is still shown', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(7);
    // The profile is locked once a product has history; a test may set what a real product had from the start.
    const profile = (mode: string) =>
      admin.query(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE tenant_products SET tracking_mode = '${mode}' WHERE id = '${P}'; COMMIT`);
    await profile('batch');
    try {
      expect(await reconcile('7')).toEqual({ cls: 'match', reasons: [], difference: 3 });
      expect((await inTenant((c) => readSwitchDifferences(c, STORE_A_X, [P]))).size).toBe(0);
      // Without an ERPNext side there is nothing to compare, and no count could clear the line.
      await admin.query(`DELETE FROM inventory_anchor_lines WHERE tenant_id = $1`, [TENANT_A]);
      await admin.query(`UPDATE stock_movements SET received_at = '2024-06-01' WHERE tenant_id = $1`, [TENANT_A]);
      expect(await reconcile(null)).toBeUndefined();
    } finally {
      await profile('none');
    }
  });

  it('a count cut before the switch can be neither submitted nor approved', async () => {
    if (skipped()) return;
    await bothHold('10');
    const cut = (await counts.createSession(as(COUNTER), STORE_A_X, [P], null)).id;
    await counts.takeCut(as(COUNTER), STORE_A_X, cut);
    await counts.recordObservations(as(COUNTER), STORE_A_X, cut, [{ productId: P, locationId: primary, inventoryStatus: 'sellable', countedQuantity: '7', stockingUnit: 'each' }]);
    await anchor(7, new Date());
    expect(await code(counts.submit(as(COUNTER), STORE_A_X, cut))).toBe('count_session_not_in_state');
    await counts.cancel(as(COUNTER), STORE_A_X, cut, 'start again');
    const id = await submitted({ [P]: '7' });
    await admin.query(`UPDATE inventory_anchors SET activated_at = now() WHERE tenant_id = $1`, [TENANT_A]);
    expect(await code(approve(id))).toBe('count_session_not_in_state');
    await counts.cancel(as(COUNTER), STORE_A_X, id, 'start again');
    expect(await sent(await counted('7'))).toEqual([7]);
  });

  it('the operator comparison expects on hand once a count settled the product', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    await answer(await counted('7'), 'adjusted');
    await reconcile('7');
    const row = (await inTenant((c) => compareAnchorsToBin(c))).find((x) => x.tenantProductRef === P)!;
    expect([Number(row.expectedQuantity), Number(row.difference)]).toEqual([7, 0]);
  });
});

describe('a count already took in a movement ERPNext has yet to book (RTV-41)', () => {
  const COVERED = { cls: 'quantity_divergence', reasons: ['pending_covered_by_count'], difference: 0 };
  const rejected = async (quantity: string, at = HOUR_AGO()) =>
    movement({ quantity, eventType: 'sale', state: 'rejected', intent: await workItem('permanently_rejected'), at, receivedAt: new Date() });
  /** 10 on both sides, one sale of 2 that ERPNext rejected, then a count of 7 that ERPNext took. */
  const countedOverRejectedSale = async () => {
    await bothHold('10');
    await anchor(10);
    const id = await rejected('-2');
    await answer(await counted('7'), 'adjusted');
    return id;
  };
  /** Submit a count, read its line, and cancel it so the next one can count the product. */
  const erpChangeOfLine = async (quantity: string) => {
    const id = await submitted({ [P]: quantity });
    const [l] = await linesOf(id);
    await counts.cancel(as(COUNTER), STORE_A_X, id, 'look only');
    return l!.erpChange;
  };

  it('says so instead of a fault, and the difference goes when the sale is booked', async () => {
    if (skipped()) return;
    const sold = await countedOverRejectedSale();
    expect(await book()).toEqual({ retail: 7, erpExpected: 9, pendingErp: -2, pendingRetail: 0 });
    expect(await reconcile('7')).toEqual(COVERED);
    await booked(sold);
    expect(await reconcile('7')).toEqual(MATCH);
  });

  it('gives the approver of the next count no divergence flag and nothing to send', async () => {
    if (skipped()) return;
    await countedOverRejectedSale();
    await reconcile('7');
    const id = await submitted({ [P]: '7' });
    const [l] = await linesOf(id);
    expect(l!.flags).not.toContain('divergence');
    expect(l!.erpChange).toBeNull();
    await approve(id);
    expect(await sent(id)).toEqual([]);
  });

  it('any other quantity, even by one, stays a fault', async () => {
    if (skipped()) return;
    await countedOverRejectedSale();
    expect(await reconcile('8')).toEqual({ ...COVERED, reasons: ['erp_book_differs'] });
  });

  it('adds up several movements, also one with no work item yet, and each only once over two counts', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await rejected('-1');
    await movement({ quantity: '-1', eventType: 'sale', state: null, receivedAt: new Date() });
    await answer(await counted('7'), 'adjusted');
    await answer(await counted('6'), 'adjusted');
    expect(await reconcile('6')).toEqual(COVERED);
  });

  it('a "no change" answer wrote no document, so it covers nothing', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await rejected('-2');
    await answer(await counted('7'), 'verified_noop'); // ERPNext already held 7
    expect((await reconcile('7'))!.reasons).toEqual(['erp_book_differs']);
  });

  it('a sale after the cut is not covered', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await answer(await counted('7'), 'adjusted');
    await rejected('-1', new Date());
    expect(await reconcile('6')).toEqual({ ...COVERED, reasons: ['erp_book_differs'] });
  });

  it('when the two sides hold different quantities, a count can still be sent to put ERPNext right', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await rejected('-1');
    await answer(await counted('8'), 'adjusted');
    await movement({ quantity: '1', eventType: 'sale_void', state: 'pending', intent: await workItem('pending'), at: new Date(), receivedAt: new Date() });
    expect(await reconcile('8')).toEqual(COVERED); // Retail Tower holds 9, ERPNext 8
    expect((await linesOf(await submitted({ [P]: '9' })))[0]!.flags).toContain('divergence');
  });

  it('lists the product name, on hand (not the position), ERPNext and the difference', async () => {
    if (skipped()) return;
    await bothHold('10');
    await beforeSwitch('-2');
    await anchor(10);
    await reconcile('10');
    const service = new ErpnextReconciliationService(env!.app as unknown as Pool, memberships);
    const context = { userId: COUNTER, tenantId: TENANT_A, storeId: null, storeAccess: { kind: 'all' }, isPlatformAdmin: true, source: 'session' } as never;
    const run = (await admin.query(`SELECT run_id FROM erpnext_reconciliation_result WHERE source_ref_id = $1`, [P])).rows[0].run_id as string;
    await admin.query(
      `INSERT INTO erpnext_reconciliation_result (id, run_id, tenant_id, mismatch_class, source_ref_id, result_state, detail)
       VALUES (gen_random_uuid(), $1, $2, 'erpnext_only', NULL, 'open', '{"erpnext_item_ref":"LOOSE","erpnext_bin":"3.000000"}'),
              (gen_random_uuid(), $1, $2, 'uom_mismatch', $3, 'open', '{"dp2_on_hand":"2.0000","erpnext_bin":"24.000000"}'),
              (gen_random_uuid(), $1, $2, 'negative_balance_flagged', NULL, 'open',
               '{"dp2_on_hand":"-2.0000","erpnext_bin":"3.000000","operational_unit":"ea","erpnext_stock_uom":"Box"}')`,
      [run, TENANT_A, OTHER],
    );
    const { items } = await service.listResults({ tenantId: TENANT_A, runId: run, limit: 50, context } as never);
    const name = async (id: string) => (await admin.query(`SELECT name FROM tenant_products WHERE id = $1`, [id])).rows[0].name as string;
    const of = (cls: string) => items.find((i) => i.mismatchClass === cls)!;
    expect(of('quantity_divergence')).toMatchObject({
      product: { id: P, name: await name(P) }, retailQuantity: '8.0000', erpnextQuantity: '10', differenceQuantity: '2.0000',
    });
    expect(of('erpnext_only')).toMatchObject({ product: null, retailQuantity: null, erpnextQuantity: '3.000000', differenceQuantity: null });
    // Different units are not subtracted; a retired product keeps its name.
    expect(of('uom_mismatch')).toMatchObject({ product: { id: OTHER, name: await name(OTHER) }, differenceQuantity: null });
    expect(of('negative_balance_flagged')).toMatchObject({ retailQuantity: '-2.0000', differenceQuantity: null });
  });

  it('tells the approver what approving changes in ERPNext: the difference from before the switch', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(7);
    const id = await submitted({ [P]: '10' });
    expect((await linesOf(id))[0]).toMatchObject({
      varianceQuantity: '0.0000', flags: [], erpChange: { quantity: '3.0000', reasons: ['switch_difference'] },
    });
    await approve(id);
    expect((await linesOf(id))[0]!.erpChange).toBeNull();
  });

  it.each(['negative_balance_flagged', 'quantity_divergence'])(
    'the amount is not known while the last run found another ERPNext book (%s)',
    async (mismatch) => {
      if (skipped()) return;
      await bothHold('10');
      await anchor(10);
      const run = await reconciled({ readAt: new Date() });
      await admin.query(
        `INSERT INTO erpnext_reconciliation_result (id, run_id, tenant_id, mismatch_class, source_ref_id, result_state, detail)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'open', '{"reasons":["erp_book_differs"]}')`,
        [run, TENANT_A, mismatch, P],
      );
      expect(await erpChangeOfLine('12')).toEqual({ quantity: null, reasons: ['variance', 'open_divergence'] });
    },
  );

  it('the amount is not known when the last run found no ERPNext entry', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await reconciled({ readAt: new Date(), mismatch: 'dp2_only' });
    expect(await erpChangeOfLine('12')).toEqual({ quantity: null, reasons: ['variance', 'open_divergence'] });
    expect(await erpChangeOfLine('10')).toBeNull(); // doubt alone sends nothing
  });

  it('covers a purchase receipt that never reached ERPNext the same way as a sale', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    await movement({ quantity: '3', eventType: 'purchase_receipt', state: 'rejected', intent: await workItem('permanently_rejected'), receivedAt: new Date() });
    await answer(await counted('12'), 'adjusted');
    expect(await reconcile('12')).toEqual(COVERED);
  });

  it('a variance, a hand write-off, both cancelling out, and nothing at all', async () => {
    if (skipped()) return;
    await bothHold('10');
    await anchor(10);
    expect(await erpChangeOfLine('12')).toEqual({ quantity: '2.0000', reasons: ['variance'] });
    expect(await erpChangeOfLine('10')).toBeNull();
    await byHand('-2');
    expect(await erpChangeOfLine('8')).toEqual({ quantity: '-2.0000', reasons: ['hand_movements'] });
    expect(await erpChangeOfLine('10')).toEqual({ quantity: '0.0000', reasons: ['variance', 'hand_movements'] });
  });

  it('the amount is not known in a store without an anchor: ERPNext may hold another figure', async () => {
    if (skipped()) return;
    await bothHold('10');
    expect(await erpChangeOfLine('7')).toEqual({ quantity: null, reasons: ['variance'] });
    await byHand('-2');
    expect(await erpChangeOfLine('8')).toEqual({ quantity: null, reasons: ['hand_movements'] });
    await reconciled({ readAt: new Date(), mismatch: 'quantity_divergence' });
    expect(await erpChangeOfLine('8')).toEqual({ quantity: null, reasons: ['hand_movements', 'open_divergence'] });
  });
});

describe('the reads of the ERPNext side', () => {
  it('show another tenant nothing', async () => {
    if (skipped()) return;
    await anchor(4);
    await reconciled({ readAt: new Date(), mismatch: 'quantity_divergence', balance: '4' });
    await bothHold('10');
    await byHand('-2');
    const id = await counted('8');
    await admin.query(`UPDATE count_sessions SET cut_at = '2024-12-31T00:00:00Z' WHERE id = $1`, [id]);
    const read = (tenantId: string) =>
      runWithTenantContext(env!.app as unknown as Pool, { tenantId, isPlatformAdmin: false }, async (c) => [
        (await unansweredCountWorkItems(c, { storeId: STORE_A_X })).length,
        (await unansweredCountWorkItems(c, { tenantId: TENANT_A })).length,
        (await readSwitchDifferences(c, STORE_A_X, [P])).size > 0,
        await wasCutBeforeAnchor(c, id),
        (await latestAnchorActivatedAt(c, STORE_A_X)) !== null,
        (await openDivergenceReadAt(c, STORE_A_X, P)) !== null,
        await hasHeldErpStock(c, STORE_A_X, P),
      ]);
    expect(await read(TENANT_A)).toEqual([1, 1, true, true, true, true, true]);
    expect(await read(TENANT_B)).toEqual([0, 0, false, false, false, false, false]);
  });
});

describe('a hand write-off sent to ERPNext (RTV-32, switched off unless a tenant is switched on)', () => {
  const ENTRY = { doctype: 'Stock Entry', name: 'MAT-STE-2026-00001' };
  const sending = (): InventoryService => new InventoryService(env!.app as unknown as Pool, null, writeOffErpAdapter(true));

  /** The tenant's switch, and a books start date before today. */
  async function switchedOn(start = '2020-01-01'): Promise<void> {
    await admin.query(
      `INSERT INTO tenant_write_off_posting_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by) VALUES ($1, true, now(), $2)`,
      [TENANT_A, COUNTER],
    );
    await admin.query(`INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id) VALUES (gen_random_uuid(), $1, $2, $3)`, [TENANT_A, start, COUNTER]);
  }

  async function takeOff(quantity: string, service = sending(), product = P): Promise<{ id: string; state: unknown }> {
    const r = await service.createStockMovement({
      tenantId: TENANT_A, storeId: STORE_A_X, movementType: quantity.startsWith('-') ? 'outbound' : 'inbound', quantity,
      stockingUnit: 'each', tenantProductRef: product, reason: 'damaged', userId: COUNTER,
    });
    return { id: r.id, state: (await stateOf(r.id))?.state };
  }

  const rowOf = async (movementId: string) =>
    (await admin.query(
      `SELECT id, status, rejection_category, current_resolution_version AS version FROM erpnext_posting_status WHERE kind = 'stock_write_off' AND source_ref_id = $1`,
      [movementId],
    )).rows[0] as { id: string; status: string; rejection_category: string | null; version: number | null } | undefined;

  const reply = async (movementId: string, body: Record<string, unknown>) =>
    posting.ackOutcome({ tenantId: TENANT_A, workItemRef: (await rowOf(movementId))!.id, ...body } as never);
  const posted = (movementId: string, extra: Record<string, unknown> = {}) => reply(movementId, { outcome: 'posted', documentRef: ENTRY, ...extra });
  const refused = (movementId: string) => reply(movementId, { outcome: 'permanently_rejected', reason: { category: 'unmapped_account', message: 'no account' } });

  const resend = async (movementId: string) =>
    new ErpnextReconciliationService(env!.app as unknown as Pool, memberships).repairPosting({
      tenantId: TENANT_A, actorUserId: COUNTER, workItemRef: (await rowOf(movementId))!.id,
      context: { userId: COUNTER, tenantId: TENANT_A, storeId: null, storeAccess: { kind: 'all' }, isPlatformAdmin: true, source: 'session' },
    } as never);

  const feed = async () => (await posting.pullPostings({ tenantId: TENANT_A, since: null, limit: 50 } as never)).items as unknown as Array<Record<string, unknown>>;

  it.each([
    ['the switch was never set', async () => undefined, sending],
    ['this release does not allow it', () => switchedOn(), () => new InventoryService(env!.app as unknown as Pool, null, writeOffErpAdapter(false))],
    ['the books start later', () => switchedOn('2999-01-01'), sending],
  ] as Array<[string, () => Promise<void>, () => InventoryService]>)('sends nothing while %s', async (_name, prepare, service) => {
    if (skipped()) return;
    await prepare();
    const { id, state } = await takeOff('-2', service());
    expect(state).toBe('not_posted');
    expect(await rowOf(id)).toBeUndefined();
  });

  it('sends neither an increase nor a product without an ERPNext item', async () => {
    if (skipped()) return;
    await switchedOn();
    expect((await takeOff('2')).state).toBe('not_posted');
    await admin.query(`UPDATE erpnext_item_map SET state = 'suggested', confirmed_by = NULL, confirmed_at = NULL WHERE tenant_product_id = $1`, [OTHER]);
    try {
      expect((await takeOff('-2', sending(), OTHER)).state).toBe('not_posted');
    } finally {
      await admin.query(`UPDATE erpnext_item_map SET state = 'confirmed', confirmed_by = $2, confirmed_at = now() WHERE tenant_product_id = $1`, [OTHER, COUNTER]);
    }
    expect((await admin.query(`SELECT count(*)::int AS n FROM write_off_postings`)).rows[0].n).toBe(0);
  });

  it('offers one work item with the frozen references, and a posted answer confirms the movement', async () => {
    if (skipped()) return;
    await switchedOn();
    await bothHold('10');
    const { id, state } = await takeOff('-2');
    expect(state).toBe('pending');
    // RTV-92: nothing goes before the opening balances are in ERPNext. This suite has none, so it drops the start date.
    expect(await feed()).toEqual([]);
    await admin.query(`DELETE FROM books_start_dates WHERE tenant_id = $1`, [TENANT_A]);
    const items = await feed();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'stock_write_off', externalId: `stock_write_off:${id}`, sourceSystem: 'retail-tower', resolutionVersion: 1,
      stockWriteOff: {
        movementRef: id, storeId: STORE_A_X, erpnextItemRef: { doctype: 'Item', name: `ITEM-${P}` },
        warehouseRef: { doctype: 'Warehouse', name: 'Stores - CR' }, quantity: '2.0000', unit: 'each',
      },
    });
    await posted(id);
    expect(await stateOf(id)).toMatchObject({ state: 'confirmed' });
    expect(await sent(await counted('8'))).toEqual([]);
  });

  it('a count before the answer leaves the write-off to post itself', async () => {
    if (skipped()) return;
    await switchedOn();
    await bothHold('10');
    const { id } = await takeOff('-2');
    expect(await sent(await counted('8'))).toEqual([]);
    expect(await stateOf(id)).toMatchObject({ state: 'pending', intent: (await rowOf(id))!.id });
    await posted(id);
    expect(await stateOf(id)).toMatchObject({ state: 'confirmed' });
  });

  it('a refused one is owed to the next count, and cannot be sent again after that', async () => {
    if (skipped()) return;
    await switchedOn();
    await bothHold('10');
    const { id } = await takeOff('-2');
    await refused(id);
    expect((await stateOf(id)).state).toBe('rejected');
    const next = await counted('8');
    expect(await sent(next)).toEqual([8]);
    expect(await stateOf(id)).toMatchObject({ state: 'pending', intent: await chunkOf(next) });
    expect(await resend(id)).toMatchObject({ repair: { outcome: 'still_failing' } });
    expect((await rowOf(id))!.status).toBe('permanently_rejected');
  });

  it('a refused one can be sent again, and the answer to either offer counts', async () => {
    if (skipped()) return;
    await switchedOn();
    const { id } = await takeOff('-2');
    await refused(id);
    expect(await resend(id)).toMatchObject({ repair: { outcome: 'eligible_again' } });
    expect((await rowOf(id))!).toMatchObject({ status: 'pending', version: 2 });
    expect((await stateOf(id)).state).toBe('pending');
    await posted(id, { resolutionVersion: 1 });
    expect((await rowOf(id))!.status).toBe('posted');
    expect((await stateOf(id)).state).toBe('confirmed');
  });

  it('a posted answer after it was given up on wins', async () => {
    if (skipped()) return;
    await switchedOn();
    const { id } = await takeOff('-2');
    await refused(id);
    await posted(id);
    expect((await rowOf(id))!.status).toBe('posted');
    expect((await stateOf(id)).state).toBe('confirmed');
  });

  it('one that needs reconciliation is never sent again, and the next count covers it', async () => {
    if (skipped()) return;
    await switchedOn();
    await bothHold('10');
    const { id } = await takeOff('-2');
    await reply(id, { outcome: 'reconciliation_required', documentRef: ENTRY, reason: { category: 'other', message: 'differs' } });
    expect(await resend(id)).toMatchObject({ repair: { outcome: 'still_failing' } });
    expect(await sent(await counted('8'))).toEqual([8]);
  });

  it('a refused one that an earlier count already took is not shown as a change again', async () => {
    if (skipped()) return;
    await switchedOn();
    await bothHold('10');
    await anchor(10);
    const { id } = await takeOff('-2');
    await answer(await counted('7'), 'adjusted');
    await refused(id);
    const next = await submitted({ [P]: '8' });
    const [line] = await linesOf(next);
    // ERPNext holds 7 and the count of 8 raises it by 1. Counted as still owed, the loss would show as a fall of 1.
    expect(line!.erpChange).toEqual({ quantity: '1.0000', reasons: ['variance', 'hand_movements'] });
  });

  it('one dated ahead is kept at its recording time, so a count never takes it off twice', async () => {
    if (skipped()) return;
    await switchedOn();
    const ahead = new Date(Date.now() + 3_600_000).toISOString();
    const r = await sending().createStockMovement({
      tenantId: TENANT_A, storeId: STORE_A_X, movementType: 'outbound', quantity: '-2', stockingUnit: 'each',
      tenantProductRef: P, reason: 'damaged', userId: COUNTER, occurredAt: ahead,
    });
    const at = (await admin.query<{ capped: boolean }>(
      `SELECT occurred_at <= received_at + interval '1 second' AND occurred_at < $2::timestamptz AS capped FROM stock_movements WHERE id = $1`,
      [r.id, ahead],
    )).rows[0]!;
    expect(at.capped).toBe(true);
  });

  it('a write-off recorded through the request route is sent too', async () => {
    if (skipped()) return;
    await switchedOn();
    await bothHold('10');
    const requests = new WriteOffRequestsService(
      env!.app as unknown as Pool,
      { findRoleCodeForUserInTenant: async () => 'owner', findActiveMembership: async () => ({ membershipId: 'm', storeAccessKind: 'all' }) } as unknown as MembershipRepository,
      null,
      { body: async () => ({}) } as never,
      {} as never,
      writeOffErpAdapter(true),
    );
    await requests.create(
      { tenantId: TENANT_A, userId: COUNTER, context: { userId: COUNTER, tenantId: TENANT_A, storeId: null, isPlatformAdmin: true, source: 'session', storeAccess: { kind: 'all' } } } as never,
      { storeId: STORE_A_X, note: null, replacesRequestId: null, lines: [{ kind: 'event', tenantProductRef: P, quantity: '2', stockingUnit: 'each', reason: 'damaged', occurredAt: new Date().toISOString(), stockLocationId: null, inventoryStatus: null, trackingIdentityId: null }] } as never,
    );
    await admin.query(`DELETE FROM books_start_dates WHERE tenant_id = $1`, [TENANT_A]);
    expect((await feed()).map((i) => i['kind'])).toEqual(['stock_write_off']);
  });
});

describe('the write-off posting switch (RTV-32)', () => {
  const caller = { tenantId: TENANT_A, userId: COUNTER, context: { userId: COUNTER, tenantId: TENANT_A, storeId: null, isPlatformAdmin: true, source: 'session' }, requestId: null } as never;
  const activation = (allowed: boolean): WriteOffPostingActivationService =>
    new WriteOffPostingActivationService(env!.app as unknown as Pool, memberships, allowed);

  it('stays off while anything is missing, and says what', async () => {
    if (skipped()) return;
    await admin.query(`DELETE FROM connector_health WHERE tenant_id = $1`, [TENANT_A]);
    expect(await activation(false).getState(caller)).toEqual({
      enabled: false, changedAt: null, changedBy: null,
      unmet: ['not_in_this_release', 'books_start_not_recorded', 'connector_not_seen', 'connector_version_unlisted'],
    });
    expect(await code(activation(true).setEnabled(caller, true))).toBe('write_off_posting_readiness_unmet');
    expect((await admin.query(`SELECT count(*)::int AS n FROM tenant_write_off_posting_settings`)).rows[0].n).toBe(0);
  });

  it('switches on when everything is there, off at any time, with one audit row per change', async () => {
    if (skipped()) return;
    await admin.query(`INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id) VALUES (gen_random_uuid(), $1, '2020-01-01', $2)`, [TENANT_A, COUNTER]);
    await admin.query(`DELETE FROM connector_health WHERE tenant_id = $1`, [TENANT_A]);
    await admin.query(
      `WITH reg AS (
         INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
         VALUES (gen_random_uuid(), $1::uuid, 'T', 'erp-wo.test', 'pilot', $2) RETURNING id)
       INSERT INTO connector_health (id, tenant_id, connector_registration_id, last_seen_at, accepted_work_item_kinds)
       SELECT gen_random_uuid(), $1::uuid, reg.id, now(), ARRAY['stock_write_off'] FROM reg`,
      [TENANT_A, COUNTER],
    );
    // RTV-172: the Connector can now say it posts the kind, and this release still refuses.
    expect(await activation(false).getState(caller)).toMatchObject({ enabled: false, unmet: ['not_in_this_release'] });
    expect(await activation(true).setEnabled(caller, true)).toMatchObject({ enabled: true, changedBy: COUNTER, unmet: [] });
    expect(await activation(false).setEnabled(caller, false)).toMatchObject({ enabled: false });
    const audit = await admin.query(`SELECT metadata FROM audit_events WHERE action = 'write_off_posting.update' AND tenant_id = $1 ORDER BY occurred_at`, [TENANT_A]);
    expect(audit.rows.map((r) => r.metadata)).toMatchObject([{ old: false, new: true }, { old: true, new: false }]);
  });
});
