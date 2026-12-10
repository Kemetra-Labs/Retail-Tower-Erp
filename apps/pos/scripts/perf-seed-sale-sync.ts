/**
 * RT-1773 — offline perf harness for the till's audit_events and sale-sync scans
 * (Wave 0 baseline for PERF-POS-01 / PERF-POS-03, perf audit 2026-12-09).
 *
 * Stands up a REAL on-disk SQLite till database through the PRODUCTION seams
 * (openDatabase -> migration runner over `migrations/`), seeds a steady-state
 * sales history, then times the PRODUCTION read paths that run on the Electron
 * main thread and records SQLite's EXPLAIN QUERY PLAN for each statement:
 *
 *   finalize.scan         createFinalizeListener(...).runTickOnce()      every 200 ms
 *   audit-sync.list       bindAuditSyncStoreDb(...).listUnsynced(100)    audit drain
 *   selling-user.cte x1   createSellingUserIdResolver(...).resolve(1)    sale drain, new sale
 *   selling-user.cte x32  ... resolve(32 sales)                          sale drain, backlog
 *   sale-sync.eligible    stateRepo.eligible(scope, now)                 every 5 s
 *   status.readSyncStatus / countDiscountHeld / readOldestPendingAt /
 *   readOldestUnheldPendingAt   the 4 terminal-status aggregate reads
 *
 * No SQL is copied here. Each scenario calls the production function; a
 * recording wrapper around the DatabaseHandle captures the exact statement text
 * and bound parameters it prepares, and the harness runs EXPLAIN QUERY PLAN on
 * those. So the plans cannot drift from the code.
 *
 * NOT A CI GATE. Same posture as 009/010 perf bring-up: timing belongs to the
 * production better-sqlite3 binding on real hardware, never to a Vitest
 * assertion. Numbers are PRINTED; a human transcribes them into
 * `specs/011-sale-sync-capture-up/perf-bringup.md`. Verdicts are the owner's.
 *
 * SEED MODEL (state it with every number):
 *   --sales N          sales = sale_sync_outbox rows = sale_sync_state rows (minus
 *                      the pending tail, which has no state row yet)
 *   --events-per-sale E audit_events = N x E. Per sale, in order: tender.applied,
 *                      payment.settled, sale.finalized, sale.receipt.printed (E<=4;
 *                      payment.settled is always included).
 *   Steady state: every payment.settled row already has its sale (the finalize
 *   scan returns 0 rows). The newest PENDING_TAIL sales have no sync state and
 *   no audit_events_sync_state rows (never sent); the RETRY_TAIL before them are
 *   pending with a future retry; every DEAD_EVERY-th sale is dead-lettered; the
 *   rest are synced. The first HELD_SALES sales belong to an earlier pairing's
 *   terminal and were never sent (RT-221 held: no sync state, no audit sync row).
 *   Every DISCOUNT_EVERY-th sale has a line discount: manager-approved, except in
 *   the never-sent sales, where it has no role and no resolution row (held).
 *   The discount reads use the production SALE_DISCOUNT_CAPTURE_SUPPORTED.
 *
 * ABI NOTE: better-sqlite3 is rebuilt for Electron by postinstall. For a plain
 * Node run: `npm ci --ignore-scripts` then `npm rebuild better-sqlite3` (system
 * Node); afterwards `npx @electron/rebuild -f -w better-sqlite3` restores the
 * Electron build. Never rebuild through a node_modules junction to another
 * checkout.
 *
 * USAGE (from apps/pos):
 *   npx tsx scripts/perf-seed-sale-sync.ts --sales 10000  --samples 200 --warmup 20
 *   npx tsx scripts/perf-seed-sale-sync.ts --sales 100000 --samples 60  --warmup 5
 *   npx tsx scripts/perf-seed-sale-sync.ts --sales 365000 --samples 30  --warmup 3
 *
 * FLAGS:
 *   --sales N            sales to seed (default 10000)
 *   --events-per-sale E  audit rows per sale, 1..4 (default 4)
 *   --samples N          timed iterations per scenario (default 200)
 *   --warmup N           discarded warm-up iterations per scenario (default 20)
 *   --out PATH           on-disk db (default <os tmpdir>/rt-pos-perf-sale-sync.db); recreated
 */

import { existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import type { DatabaseHandle } from '../src/main/db/client.js';
import { openDatabase } from '../src/main/db/client.js';
import { bindMigrationsDb, readMigrationsFromDisk, runMigrations } from '../src/main/db/migrate.js';
import { bindAuditSyncStoreDb } from '../src/main/audit/audit-sync-store.js';
import { createFinalizeListener } from '../src/main/sales/finalize-listener.js';
import type { SaleRow } from '../src/main/sales/repositories/sales.repository.js';
import { createSellingUserIdResolver } from '../src/main/sales-sync/selling-user-id.js';
import { SALE_DISCOUNT_CAPTURE_SUPPORTED } from '../src/main/sales-sync/discount-hold.js';
import {
  createSaleSyncStateRepo,
  type DrainScope,
} from '../src/main/sales-sync/sale-sync-state-repo.js';

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

const TENANT = 'tenant-1';
const BRANCH = 'branch-1';
const TERMINAL = 'terminal-current';
const OLD_TERMINAL = 'terminal-previous-pairing';
const OPERATOR = 'operator-1';
const SELLING_USER = '3f1c9a52-7d4e-4b8a-9c21-5e6f7a8b9c0d';

const PENDING_TAIL = 20;
const RETRY_TAIL = 5;
const HELD_SALES = 50;
const DEAD_EVERY = 1000;
const DISCOUNT_EVERY = 20;
const AUDIT_BATCH_LIMIT = 100; // audit-sync.ts DEFAULT_BATCH_LIMIT
const CTE_BATCH = 32;

const EPOCH_MS = Date.parse('2025-12-01T08:00:00.000Z');
const NOW = '2027-12-31T00:00:00.000Z';
const CATEGORIES = [
  'tender.applied',
  'payment.settled',
  'sale.finalized',
  'sale.receipt.printed',
] as const;

const SCOPE: DrainScope = { tenantId: TENANT, branchId: BRANCH, terminalId: TERMINAL };
const AUDIT_SCOPE = { tenantId: TENANT, branchId: BRANCH, terminalId: TERMINAL } as const;

// ─── Args ───────────────────────────────────────────────────────────────────

type IntKey = 'sales' | 'eventsPerSale' | 'samples' | 'warmup';

interface Args {
  sales: number;
  eventsPerSale: number;
  samples: number;
  warmup: number;
  out: string;
}

const INT_FLAGS: Record<string, IntKey> = {
  '--sales': 'sales',
  '--events-per-sale': 'eventsPerSale',
  '--samples': 'samples',
  '--warmup': 'warmup',
};

/** Inclusive [min, max] per integer flag. */
const RANGES: ReadonlyArray<[IntKey, string, number, number]> = [
  ['sales', '--sales', HELD_SALES + PENDING_TAIL + RETRY_TAIL + 1, Number.MAX_SAFE_INTEGER],
  ['eventsPerSale', '--events-per-sale', 1, CATEGORIES.length],
  ['samples', '--samples', 1, Number.MAX_SAFE_INTEGER],
  ['warmup', '--warmup', 0, Number.MAX_SAFE_INTEGER],
];

function inRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function checkArgs(a: Args): Args {
  for (const [key, flag, min, max] of RANGES) {
    if (!inRange(a[key], min, max))
      throw new Error(`${flag} must be an integer in ${String(min)}..${String(max)}`);
  }
  return a;
}

function parseArgs(argv: readonly string[]): Args {
  const a: Args = {
    sales: 10_000,
    eventsPerSale: 4,
    samples: 200,
    warmup: 20,
    out: path.join(os.tmpdir(), 'rt-pos-perf-sale-sync.db'),
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? '';
    if (token === '--') continue;
    const eq = token.indexOf('=');
    const flag = eq === -1 ? token : token.slice(0, eq);
    const inline = eq === -1 ? undefined : token.slice(eq + 1);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`flag ${flag} needs a value`);
    const intKey = INT_FLAGS[flag];
    if (intKey !== undefined) a[intKey] = /^\d+$/.test(value) ? Number(value) : Number.NaN;
    else if (flag === '--out') a.out = path.resolve(value);
    else throw new Error(`unknown flag: ${token}`);
  }
  return checkArgs(a);
}

// ─── Seed ───────────────────────────────────────────────────────────────────

interface Run {
  run(...params: unknown[]): unknown;
}

function isoAt(saleIndex: number, offsetMs: number): string {
  return new Date(EPOCH_MS + saleIndex * 60_000 + offsetMs).toISOString();
}

/**
 * Every DISCOUNT_EVERY-th sale has a line discount. A manager-approved one is
 * sendable; in the unsent tail the discount has no approver role and no
 * resolution row, so the drain holds it (`isSaleHeldFromSync`).
 */
function linesJson(i: number, unsent: boolean): string {
  const line = { line_id: `l-${String(i)}`, product_id: `p-${String(i % 500)}`, qty: 1 };
  if (i % DISCOUNT_EVERY !== 0) return JSON.stringify([line]);
  const discount = unsent
    ? { amount_minor: 100, placeholder_id: `ph-${String(i)}` }
    : { amount_minor: 100, approver_role: 'manager' };
  return JSON.stringify([{ ...line, discount }]);
}

/** Never sent: the pending tail, and an earlier pairing's sales (RT-221 held). */
function isUnsent(i: number, sales: number): boolean {
  return i < HELD_SALES || i >= sales - PENDING_TAIL;
}

function auditPayload(category: string, i: number): string {
  if (category !== 'payment.settled') return JSON.stringify({ sale_index: i });
  return JSON.stringify({
    payment_attempt_id: `pa-${String(i)}`,
    cart_id: `cart-${String(i)}`,
    handoff_action_id: `h-${String(i)}`,
    settled_at: isoAt(i, 1_000),
    attribution_operator_id: OPERATOR,
    selling_operator_display_name: 'Cashier One',
    selling_user_id: SELLING_USER,
    tender_lines: [{ tender_type: 'cash', amount_minor: 1500 }],
  });
}

interface Inserts {
  sale: Run;
  outbox: Run;
  state: Run;
  audit: Run;
  auditSync: Run;
}

function prepareInserts(db: DatabaseHandle): Inserts {
  const p = (sql: string): Run => db.prepare(sql) as Run;
  return {
    sale: p(`INSERT INTO sales (sale_id, sale_number, receipt_number, envelope_handoff_action_id,
      payment_attempt_id, envelope_cart_id, tenant_id, branch_id, terminal_id, terminal_label,
      selling_operator_id, selling_operator_display_name, selling_operator_session_id,
      subtotal_minor, total_tax_minor, total_change_due_minor, tender_lines_summary_json,
      settled_at, finalized_at, tenant_tax_registration_id, branch_name, branch_address,
      local_calendar_day, lines_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`),
    outbox: p(`INSERT INTO sale_sync_outbox (outbox_row_id, sale_id, envelope_handoff_action_id,
      tenant_id, branch_id, terminal_id, state, enqueued_at) VALUES (?,?,?,?,?,?,'pending',?)`),
    state: p(`INSERT INTO sale_sync_state (sale_id, tenant_id, branch_id, sync_status,
      attempt_count, next_retry_at, last_error_category, last_attempt_at, synced_at, created_at,
      updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`),
    audit: p(`INSERT INTO audit_events (event_id, tenant_id, branch_id, originating_terminal_id,
      acting_operator_id, session_id, shift_id, action_category, created_at, payload)
      VALUES (?,?,?,?,?,?,?,?,?,?)`),
    auditSync: p(
      `INSERT INTO audit_events_sync_state (tenant_id, event_id, synced_at) VALUES (?,?,?)`,
    ),
  };
}

function insertSale(ins: Inserts, i: number, terminal: string, sales: number): void {
  const id = String(i);
  const at = isoAt(i, 2_000);
  ins.sale.run(
    `s-${id}`,
    `${terminal}-${id}`,
    `r-${id}`,
    `h-${id}`,
    `pa-${id}`,
    `cart-${id}`,
    TENANT,
    BRANCH,
    terminal,
    'Till 1',
    OPERATOR,
    'Cashier One',
    'session-1',
    1500,
    0,
    0,
    '[{"tender_type":"cash","amount_minor":1500}]',
    isoAt(i, 1_000),
    at,
    'tax-1',
    'Branch',
    'Address',
    at.slice(0, 10),
    linesJson(i, isUnsent(i, sales)),
  );
  ins.outbox.run(`o-${id}`, `s-${id}`, `h-${id}`, TENANT, BRANCH, terminal, at);
}

/** The sale's sync state, or null for a never-sent sale (no state row yet). */
function stateOf(i: number, sales: number): [string, string | null, string | null] | null {
  if (isUnsent(i, sales)) return null;
  if (i >= sales - PENDING_TAIL - RETRY_TAIL) return ['pending', '2099-01-01T00:00:00.000Z', null];
  if (i % DEAD_EVERY === DEAD_EVERY - 1) return ['dead_letter', null, 'permanent'];
  return ['synced', null, null];
}

function insertState(ins: Inserts, i: number, sales: number): void {
  const state = stateOf(i, sales);
  if (state === null) return;
  const [status, retryAt, category] = state;
  const at = isoAt(i, 5_000);
  const synced = status === 'synced' ? at : null;
  ins.state.run(`s-${String(i)}`, TENANT, BRANCH, status, 1, retryAt, category, at, synced, at, at);
}

function insertAudit(ins: Inserts, i: number, terminal: string, a: Args): void {
  const settledOnly = a.eventsPerSale === 1;
  const categories = settledOnly ? ['payment.settled'] : CATEGORIES.slice(0, a.eventsPerSale);
  const unsynced = isUnsent(i, a.sales);
  categories.forEach((category, k) => {
    const eventId = `ev-${String(i)}-${String(k)}`;
    const at = isoAt(i, k * 500);
    const payload = auditPayload(category, i);
    ins.audit.run(
      eventId,
      TENANT,
      BRANCH,
      terminal,
      OPERATOR,
      'session-1',
      'shift-1',
      category,
      at,
      payload,
    );
    if (!unsynced) ins.auditSync.run(TENANT, eventId, isoAt(i, 9_000));
  });
}

function seed(db: DatabaseHandle, a: Args): void {
  const ins = prepareInserts(db);
  const tx = db.transaction(() => {
    for (let i = 0; i < a.sales; i++) {
      const terminal = i < HELD_SALES ? OLD_TERMINAL : TERMINAL;
      insertAudit(ins, i, terminal, a);
      insertSale(ins, i, terminal, a.sales);
      insertState(ins, i, a.sales);
    }
  });
  tx();
}

// ─── Recording handle (exact production SQL + params for EXPLAIN) ───────────

interface Captured {
  sql: string;
  params: unknown[];
}

type AnyStmt = Record<string, unknown>;

const READ_METHODS: ReadonlySet<PropertyKey> = new Set(['all', 'get']);

function recordingHandle(db: DatabaseHandle, sink: Map<string, Captured>): DatabaseHandle {
  const wrap = (sql: string, stmt: AnyStmt): AnyStmt =>
    new Proxy(stmt, {
      get(target, prop) {
        const value = Reflect.get(target, prop) as unknown;
        if (!READ_METHODS.has(prop) || typeof value !== 'function') return value;
        return (...params: unknown[]) => {
          sink.set(sql, { sql, params });
          return (value as (...p: unknown[]) => unknown).apply(target, params);
        };
      },
    });
  return {
    pragma: (sql, options) => db.pragma(sql, options),
    exec: (sql) => {
      db.exec(sql);
    },
    transaction: (fn) => db.transaction(fn),
    close: () => {
      db.close();
    },
    prepare: (sql) => wrap(sql, db.prepare(sql) as AnyStmt),
  };
}

// ─── Scenarios ──────────────────────────────────────────────────────────────

interface Scenario {
  label: string;
  /** Called once per sample; returns how many rows the production call produced. */
  run: () => number;
}

function readSales(db: DatabaseHandle, limit: number): SaleRow[] {
  const stmt = db.prepare(
    `SELECT * FROM sales WHERE terminal_id = ? ORDER BY finalized_at DESC LIMIT ?`,
  ) as { all(...p: unknown[]): SaleRow[] };
  return stmt.all(TERMINAL, limit);
}

function buildScenarios(db: DatabaseHandle): Scenario[] {
  const repo = createSaleSyncStateRepo(db);
  const store = bindAuditSyncStoreDb(db, () => AUDIT_SCOPE);
  let dispatched = 0;
  const listener = createFinalizeListener({
    db,
    tenant_id: TENANT,
    branch_id: BRANCH,
    terminal_id: TERMINAL,
    dispatch: () => {
      dispatched++;
    },
    tickIntervalMs: 200,
    now: () => NOW,
  });
  const one = readSales(db, 1);
  const batch = readSales(db, CTE_BATCH);
  const resolveFresh = (sales: SaleRow[]): number =>
    createSellingUserIdResolver({ db }).resolve(sales, TERMINAL).size;
  return [
    {
      label: 'finalize.scan',
      run: () => {
        const before = dispatched;
        listener.runTickOnce();
        return dispatched - before;
      },
    },
    { label: 'audit-sync.list', run: () => store.listUnsynced(AUDIT_BATCH_LIMIT, []).length },
    { label: 'selling-user.cte x1', run: () => resolveFresh(one) },
    { label: `selling-user.cte x${String(CTE_BATCH)}`, run: () => resolveFresh(batch) },
    { label: 'sale-sync.eligible', run: () => repo.eligible(SCOPE, NOW).length },
    {
      label: 'status.readSyncStatus',
      run: () => {
        const c = repo.readSyncStatus(SCOPE);
        return c.pending + c.heldPreviousPairing;
      },
    },
    {
      label: 'status.countDiscountHeld',
      run: () => repo.countDiscountHeld(SCOPE, SALE_DISCOUNT_CAPTURE_SUPPORTED),
    },
    {
      label: 'status.readOldestPendingAt',
      run: () => (repo.readOldestPendingAt(SCOPE) === null ? 0 : 1),
    },
    {
      label: 'status.readOldestUnheldPendingAt',
      run: () =>
        repo.readOldestUnheldPendingAt(SCOPE, SALE_DISCOUNT_CAPTURE_SUPPORTED) === null ? 0 : 1,
    },
  ];
}

// ─── Timing + plans ─────────────────────────────────────────────────────────

function percentile(sortedMs: readonly number[], q: number): number {
  const idx = Math.min(sortedMs.length - 1, Math.max(0, Math.ceil(q * sortedMs.length) - 1));
  return sortedMs[idx] ?? 0;
}

function timeIt(run: () => number, a: Args): { rows: number; line: string } {
  let rows = 0;
  for (let i = 0; i < a.warmup; i++) rows = run();
  const ms: number[] = [];
  for (let i = 0; i < a.samples; i++) {
    const t0 = performance.now();
    rows = run();
    ms.push(performance.now() - t0);
  }
  ms.sort((x, y) => x - y);
  const f = (n: number): string => n.toFixed(3);
  const line = `min ${f(ms[0] ?? 0)} | p50 ${f(percentile(ms, 0.5))} | p95 ${f(percentile(ms, 0.95))} | max ${f(ms[ms.length - 1] ?? 0)} ms`;
  return { rows, line };
}

function explain(db: DatabaseHandle, captured: Captured): string[] {
  const stmt = db.prepare(`EXPLAIN QUERY PLAN ${captured.sql}`) as {
    all(...p: unknown[]): Array<{ id: number; parent: number; detail: string }>;
  };
  const rows = stmt.all(...captured.params);
  const depth = new Map<number, number>([[0, -1]]);
  return rows.map((r) => {
    const d = (depth.get(r.parent) ?? -1) + 1;
    depth.set(r.id, d);
    return `${'  '.repeat(d)}${r.detail}`;
  });
}

function measure(db: DatabaseHandle, a: Args): void {
  const captured = new Map<string, Captured>();
  const scenarios = buildScenarios(recordingHandle(db, captured));
  console.log(
    `\n=== ${String(a.samples)} samples / scenario, ${String(a.warmup)} warm-up discarded; production calls on the main-thread connection ===`,
  );
  for (const s of scenarios) {
    captured.clear();
    const { rows, line } = timeIt(s.run, a);
    console.log(`\n--- ${s.label}  (result rows ${String(rows)})`);
    console.log(`    ${line}`);
    for (const c of captured.values()) {
      console.log(`    plan for: ${c.sql.replace(/\s+/g, ' ').trim().slice(0, 110)}...`);
      for (const p of explain(db, c)) console.log(`      ${p}`);
    }
  }
}

// ─── Environment record ─────────────────────────────────────────────────────

function printEnvironment(db: DatabaseHandle, a: Args): void {
  const cpu = os.cpus()[0]?.model ?? 'unknown';
  const one = (sql: string): unknown =>
    (db.prepare(sql) as { get(): Record<string, unknown> | undefined }).get();
  console.log('\n=== environment ===');
  console.log(
    `cpu: ${cpu} x${String(os.cpus().length)} | ram: ${(os.totalmem() / 2 ** 30).toFixed(1)} GiB`,
  );
  console.log(`os: ${os.type()} ${os.release()} ${os.arch()} | node: ${process.version}`);
  console.log(`sqlite: ${JSON.stringify(one('SELECT sqlite_version() AS v'))}`);
  console.log(
    `pragmas: journal_mode=${String(db.pragma('journal_mode', { simple: true }))} synchronous=${String(db.pragma('synchronous', { simple: true }))}`,
  );
  console.log(`db file: ${a.out}`);
  for (const table of [
    'audit_events',
    'audit_events_sync_state',
    'sales',
    'sale_sync_outbox',
    'sale_sync_state',
  ]) {
    console.log(`rows ${table}: ${JSON.stringify(one(`SELECT COUNT(*) AS n FROM ${table}`))}`);
  }
}

function main(): void {
  const a = parseArgs(process.argv.slice(2));
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(`${a.out}${suffix}`)) rmSync(`${a.out}${suffix}`, { force: true });
  }
  const db = openDatabase(a.out);
  try {
    runMigrations({ db: bindMigrationsDb(db), files: readMigrationsFromDisk(MIGRATIONS_DIR) });
    const t0 = performance.now();
    seed(db, a);
    // Fold the seed's WAL into the main file, as a restarted till's checkpoint would.
    db.pragma('wal_checkpoint(TRUNCATE)');
    console.log(
      `[seed] ${String(a.sales)} sales x ${String(a.eventsPerSale)} audit events in ${((performance.now() - t0) / 1000).toFixed(1)} s`,
    );
    printEnvironment(db, a);
    measure(db, a);
    console.log(
      "\nTranscribe into specs/011-sale-sync-capture-up/perf-bringup.md. Verdict is the owner's.",
    );
  } finally {
    db.close();
  }
}

main();
