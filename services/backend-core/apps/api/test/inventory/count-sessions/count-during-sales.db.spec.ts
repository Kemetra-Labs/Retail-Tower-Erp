/**
 * Jira RTV-37 — counting while the shop sells, against real Postgres (Testcontainers, every migration, the NOBYPASSRLS
 * `app_test` role). Every timestamp is one a real shop could produce: the tests move the past, never the future.
 *
 *   1. a store with a live till can take the cut and, once the till reported after the last count, submit;
 *   2. a sale between the cut and the count is expected, written off once, and ERPNext gets the quantity as of the cut;
 *   3. an uncertain order skips the product: nothing is written, the session does not hang, the product is free again;
 *   4. what arrives after submit is judged up to the last count, before and after approval.
 *
 * Docker policy: hard failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import { Pool } from 'pg';

import type { MembershipRepository } from '../../../src/context/membership.repository';
import { ErpnextPostingService } from '../../../src/erp-sync/erpnext-posting/erpnext-posting.service';
import { CountLateCompensationService } from '../../../src/inventory/count-sessions/late-compensation.service';
import { CountSessionsService, type CountCaller } from '../../../src/inventory/count-sessions/count-sessions.service';
import { scanLateEvents } from '../../../src/inventory/count-sessions/count-late-findings';
import { loadSession, type VarianceLineBody } from '../../../src/inventory/count-sessions/count-session.store';
import { inventoryCountSales } from '../../../src/sales/count-sales';
import { inventoryOpenQuarantine } from '../../../src/sales/quarantine/open-quarantine-devices';
import {
  ACTOR_A,
  PRODUCT_A_ACTIVE,
  PRODUCT_A_RETIRED,
  STORE_A_X,
  TENANT_A,
  seedCatalogIsolationFixture,
} from '../../catalog/__support__/isolation-harness';
import { inventoryStoreDirectory, reportSiteZone } from './__support__/seed-site-zone';
import { startPgEnvOrSkip } from '../../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../../_helpers/postgres-container';

const COUNTER = ACTOR_A;
const APPROVER = '0a000000-0000-7000-8000-00000000c0a1';
const TILL = '0a000000-0000-7000-8000-00000000d371';
const P = PRODUCT_A_ACTIVE;
const OTHER = PRODUCT_A_RETIRED;
/** The timeline of every test, in minutes ago: cut, then a sale, then the count, then the till's report (now). */
const CUT = 30;
const COUNT = 10;

let env: PgTestEnv | null = null;
let admin: Pool;
let service: CountSessionsService;
let posting: ErpnextPostingService;
let primaryLocation = '';
let uid = 0;

const as = (userId: string): CountCaller => ({ tenantId: TENANT_A, userId });
const skipped = (): boolean => env === null;
const nextId = (): string => `0a000000-0000-7000-8000-${(0x370000000 + ++uid).toString(16).padStart(12, '0')}`;
const ago = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const r = (e as { getResponse?: () => unknown }).getResponse?.();
    return (r as { code?: string } | undefined)?.code ?? (e as Error).constructor.name;
  }
  return 'ok';
}

async function movement(o: { product?: string; quantity: string; at: Date; saleId?: string; saleLineId?: string; eventType?: 'sale_void'; receivedAt?: Date }): Promise<string> {
  const id = nextId();
  await admin.query(
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, occurred_at, received_at,
        created_by, origin, event_type, event_ref_id, stock_location_id, inventory_status, sale_line_id)
     VALUES ($1, $2, $3, $4, $5::numeric(19,4), 'each', $6, $7, $8, $9, $10, $11, $12, $13, 'sellable', $14)`,
    [
      id, TENANT_A, STORE_A_X, o.saleId ? 'outbound' : 'inbound', o.quantity, o.product ?? P, o.at, o.receivedAt ?? o.at, COUNTER,
      o.saleId || o.eventType ? 'retail' : 'erp_external', o.eventType ?? (o.saleId ? 'sale' : 'erp_procurement_receipt'), o.saleId ?? id, primaryLocation, o.saleLineId ?? null,
    ],
  );
  if (!o.saleId && !o.eventType) {
    await admin.query(
      `INSERT INTO inventory_effect_integration (effect_id, tenant_id, state, erp_confirmed_at) VALUES ($1, $2, 'external', $3)`,
      [id, TENANT_A, o.at],
    );
  }
  return id;
}

interface Sale {
  /** Till clock. */
  readonly occurred: number;
  readonly received?: number;
  /** Till clock; null = the sale carries no payment time. */
  readonly paid?: number | null;
  readonly processed?: boolean;
  /** Processed, but its line wrote no stock movement (sale effects off, or a unit that cannot be written). */
  readonly recorded?: boolean;
  readonly quantity?: string;
  readonly lineQuantity?: number;
  /** Another line's batch is not resolved, so no line of the sale has a movement. */
  readonly unresolved?: boolean;
}

/** A sale as Backend-Core stores it (times in minutes ago), with its stock movement once processed. */
async function sale(s: Sale): Promise<string> {
  const id = nextId();
  const paid = s.paid === undefined ? s.occurred : s.paid;
  const received = ago(s.received ?? s.occurred);
  const processed = s.processed ?? true;
  await admin.query(
    `INSERT INTO sales (id, tenant_id, store_id, device_id, currency_code, pos_total, occurred_at, received_at, processed_at, business_date,
                        source_system, external_id, payload_hash, created_by, receipt_sale_number, receipt_terminal_label,
                        receipt_settled_at, receipt_branch_name, receipt_branch_address, receipt_tax_registration_id)
     VALUES ($1, $2, $3, $4, 'EGP', 0, $5, $6, $7, current_date, 'pos', $11, repeat('0', 64), $8, $9, $9, $10, $9, $9, $9)`,
    [id, TENANT_A, STORE_A_X, TILL, ago(s.occurred), received, processed ? received : null, COUNTER, paid === null ? null : 'x', paid === null ? null : ago(paid), id],
  );
  if (s.unresolved) await admin.query(`UPDATE sales SET tracking_status = 'tracking_unresolved' WHERE id = $1`, [id]);
  const lineId = nextId();
  await admin.query(
      `INSERT INTO sale_lines (id, tenant_id, store_id, sale_id, tenant_product_ref, line_name, quantity, unit, unit_price, line_amount, currency_code)
       VALUES ($1, $2, $3, $4, $5, 'x', $6, 'each', 0, 0, 'EGP')`,
    [lineId, TENANT_A, STORE_A_X, id, P, s.lineQuantity ?? 2],
  );
  if (processed && s.recorded !== false && !s.unresolved) {
    await movement({ quantity: s.quantity ?? '-2', at: ago(s.occurred), receivedAt: received, saleId: id, saleLineId: lineId });
  }
  return id;
}

/** Yesterday's sale (its line wrote no movement either), voided or returned between the cut and the count. */
async function reversal(kind: 'void' | 'return', minutesAgo = 20): Promise<void> {
  await takeBack(await sale({ occurred: 24 * 60, recorded: false }), kind, minutesAgo, 2);
}

async function takeBack(saleId: string, kind: 'void' | 'return', minutesAgo: number, returned: number, product = P): Promise<string> {
  const id = nextId();
  if (kind === 'void') {
    await admin.query(
      `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, voided_at, source_system, external_id, payload_hash, created_by)
       VALUES ($1, $2, $3, $4, $5, 'pos', $6, repeat('0', 64), $7)`,
      [id, saleId, TENANT_A, STORE_A_X, ago(minutesAgo), id, COUNTER],
    );
    return id;
  }
  await admin.query(
    `INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, returned_at, business_date, currency_code, return_total,
                               source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, $4, 1, $5, current_date, 'EGP', 0, 'pos', $6, repeat('0', 64), $7)`,
    [id, saleId, TENANT_A, STORE_A_X, ago(minutesAgo), id, COUNTER],
  );
  await admin.query(
    `INSERT INTO sale_return_lines (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     SELECT $1, $2, id, $3, $4, $6, 0, $6 FROM sale_lines WHERE sale_id = $5 AND tenant_product_ref = $7`,
    [nextId(), id, TENANT_A, STORE_A_X, saleId, returned, product],
  );
  return id;
}

/** The refund of a deferred return is paid out in full: ERPNext gets the return from then on. */
async function payOut(returnId: string, minutesAgo: number): Promise<void> {
  await admin.query(
    `INSERT INTO sale_return_tenders (return_id, tenant_id, store_id, ordinal, method, amount, allocation_ref)
     VALUES ($1, $2, $3, 0, 'cash', 1, gen_random_uuid())`,
    [returnId, TENANT_A, STORE_A_X],
  );
  await admin.query(
    `INSERT INTO refund_executions (execution_ref, return_id, allocation_id, sale_id, tenant_id, store_id, allocation_ref, amount, outcome,
                                    evidence_method, paid_at, shift_ref, source_system, external_id, payload_hash, created_by, settles_return, recorded_at)
     SELECT gen_random_uuid(), r.id, a.id, r.sale_id, r.tenant_id, r.store_id, a.allocation_ref, 1, 'settled',
            'drawer', $2, gen_random_uuid(), 'pos', gen_random_uuid()::text, repeat('0', 64), r.created_by, true, $2
       FROM sale_returns r JOIN sale_return_tenders a ON a.return_id = r.id WHERE r.id = $1`,
    [returnId, ago(minutesAgo)],
  );
}

/** The till's latest report: `clockFastBy` minutes ahead of the server. */
async function tillReports(minutesAgo = 0, clockFastBy: number | null = 0): Promise<void> {
  await admin.query(
    `UPDATE device_health SET last_seen_at = $2, source_clock_at = $3 WHERE device_id = $1`,
    [TILL, ago(minutesAgo), clockFastBy === null ? null : ago(minutesAgo - clockFastBy)],
  );
}

async function openAndCut(products: string[] = [P]): Promise<string> {
  const id = (await service.createSession(as(COUNTER), STORE_A_X, products, null)).id;
  await service.takeCut(as(COUNTER), STORE_A_X, id);
  await admin.query(`UPDATE count_sessions SET cut_at = $2 WHERE id = $1`, [id, ago(CUT)]);
  return id;
}

async function count(sessionId: string, quantity: string, product = P, minutesAgo = COUNT): Promise<void> {
  await service.recordObservations(as(COUNTER), STORE_A_X, sessionId, [
    { productId: product, locationId: primaryLocation, inventoryStatus: 'sellable', countedQuantity: quantity, stockingUnit: 'each' },
  ]);
  await admin.query(
    `UPDATE count_observations SET counted_at = $2 WHERE session_id = $1 AND seq = (SELECT max(seq) FROM count_observations WHERE session_id = $1)`,
    [sessionId, ago(minutesAgo)],
  );
}

const submit = (id: string) => service.submit(as(COUNTER), STORE_A_X, id);
const lineOf = async (id: string, product = P): Promise<VarianceLineBody> =>
  (await service.listVarianceLines(as(COUNTER), STORE_A_X, id, null, null, 50)).items.find((l) => l.productId === product)!;

async function approve(id: string) {
  const lines = (await service.listVarianceLines(as(COUNTER), STORE_A_X, id, null, null, 50)).items;
  const acks = lines.filter((l) => l.acknowledgementRequired).map((l) => ({ productId: l.productId, lineVersion: l.lineVersion, note: null }));
  return service.approve(as(APPROVER), STORE_A_X, id, acks);
}

const onHand = async (product = P): Promise<number> =>
  Number((await admin.query(`SELECT COALESCE(sum(quantity), 0) AS q FROM stock_movements WHERE store_id = $1 AND tenant_product_ref = $2`, [STORE_A_X, product])).rows[0].q);

const erpQuantities = async (id: string): Promise<number[]> =>
  (
    await admin.query(
      `SELECT l.counted_quantity AS q FROM count_posting_lines l JOIN erpnext_posting_status s ON s.id = l.intent_id WHERE s.count_session_id = $1`,
      [id],
    )
  ).rows.map((r) => Number(r.q));

const findings = async (id: string) => (await service.listLateEventFindings(as(COUNTER), STORE_A_X, id, null, 50)).items;

async function clean(): Promise<void> {
  await admin.query(`DELETE FROM count_posting_lines`);
  await admin.query(`DELETE FROM inventory_effect_integration WHERE effect_id IN (SELECT id FROM stock_movements WHERE store_id = $1)`, [STORE_A_X]);
  await admin.query(`DELETE FROM erpnext_posting_status WHERE store_id = $1`, [STORE_A_X]);
  for (const t of ['count_late_event_findings', 'count_observations', 'count_session_expected', 'count_session_lines', 'count_sessions']) {
    await admin.query(`DELETE FROM ${t}`);
  }
  await admin.query(`DELETE FROM stock_movements WHERE store_id = $1`, [STORE_A_X]);
  for (const t of ['refund_executions', 'sale_return_tenders', 'sale_return_lines', 'sale_returns', 'sale_voids']) {
    await admin.query(`DELETE FROM ${t} WHERE store_id = $1`, [STORE_A_X]);
  }
  await admin.query(`DELETE FROM sale_lines WHERE store_id = $1`, [STORE_A_X]);
  await admin.query(`DELETE FROM sales WHERE store_id = $1`, [STORE_A_X]);
}

beforeAll(async () => {
  env = await startPgEnvOrSkip('RTV-37 counting during sales');
  if (env === null) return;
  admin = new Pool({ connectionString: env.adminUri });
  await seedCatalogIsolationFixture(env);
  await reportSiteZone(env.admin, TENANT_A, ACTOR_A, 'UTC');
  await admin.query(
    `INSERT INTO users (id, email, password_hash) VALUES ($1, 'cd-counter@fixture.invalid', NULL), ($2, 'cd-approver@fixture.invalid', NULL)
     ON CONFLICT DO NOTHING`,
    [COUNTER, APPROVER],
  );
  primaryLocation = (await admin.query(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X])).rows[0].id;
  for (const p of [P, OTHER]) {
    await admin.query(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, $4, 'confirmed', 'manual', $3, now()) ON CONFLICT DO NOTHING`,
      [TENANT_A, p, COUNTER, `ITEM-${p}`],
    );
  }
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'Stores - CD') ON CONFLICT DO NOTHING`,
    [TENANT_A, STORE_A_X],
  );
  await admin.query(
    `INSERT INTO tenant_inventory_settings (tenant_id, count_sessions_enabled, updated_by) VALUES ($1, true, $2)
     ON CONFLICT (tenant_id) DO UPDATE SET count_sessions_enabled = true`,
    [TENANT_A, COUNTER],
  );
  await admin.query(`INSERT INTO devices (id, tenant_id, store_id, token_hash) VALUES ($1, $2, $3, decode(repeat('37', 32), 'hex'))`, [TILL, TENANT_A, STORE_A_X]);
  await admin.query(
    `INSERT INTO device_health (device_id, tenant_id, last_seen_at, source_clock_at, sale_queue_pending, sale_queue_dead_letter, sale_queue_held,
                                void_queue_pending, void_queue_held, return_queue_pending, return_queue_held, device_seq_floor, device_seq_last_issued)
     VALUES ($1, $2, now(), now(), 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
    [TILL, TENANT_A],
  );
  const memberships = { findRoleCodeForUserInTenant: async () => 'owner' } as unknown as MembershipRepository;
  service = new CountSessionsService(env.app as unknown as Pool, memberships, inventoryOpenQuarantine, inventoryCountSales, inventoryStoreDirectory);
  posting = new ErpnextPostingService(env.app as unknown as Pool);
}, 240_000);

afterAll(async () => {
  if (admin) await admin.end().catch(() => undefined);
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (skipped()) return;
  await clean();
  await admin.query(`DELETE FROM erp_stock_import_runs WHERE store_id = $1`, [STORE_A_X]);
  await importRun(1);
  await tillReports();
  await movement({ quantity: '10', at: new Date('2026-01-01T00:00:00Z') });
});

/** A completed import run that started `startedAgo` minutes ago and leaves out rows younger than `settleSeconds`. */
async function importRun(startedAgo: number, settleSeconds = 0): Promise<void> {
  await admin.query(
    `INSERT INTO erp_stock_import_runs
       (id, tenant_id, store_id, warehouse_map_id, erpnext_warehouse_ref, status, settle_seconds, overlap_seconds, started_at, ended_at)
     SELECT gen_random_uuid(), tenant_id, store_id, id, erpnext_warehouse_ref, 'completed', $2, 0, $3, now()
       FROM erpnext_warehouse_map WHERE store_id = $1 AND purpose = 'stock' AND retired_at IS NULL`,
    [STORE_A_X, settleSeconds, ago(startedAgo)],
  );
}

describe('the tills and the import are proven at submit, not at the cut', () => {
  it('takes the cut with a live till that last reported before it, and submits once it reported after the last count', async () => {
    if (skipped()) return;
    await tillReports(1);
    const id = await openAndCut();
    await tillReports(COUNT);
    await count(id, '10');
    const refused = await submit(id).catch((e: { getResponse(): unknown }) => e.getResponse());
    expect(refused).toMatchObject({ code: 'count_cut_barrier_not_met', details: { devices: [{ deviceId: TILL, reason: 'stale_heartbeat' }] } });
    await tillReports(0);
    expect((await submit(id)).state).toBe('submitted');
  });

  it('does not trust an import run that ended after the last count but left out the rows of its settle window', async () => {
    if (skipped()) return;
    await admin.query(`DELETE FROM erp_stock_import_runs WHERE store_id = $1`, [STORE_A_X]);
    await importRun(5, 600); // read rows created up to 15 minutes ago; the count is 10 minutes old
    const id = await openAndCut();
    await count(id, '10');
    const refused = await submit(id).catch((e: { getResponse(): unknown }) => e.getResponse());
    expect(refused).toMatchObject({ details: { warehouses: [{ reason: 'import_not_past_cut' }] } });
    await importRun(1, 60);
    expect((await submit(id)).state).toBe('submitted');
  });

  it('refuses a count before the cut, and does not use one saved before it by the earlier version', async () => {
    if (skipped()) return;
    const id = (await service.createSession(as(COUNTER), STORE_A_X, [P], null)).id;
    expect(await code(count(id, '10'))).toBe('count_session_not_in_state');
    await service.cancel(as(COUNTER), STORE_A_X, id, 'x');
    const old = await openAndCut();
    await count(old, '10', P, CUT + 5);
    expect(await code(submit(old))).toBe('BadRequestException');
  });
});

describe('a sale between the cut and the count', () => {
  it('is expected, so nothing is written off twice', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await sale({ occurred: 20 });
    await count(id, '8');
    await submit(id);
    expect(await lineOf(id)).toMatchObject({ expectedQuantity: '8.0000', varianceQuantity: '0.0000', refusal: null });
    await approve(id);
    expect(await onHand()).toBe(8);
  });

  it('corrects only the real difference and sends ERPNext the quantity as of the cut', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await sale({ occurred: 20 });
    await count(id, '7');
    await submit(id);
    await approve(id);
    expect(await onHand()).toBe(7);
    // The count posts at the cut and ERPNext takes the sale of 2 off after it: 9 - 2 = 7.
    expect(await erpQuantities(id)).toEqual([9]);
    expect(await findings(id)).toHaveLength(0);
  });

  it('that was made before the cut but reached Backend-Core after it is expected too, and ERPNext takes it off before the count', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await sale({ occurred: CUT + 5, received: 20 });
    await count(id, '7');
    await submit(id);
    await approve(id);
    expect(await onHand()).toBe(7);
    expect(await erpQuantities(id)).toEqual([7]);
  });
});

describe('two places counted at different times', () => {
  it('a sale between the two counts is uncertain; one before both is expected at the primary location', async () => {
    if (skipped()) return;
    const damaged = async (id: string, minutesAgo: number): Promise<void> => {
      await service.recordObservations(as(COUNTER), STORE_A_X, id, [
        { productId: P, locationId: primaryLocation, inventoryStatus: 'damaged', countedQuantity: '1', stockingUnit: 'each' },
      ]);
      await admin.query(`UPDATE count_observations SET counted_at = $2 WHERE session_id = $1 AND inventory_status = 'damaged'`, [id, ago(minutesAgo)]);
    };
    const id = await openAndCut();
    await damaged(id, 15);
    await sale({ occurred: 20 });
    await count(id, '8');
    await submit(id);
    expect(await lineOf(id)).toMatchObject({ expectedQuantity: '8.0000', countedQuantity: '9.0000', refusal: null });
    await service.requestRecount(as(APPROVER), STORE_A_X, id, [P], 'again');
    await damaged(id, 15);
    await sale({ occurred: 12 });
    await count(id, '6');
    await submit(id);
    expect((await lineOf(id)).refusal?.code).toBe('count_line_movement_unclear');
  });
});

describe('a sale after the count', () => {
  it('is not expected', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '9');
    await sale({ occurred: 5 });
    await submit(id);
    expect(await lineOf(id)).toMatchObject({ expectedQuantity: '10.0000', varianceQuantity: '-1.0000', refusal: null });
    await approve(id);
    expect(await onHand()).toBe(7); // 9 counted, 2 sold afterwards
    expect(await erpQuantities(id)).toEqual([9]);
    expect(await findings(id)).toHaveLength(0);
  });
});

describe('an uncertain order skips the product', () => {
  const unclear = { code: 'count_line_movement_unclear' };

  it.each<[string, () => Promise<unknown>]>([
    ['a sale received a minute before the count', () => sale({ occurred: COUNT + 1 })],
    ['a sale paid before the count that arrived after it', () => sale({ occurred: COUNT + 1, received: 5 })],
    ['a sale finished after the count but paid before it', () => sale({ occurred: 5, paid: COUNT + 2 })],
    ['a later sale with no payment time', () => sale({ occurred: 5, paid: null })],
    ['a captured sale the worker has not processed', () => sale({ occurred: 20, processed: false })],
    ['a processed sale that wrote no stock movement (ERPNext still takes it off)', () => sale({ occurred: 20, recorded: false })],
    ['a void of a sale made before the cut', () => movement({ quantity: '2', at: ago(20), eventType: 'sale_void' })],
    ['a return that wrote no stock movement', () => reversal('return')],
    ['a void that wrote no stock movement', () => reversal('void')],
    ['a receipt from ERPNext', () => movement({ quantity: '5', at: ago(20) })],
  ])('%s', async (_name, happens) => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await happens();
    await submit(id);
    expect((await lineOf(id)).refusal).toMatchObject(unclear);
  });

  it('a later sale whose till clock is ten minutes fast', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await sale({ occurred: 5 });
    await tillReports(0, 10);
    await submit(id);
    expect((await lineOf(id)).refusal).toMatchObject(unclear);
  });

  it('a sale counted at the cut that a fast till stamped after it', async () => {
    if (skipped()) return;
    await sale({ occurred: CUT - 5, received: CUT + 5 });
    const id = await openAndCut();
    await count(id, '7');
    await submit(id);
    expect((await lineOf(id)).refusal).toMatchObject(unclear);
  });

  it('writes nothing, does not hold the session, and leaves the product free to be counted again', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await sale({ occurred: COUNT + 1 });
    await count(id, '7');
    await submit(id);
    expect((await approve(id)).state).toBe('confirmed');
    expect(await onHand()).toBe(8);
    expect(await erpQuantities(id)).toEqual([]);
    expect((await lineOf(id)).refusal).toMatchObject(unclear);
    expect(await code(service.createSession(as(COUNTER), STORE_A_X, [P], null))).toBe('ok');
  });

  it('lets the rest of the session post and confirm, and keeps those products locked until then', async () => {
    if (skipped()) return;
    await movement({ product: OTHER, quantity: '4', at: new Date('2026-01-01T00:00:00Z') });
    const id = await openAndCut([P, OTHER]);
    await sale({ occurred: COUNT + 1 });
    await count(id, '7');
    await count(id, '3', OTHER);
    await submit(id);
    expect((await approve(id)).state).toBe('posting');
    expect(await onHand(OTHER)).toBe(3);
    expect(await code(service.createSession(as(COUNTER), STORE_A_X, [OTHER], null))).toBe('count_scope_in_use');
    const chunk = (await admin.query(`SELECT id FROM erpnext_posting_status WHERE count_session_id = $1`, [id])).rows[0].id as string;
    await posting.ackOutcome({
      tenantId: TENANT_A,
      workItemRef: chunk,
      outcome: 'posted',
      documentRef: { doctype: 'Stock Reconciliation', name: 'MAT-RECO-37' },
      lines: [{ lineSeq: 1, result: 'adjusted', verifiedQtyAfter: '3.0000', refusal: null }],
    } as never);
    expect((await service.getSession(as(COUNTER), STORE_A_X, id)).state).toBe('confirmed');
  });

  it('a line of quantity 0 skips nothing', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await sale({ occurred: 20, recorded: false, lineQuantity: 0 });
    await count(id, '10');
    await submit(id);
    expect((await lineOf(id)).refusal).toBeNull();
  });

  it('a recount of the product clears the skip', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await sale({ occurred: COUNT + 1 });
    await count(id, '8');
    await submit(id);
    await service.requestRecount(as(APPROVER), STORE_A_X, id, [P], 'sold while counting');
    await count(id, '8', P, 3);
    await submit(id);
    expect(await lineOf(id)).toMatchObject({ expectedQuantity: '8.0000', varianceQuantity: '0.0000', refusal: null });
  });
});

describe('what arrives after submit', () => {
  it('before approval: a sale paid before the count skips the line; a newer sale does not', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '8');
    await submit(id);
    await sale({ occurred: 1 });
    expect((await lineOf(id)).refusal).toBeNull();
    await sale({ occurred: 1, paid: 20 });
    expect((await lineOf(id)).refusal?.code).toBe('count_line_movement_unclear');
    await approve(id);
    expect(await onHand()).toBe(6); // 10 - 2 - 2: the count wrote nothing
    expect(await findings(id)).toHaveLength(0);
  });

  it.each([
    ['not processed yet', { processed: false }],
    ['processed without a movement', { recorded: false }],
    ['waiting for the batch of another line', { unresolved: true }],
  ])('before approval: a sale paid before the count and %s skips the line', async (_name, state) => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await submit(id);
    await sale({ occurred: 1, ...state }); // an ordinary new sale changes nothing
    expect((await lineOf(id)).refusal).toBeNull();
    await sale({ occurred: 1, paid: 20, ...state });
    expect((await lineOf(id)).refusal?.code).toBe('count_line_movement_unclear');
    expect((await approve(id)).state).toBe('confirmed');
    expect(await erpQuantities(id)).toEqual([]);
  });

  it.each(['void', 'return'] as const)('before approval: a %s made after submit skips nothing', async (kind) => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await submit(id);
    await reversal(kind, 0);
    expect((await lineOf(id)).refusal).toBeNull();
  });

  it.each([
    ['the same clock', true, 5],
    ['the same clock', false, 5],
    ['a corrected clock', true, 0],
    ['a corrected clock', false, 0],
    ['no clock', true, null],
    ['no clock', false, null],
  ])('before approval: a late sale from a fast till stays skipped when the till next reports %s (recorded: %s)', async (_name, recorded, next) => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await submit(id);
    // Paid a minute before the count by a till five minutes fast.
    await sale({ occurred: COUNT - 4, received: 1, recorded });
    await tillReports(0, 5);
    expect((await lineOf(id)).refusal?.code).toBe('count_line_movement_unclear');
    await tillReports(-60, next);
    expect((await lineOf(id)).refusal?.code).toBe('count_line_movement_unclear');
    expect((await approve(id)).state).toBe('confirmed');
    expect(await erpQuantities(id)).toEqual([]);
  });

  it.each([
    ['recorded', {}],
    ['not processed yet', { processed: false }],
  ])('before approval: a new sale that a slow till stamps before the cut, %s, skips the line (RTV-57)', async (_name, state) => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await submit(id);
    // Made now by a till 45 minutes slow: new for Retail, but ERPNext books it before the count, which would absorb it.
    await sale({ occurred: 45, received: 0, ...state });
    await tillReports(0, -45);
    expect((await lineOf(id)).refusal?.code).toBe('count_line_movement_unclear');
    expect((await approve(id)).state).toBe('confirmed');
    expect(await erpQuantities(id)).toEqual([]);
  });

  it('before approval: a new sale that a slow till stamps after the cut skips nothing (RTV-57)', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await submit(id);
    // Stamped before the count but after the cut: ERPNext takes it off after the count, as Retail does.
    await sale({ occurred: 25, received: 0 });
    await tillReports(0, -25);
    expect((await lineOf(id)).refusal).toBeNull();
  });

  it('after approval: such a sale is no finding, and the ERPNext figure to expect is lower than the count (RTV-57)', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '7');
    await submit(id);
    await approve(id);
    await sale({ occurred: 45, received: 0 });
    await tillReports(0, -45);
    // Retail is right, so nothing may offer to correct it. ERPNext keeps the counted 7: reconciliation shows 5 against 7.
    expect(await findings(id)).toHaveLength(0);
    expect(await onHand()).toBe(5);
    expect(await erpQuantities(id)).toEqual([7]);
  });

  it('after approval: a sale made between the cut and the count is a finding; a newer sale is not; the line does not change', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '8');
    await submit(id);
    await approve(id);
    const approved = await lineOf(id);
    await sale({ occurred: 1 });
    expect(await findings(id)).toHaveLength(0);
    await sale({ occurred: 20, received: 1 });
    expect(await findings(id)).toMatchObject([{ assessment: 'understated', quantity: '2.0000' }]);
    expect((await service.getSession(as(COUNTER), STORE_A_X, id)).state).toBe('needs_attention');
    await tillReports(0, null);
    expect(await lineOf(id)).toEqual(approved);
  });

  it('after approval: a till clock that goes wrong later turns no normal sale into a finding', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '8');
    await submit(id);
    await approve(id);
    await sale({ occurred: 1 });
    await tillReports(0, 60);
    expect(await findings(id)).toHaveLength(0);
    expect((await service.getSession(as(COUNTER), STORE_A_X, id)).state).toBe('posting');
  });

  it('a sale uploaded while the submit runs, not processed yet, skips the product', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '8');
    // The till hands its last sale over after the lines were first read, and only then reports itself empty.
    const racing = new CountSessionsService(
      env!.app as unknown as Pool,
      { findRoleCodeForUserInTenant: async () => 'owner' } as unknown as MembershipRepository,
      {
        devicesWithOpenItems: async (client, tenantId, storeId) => {
          await sale({ occurred: 20, received: 0, processed: false });
          return inventoryOpenQuarantine.devicesWithOpenItems(client, tenantId, storeId);
        },
        mayHoldProductSince: inventoryOpenQuarantine.mayHoldProductSince,
      },
      inventoryCountSales,
      inventoryStoreDirectory,
    );
    await racing.submit(as(COUNTER), STORE_A_X, id);
    expect((await lineOf(id)).refusal?.code).toBe('count_line_movement_unclear');
  });

  it('a session submitted under the earlier rules cannot be approved without a recount', async () => {
    if (skipped()) return;
    const id = await openAndCut();
    await count(id, '8');
    await submit(id);
    await admin.query(`UPDATE count_sessions SET submit_snapshot = NULL WHERE id = $1`, [id]);
    expect(await code(service.approve(as(APPROVER), STORE_A_X, id, []))).toBe('count_session_not_in_state');
    expect((await service.requestRecount(as(APPROVER), STORE_A_X, id, [P], 'again')).state).toBe('cut_taken');
  });
});

describe('a late sale, and what puts it right (RTV-43)', () => {
  const LATE = { occurred: 20, received: 1 } as const;
  const DOC = { doctype: 'Stock Reconciliation', name: 'MAT-RECO-2026-00043' };

  async function approvedCount(quantity = '8'): Promise<string> {
    const id = await openAndCut();
    await count(id, quantity);
    await submit(id);
    await approve(id);
    return id;
  }

  /** ERPNext answers the count's only line. */
  async function answer(sessionId: string, result: 'adjusted' | 'verified_noop' | 'rejected'): Promise<void> {
    const chunk = (await admin.query(`SELECT id FROM erpnext_posting_status WHERE count_session_id = $1`, [sessionId])).rows[0].id;
    const refusal = result === 'rejected' ? { code: 'uom_mismatch', message: 'unit' } : null;
    await posting.ackOutcome({
      tenantId: TENANT_A, workItemRef: chunk, outcome: result === 'verified_noop' ? result : 'posted',
      ...(result === 'verified_noop' ? {} : { documentRef: DOC }),
      lines: [{ lineSeq: 1, result, verifiedQtyAfter: refusal ? null : '8.0000', refusal }],
    } as never);
  }

  /** A whole new count, now, that ERPNext answers. */
  async function countAgain(quantity: string, result: 'adjusted' | 'verified_noop' | 'rejected'): Promise<string> {
    const id = (await service.createSession(as(COUNTER), STORE_A_X, [P], null)).id;
    await service.takeCut(as(COUNTER), STORE_A_X, id);
    await count(id, quantity, P, 0);
    await tillReports(-2); // the report must come a minute after the count
    await importRun(0);
    await submit(id);
    await approve(id);
    if ((await erpQuantities(id)).length > 0) await answer(id, result);
    return id;
  }

  /** The sale's own ERPNext work item. */
  async function salePosting(saleId: string, status: 'pending' | 'posted' | 'permanently_rejected', postedAt: Date | null = null): Promise<void> {
    await admin.query(
      `INSERT INTO erpnext_posting_status (tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status, document_ref, posted_at, rejection_category)
       VALUES ($1, $2, $3::uuid, 'sale_post', $3::uuid, 'pos', $3::uuid::text, repeat('0', 64), $4, $5, $6, $7)`,
      [TENANT_A, STORE_A_X, saleId, status, status === 'posted' ? '{"doctype":"Sales Invoice","name":"SINV-1"}' : null, postedAt, status === 'permanently_rejected' ? 'other' : null],
    );
  }

  /** The own ERPNext work item of a void or return. */
  async function reversalPosting(reversalId: string, saleId: string, status: 'pending' | 'posted'): Promise<void> {
    await admin.query(
      `INSERT INTO erpnext_posting_status (tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status, document_ref, posted_at)
       VALUES ($1, $2, $3::uuid, 'reversal', $4::uuid, 'pos', $4::uuid::text, repeat('0', 64), $5, $6, $7)`,
      [TENANT_A, STORE_A_X, saleId, reversalId, status, status === 'posted' ? '{"doctype":"Sales Invoice","name":"SINV-2"}' : null, status === 'posted' ? ago(1) : null],
    );
  }

  const settledBy = async (id: string) => (await findings(id)).map((f) => f.settledBySessionId);

  it('a processed late sale with no stock movement is recorded once, by its sale line', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    const saleId = await sale({ ...LATE, recorded: false });
    const found = await findings(id);
    expect(found).toMatchObject([
      { productId: P, assessment: 'understated', quantity: '2.0000', oversellRisk: false, settledBySessionId: null, compensation: null,
        linkedEvent: { eventType: 'sale', reference: saleId, sourceSystem: 'pos', externalId: saleId, effectId: null } },
    ]);
    expect(await findings(id)).toEqual(found);
    expect((await service.getSession(as(COUNTER), STORE_A_X, id)).state).toBe('needs_attention');
  });

  it('nothing is recorded while the sale can still write a movement, nor for a sale made after the count', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    const waiting = await sale({ ...LATE, processed: false });
    await sale({ ...LATE, unresolved: true });
    await sale({ occurred: 1, recorded: false });
    expect(await findings(id)).toEqual([]);
    await admin.query(`UPDATE sales SET processed_at = now() WHERE id = $1`, [waiting]);
    const line = (await admin.query(`SELECT id FROM sale_lines WHERE sale_id = $1`, [waiting])).rows[0].id as string;
    const effectId = await movement({ quantity: '-2', at: ago(20), receivedAt: ago(1), saleId: waiting, saleLineId: line });
    expect((await findings(id)).map((f) => f.linkedEvent.effectId)).toEqual([effectId]);
  });

  it('a void after the count is not a late sale', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await reversal('void', 1);
    expect(await findings(id)).toEqual([]);
  });

  it('a quantity finer than a stock quantity is rounded up, never to zero', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await sale({ ...LATE, recorded: false, lineQuantity: 0.000001 });
    expect(await findings(id)).toMatchObject([{ quantity: '0.0001' }]);
  });

  it('cannot be compensated: there is no stock movement to give back', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await sale({ ...LATE, recorded: false });
    const memberships = { findRoleCodeForUserInTenant: async () => 'owner' } as unknown as MembershipRepository;
    const compensation = new CountLateCompensationService(env!.app as unknown as Pool, memberships);
    const finding = (await findings(id))[0]!;
    expect(await code(compensation.resolve(as(APPROVER), STORE_A_X, id, finding.id, 'reason'))).toBe('compensation_link_invalid');
  });

  it('the next count sends the product even when it agrees with Retail Tower, and settles the finding', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    await sale({ ...LATE, recorded: false });
    expect(await settledBy(id)).toEqual([null]);
    const next = await countAgain('8', 'adjusted');
    expect(await erpQuantities(next)).toEqual([8]);
    expect(await settledBy(id)).toEqual([next]);
    expect(await erpQuantities(await countAgain('8', 'adjusted'))).toEqual([]);
  });

  it.each([
    ['is not known yet', null, null, false],
    ['waits', 'pending', null, false],
    ['was booked before the answer', 'posted', 5, true],
    ['was booked after the answer', 'posted', -5, false],
    ['was refused for good', 'permanently_rejected', null, true],
  ] as const)('"no change" while the sale\'s own document %s', async (_name, status, postedAgo, settled) => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    const saleId = await sale({ ...LATE, recorded: false });
    if (status !== null) await salePosting(saleId, status, postedAgo === null ? null : ago(postedAgo));
    const next = await countAgain('8', 'verified_noop');
    expect(await settledBy(id)).toEqual([settled ? next : null]);
    expect(await erpQuantities(await countAgain('8', 'adjusted'))).toEqual(settled ? [] : [8]);
  });

  it('"no change" while another sale without a movement waits for ERPNext settles nothing', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    await salePosting(await sale({ ...LATE, recorded: false }), 'posted', ago(1));
    const other = await sale({ occurred: 2, recorded: false });
    await salePosting(other, 'pending');
    const next = await countAgain('8', 'verified_noop');
    expect(await settledBy(id)).toEqual([null]);
    await admin.query(`UPDATE erpnext_posting_status SET status = 'permanently_rejected', rejection_category = 'other' WHERE sale_id = $1`, [other]);
    expect(await settledBy(id)).toEqual([next]);
  });

  it.each([
    ['waits', 'pending', false],
    ['was booked before the answer', 'posted', true],
    ['has no work item yet', null, false],
  ] as const)('"no change" while the void of the late sale %s', async (_name, status, settled) => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    const saleId = await sale({ ...LATE, recorded: false });
    await salePosting(saleId, 'posted', ago(1));
    const voided = await takeBack(saleId, 'void', 1, 0);
    if (status !== null) await reversalPosting(voided, saleId, status);
    const next = await countAgain('8', 'verified_noop');
    expect(await settledBy(id)).toEqual([settled ? next : null]);
  });

  it.each([
    ['from before the approved count', true, CUT + 5],
    ['of a sale that never got a work item itself', false, 5],
  ] as const)('"no change": a void without a work item %s holds nothing open', async (_name, salePosted, minutesAgo) => {
    if (skipped()) return;
    const old = await sale({ occurred: 24 * 60, recorded: false });
    if (salePosted) await salePosting(old, 'posted', ago(23 * 60));
    await takeBack(old, 'void', CUT + 5, 0);
    const id = await approvedCount();
    if (minutesAgo < CUT) await admin.query(`UPDATE sale_voids SET voided_at = $2 WHERE sale_id = $1`, [old, ago(minutesAgo)]);
    await answer(id, 'adjusted');
    await salePosting(await sale({ ...LATE, recorded: false }), 'posted', ago(1));
    const next = await countAgain('8', 'verified_noop');
    expect(await settledBy(id)).toEqual([next]);
  });

  it.each([
    ['whose refund is not paid out yet holds nothing open: ERPNext gets it only then', true, true],
    ['without a work item yet settles nothing', false, false],
  ] as const)('"no change": a return %s', async (_name, deferred, settled) => {
    if (skipped()) return;
    const old = await sale({ occurred: 24 * 60, recorded: false });
    await salePosting(old, 'posted', ago(23 * 60));
    const id = await approvedCount();
    await answer(id, 'adjusted');
    await salePosting(await sale({ ...LATE, recorded: false }), 'posted', ago(1));
    const returned = await takeBack(old, 'return', 5, 1);
    await admin.query(`UPDATE sale_returns SET posting_deferred = $2 WHERE id = $1`, [returned, deferred]);
    const next = await countAgain('8', 'verified_noop');
    expect(await settledBy(id)).toEqual([settled ? next : null]);
    // Paid out after all: ERPNext will book it, after its answer.
    await reversalPosting(returned, old, 'pending');
    expect(await settledBy(id)).toEqual([null]);
  });

  it('"no change": a return from before the approved count whose refund was paid out after it settles nothing', async () => {
    if (skipped()) return;
    const old = await sale({ occurred: 24 * 60, recorded: false });
    await salePosting(old, 'posted', ago(23 * 60));
    const returned = await takeBack(old, 'return', CUT + 5, 1);
    await admin.query(`UPDATE sale_returns SET posting_deferred = true WHERE id = $1`, [returned]);
    const id = await approvedCount();
    await answer(id, 'adjusted');
    await salePosting(await sale({ ...LATE, recorded: false }), 'posted', ago(1));
    const next = await countAgain('8', 'verified_noop');
    expect(await settledBy(id)).toEqual([next]);
    await payOut(returned, 1);
    expect(await settledBy(id)).toEqual([null]);
    // Paid out before the approved count instead: it had its chance to be booked by then.
    await admin.query(`UPDATE refund_executions SET recorded_at = $2 WHERE return_id = $1`, [returned, ago(CUT + 2)]);
    expect(await settledBy(id)).toEqual([next]);
  });

  it('"no change" while a return of another product on the same sale waits settles the finding', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    const saleId = await sale({ ...LATE, recorded: false });
    await salePosting(saleId, 'posted', ago(1));
    await admin.query(
      `INSERT INTO sale_lines (id, tenant_id, store_id, sale_id, tenant_product_ref, line_name, quantity, unit, unit_price, line_amount, currency_code)
       VALUES ($1, $2, $3, $4, $5, 'x', 1, 'each', 0, 0, 'EGP')`,
      [nextId(), TENANT_A, STORE_A_X, saleId, OTHER],
    );
    await reversalPosting(await takeBack(saleId, 'return', 1, 1, OTHER), saleId, 'pending');
    const next = await countAgain('8', 'verified_noop');
    expect(await settledBy(id)).toEqual([next]);
  });

  it('counts made before the sale arrived settle nothing', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    await countAgain('7', 'adjusted');
    await sale({ ...LATE, received: 0, recorded: false });
    expect(await settledBy(id)).toEqual([null]);
  });

  it('a movement that arrived between the next cut and its submit is known to that count', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    const next = (await service.createSession(as(COUNTER), STORE_A_X, [P], null)).id;
    await service.takeCut(as(COUNTER), STORE_A_X, next);
    await admin.query(`UPDATE count_sessions SET cut_at = $2 WHERE id = $1`, [next, ago(8)]);
    await sale({ occurred: 20, received: 6 });
    await count(next, '6', P, 3);
    await tillReports(0);
    await importRun(0);
    await submit(next);
    expect((await lineOf(next)).refusal).toBeNull();
    await approve(next);
    await answer(next, 'adjusted');
    expect(await settledBy(id)).toEqual([next]);
  });

  it('a sale received before the cut and processed after the approval is recorded', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    const late = await sale({ occurred: CUT + 5, received: 0, processed: false });
    await admin.query(`UPDATE sales SET received_at = $2, processed_at = now() WHERE id = $1`, [late, ago(CUT + 4)]);
    expect((await findings(id)).map((f) => f.linkedEvent.reference)).toEqual([late]);
  });

  it.each([
    ['voided before the count', 'void', 15, []],
    ['voided after the count', 'void', 1, ['2.0000']],
    ['one of two returned before the count', 'return', 15, ['1.0000']],
  ] as const)('a late sale %s', async (_name, kind, minutesAgo, expected) => {
    if (skipped()) return;
    const id = await approvedCount();
    await takeBack(await sale({ ...LATE, recorded: false }), kind, minutesAgo, 1);
    expect((await findings(id)).map((f) => f.quantity)).toEqual(expected);
  });

  it.each([
    [0.333333, 0.333333, []],
    [1.000005, 1, ['0.0001']],
    [2.5, 0.500001, ['2.0000']],
  ])('a late sale of %d with %d returned before the count: only what is left is rounded', async (sold, returned, expected) => {
    if (skipped()) return;
    const id = await approvedCount();
    await takeBack(await sale({ ...LATE, recorded: false, lineQuantity: sold }), 'return', 15, returned);
    expect((await findings(id)).map((f) => f.quantity)).toEqual(expected);
  });

  it('reads write a recorded finding once', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await sale({ ...LATE, recorded: false });
    await findings(id);
    const scan = async () => {
      const c = await admin.connect();
      try {
        return (await scanLateEvents(c, inventoryCountSales, (await loadSession(c, STORE_A_X, id, false))!)).inserted;
      } finally {
        c.release();
      }
    };
    expect(await scan()).toBe(0);
  });

  it('a late sale dated after the cut: a later count puts both systems right', async () => {
    if (skipped()) return;
    const id = await approvedCount();
    await answer(id, 'adjusted');
    await sale(LATE);
    expect(await settledBy(id)).toEqual([null]);
    expect(await onHand()).toBe(6);
    const next = await countAgain('8', 'adjusted');
    expect([await onHand(), await erpQuantities(next), await settledBy(id)]).toEqual([8, [8], [next]]);
  });
});
