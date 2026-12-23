/**
 * RTV-42: `0165_supplier_balance` migration test, on a real PostgreSQL, applied on top of every earlier migration with
 * tenants, a supplier, a payment and a return already present (the UPGRADE path):
 *   - the five tables are FORCE RLS with exactly the planned policies;
 *   - a request: one open per tenant, one current per tenant, a report whole or absent, a reading only when applied;
 *   - a document has an amount unless it is cancelled, never zero, and its reading is the same tenant's;
 *   - a wait and a payment credit reference rows of the same tenant only;
 *   - RLS as the NOBYPASSRLS app role: own tenant only, an empty GUC sees nothing, no foreign write;
 *   - the down refuses while a payment used credit or an open posting waits (also as a NOSUPERUSER owner under FORCE
 *     RLS), otherwise drops everything, re-runs, and the up re-applies.
 *
 * Docker policy: missing Docker is a HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { applyMigrationsBefore, asApp, asMigrationOwner, errorCode, startPgEnvOrSkip } from "../_helpers/migration-spec";
import { ensureAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const DRIZZLE_DIR = resolve(__dirname, "..", "..", "drizzle");
const UP_NAME = "0165_supplier_balance.sql";
const upSql = readFileSync(resolve(DRIZZLE_DIR, UP_NAME), "utf8");
const downSql = readFileSync(resolve(DRIZZLE_DIR, "0165_supplier_balance.down.sql"), "utf8");

const id = (n: string): string => `01650000-0000-7000-8000-0000000${n}`;
const TENANT_A = id("0a001");
const TENANT_B = id("0b001");
const STORE_A = id("0a101");
const ACTOR = id("0c001");
const SUPPLIER_A = id("0a201");
const RECEIPT_A = id("0a301");
const PAYMENT_A = id("0a401");
const RETURN_A = id("0a501");
const POSTING_1 = id("0a601");
const POSTING_2 = id("0a602");
const POSTING_B = id("0b601");

const REQUESTS = "erpnext_supplier_balance_requests";
const DOCUMENTS = "erpnext_supplier_balance_documents";
const TOTALS = "erpnext_supplier_balance_totals";
const WAITS = "erpnext_posting_waits";
const CREDITS = "supplier_payment_credits";
const POLICIES: Readonly<Record<string, readonly string[]>> = {
  [REQUESTS]: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  [DOCUMENTS]: ["DELETE", "INSERT", "SELECT"],
  [TOTALS]: ["DELETE", "INSERT", "SELECT"],
  [WAITS]: ["INSERT", "SELECT"],
  [CREDITS]: ["INSERT", "SELECT"],
};
const TABLES = Object.keys(POLICIES);

let env: PgTestEnv | null = null;
let seq = 0;
const guard = (): PgTestEnv => env!;
const skip = (): boolean => env === null;
const nextId = (): string => `01650000-0000-7000-8000-00000001${String((seq += 1)).padStart(4, "0")}`;

type Q = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

interface RequestOver {
  readonly id?: string;
  readonly tenant?: string;
  readonly status?: string;
  readonly reported?: boolean;
  readonly failure?: string | null;
  readonly applied?: boolean | null;
  readonly current?: boolean;
}

function insertRequest(c: Q, o: RequestOver = {}): Promise<unknown> {
  const reported = o.reported ?? (o.status === "completed" || o.status === "failed");
  return c.query(
    `INSERT INTO ${REQUESTS} (id, tenant_id, status, currency_code, max_rows, expires_at, reported_at, observed_at,
                              report_hash, failure_code, applied, is_current)
     VALUES ($1, $2, $3, 'EGP', 10000, now() + interval '5 minutes', $4::timestamptz, $4::timestamptz, $5, $6, $7, $8)`,
    [
      o.id ?? nextId(),
      o.tenant ?? TENANT_A,
      o.status ?? "open",
      reported ? new Date().toISOString() : null,
      reported ? "a".repeat(64) : null,
      o.failure ?? null,
      o.applied === undefined ? (reported ? false : null) : o.applied,
      o.current ?? false,
    ],
  );
}

const insertDocument = (
  c: Q,
  request: string,
  o: { tenant?: string; name?: string; cancelled?: boolean; amount?: string | null } = {},
): Promise<unknown> =>
  c.query(
    `INSERT INTO ${DOCUMENTS} (tenant_id, request_id, document_name, source_system, document_kind, document_id, cancelled, outstanding_amount)
     VALUES ($1, $2, $3, 'retail-tower', 'supplier_invoice', gen_random_uuid(), $4, $5)`,
    [o.tenant ?? TENANT_A, request, o.name ?? `DOC-${nextId()}`, o.cancelled ?? false, o.amount === undefined ? "10.5" : o.amount],
  );

const insertWait = (c: Q, intent = POSTING_1, waitsFor = POSTING_2, tenant = TENANT_A): Promise<unknown> =>
  c.query(`INSERT INTO ${WAITS} (tenant_id, intent_id, waits_for_id) VALUES ($1, $2, $3)`, [tenant, intent, waitsFor]);

const insertCredit = (c: Q, o: { tenant?: string; seq?: number; amount?: string } = {}): Promise<unknown> =>
  c.query(`INSERT INTO ${CREDITS} (payment_id, tenant_id, return_id, credit_seq, amount) VALUES ($1, $2, $3, $4, $5)`, [
    PAYMENT_A,
    o.tenant ?? TENANT_A,
    RETURN_A,
    o.seq ?? 1,
    o.amount ?? "5",
  ]);

async function seedBefore(pgEnv: PgTestEnv): Promise<void> {
  const a = pgEnv.admin;
  await a.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'sb-a', 'SB A', 'EGP'), ($2, 'sb-b', 'SB B', 'EGP')`,
    [TENANT_A, TENANT_B],
  );
  await a.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, 'a1', 'A1')`, [STORE_A, TENANT_A]);
  await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'sb-actor@fixture.invalid', NULL)`, [ACTOR]);
  await a.query(`INSERT INTO suppliers (id, tenant_id, name, active, created_by) VALUES ($1, $2, 'S', true, $3)`, [SUPPLIER_A, TENANT_A, ACTOR]);
  await a.query(
    `INSERT INTO goods_receipts (id, tenant_id, store_id, supplier_id, supplier_name, business_date, currency_code, total_cost, created_by)
     VALUES ($1, $2, $3, $4, 'S', '2026-12-03', 'EGP', 12.5, $5)`,
    [RECEIPT_A, TENANT_A, STORE_A, SUPPLIER_A, ACTOR],
  );
  await a.query(
    `INSERT INTO supplier_payments (id, tenant_id, supplier_id, supplier_name, business_date, method, store_id, currency_code, amount, created_by)
     VALUES ($1, $2, $3, 'S', '2026-12-03', 'bank_transfer', NULL, 'EGP', 10, $4)`,
    [PAYMENT_A, TENANT_A, SUPPLIER_A, ACTOR],
  );
  await a.query(
    `INSERT INTO supplier_returns (id, tenant_id, store_id, receipt_id, supplier_id, supplier_name, business_date, currency_code, reason, total_cost, created_by)
     VALUES ($1, $2, $3, $4, $5, 'S', '2026-12-03', 'EGP', 'damaged', 5, $6)`,
    [RETURN_A, TENANT_A, STORE_A, RECEIPT_A, SUPPLIER_A, ACTOR],
  );
  for (const [posting, tenant] of [
    [POSTING_1, TENANT_A],
    [POSTING_2, TENANT_A],
    [POSTING_B, TENANT_B],
  ]) {
    await a.query(
      `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
       VALUES ($1::uuid, $2, NULL, 'supplier_payment', gen_random_uuid(), 'retail-tower', 'supplier_payment:' || $1::text, repeat('b', 64), 'pending')`,
      [posting, tenant],
    );
  }
}

/** Run the down on its own connection (it has its own BEGIN, so a refusal leaves that session aborted). */
async function runDown(role: string | null = null): Promise<string | null> {
  const client = await guard().admin.connect();
  try {
    if (role !== null) await client.query(`SET ROLE ${role}`);
    return await errorCode(() => client.query(downSql));
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.query("RESET ROLE").catch(() => undefined);
    client.release();
  }
}

const expectConstraint = (work: Promise<unknown>, constraint: string): Promise<void> => expect(work).rejects.toMatchObject({ constraint });

beforeAll(async () => {
  const started = await startPgEnvOrSkip(startPgEnv, process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1");
  if (started.env === null) return;
  env = started.env;
  await applyMigrationsBefore(env, DRIZZLE_DIR, UP_NAME);
  await seedBefore(env);
  await env.admin.query(upSql);
  // Re-grant after 0165: the helper's GRANT ON ALL TABLES covers only the tables that exist when it runs.
  await ensureAppRole(env);
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skip()) return;
  for (const t of [DOCUMENTS, TOTALS, REQUESTS, WAITS, CREDITS]) await guard().admin.query(`DELETE FROM ${t}`);
  await guard().admin.query(`UPDATE erpnext_posting_status SET status = 'pending', document_ref = NULL`);
});

describe("0165: objects", () => {
  it("every table is RLS enabled + forced with exactly the planned policies", async () => {
    if (skip()) return;
    for (const t of TABLES) {
      const r = await guard().admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1`, [t]);
      expect({ t, ...r.rows[0] }).toEqual({ t, relrowsecurity: true, relforcerowsecurity: true });
      const p = await guard().admin.query<{ cmd: string }>(`SELECT cmd FROM pg_policies WHERE tablename = $1 ORDER BY cmd`, [t]);
      expect({ t, cmds: p.rows.map((x) => x.cmd) }).toEqual({ t, cmds: POLICIES[t] });
    }
  });
});

describe("0165: constraints", () => {
  it("a tenant has one open request and one current reading", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertRequest(a);
    await expectConstraint(insertRequest(a), "uq_erpnext_supplier_balance_requests_open");
    await insertRequest(a, { tenant: TENANT_B });
    await insertRequest(a, { status: "expired" });
    await insertRequest(a, { status: "completed", applied: true, current: true });
    await expectConstraint(
      insertRequest(a, { status: "completed", applied: true, current: true }),
      "uq_erpnext_supplier_balance_requests_current",
    );
    await insertRequest(a, { status: "completed", applied: true });
  });

  it("a report is whole or absent, a failure has its code, and only an applied reading is current", async () => {
    if (skip()) return;
    const a = guard().admin;
    const c = "erpnext_supplier_balance_requests";
    await expectConstraint(insertRequest(a, { status: "open", reported: true }), `${c}_report_whole`);
    await expectConstraint(insertRequest(a, { status: "completed", reported: false }), `${c}_report_whole`);
    await expectConstraint(insertRequest(a, { status: "failed" }), `${c}_failure`);
    await expectConstraint(insertRequest(a, { status: "completed", failure: "read_failed" }), `${c}_failure`);
    await expectConstraint(insertRequest(a, { status: "failed", failure: "something" }), `${c}_failure`);
    await expectConstraint(insertRequest(a, { status: "failed", failure: "read_failed", applied: true }), `${c}_applied`);
    await expectConstraint(insertRequest(a, { status: "completed", applied: false, current: true }), `${c}_current`);
    await insertRequest(a, { status: "failed", failure: "read_failed" });
  });

  it("a document has a non-zero amount unless cancelled, once per name, in a reading of its own tenant", async () => {
    if (skip()) return;
    const a = guard().admin;
    const request = nextId();
    await insertRequest(a, { id: request });
    await insertDocument(a, request, { name: "PINV-1" });
    await insertDocument(a, request, { cancelled: true, amount: null });
    await insertDocument(a, request, { amount: "-0.000000001" });
    const amount = "erpnext_supplier_balance_documents_amount";
    await expectConstraint(insertDocument(a, request, { amount: "0" }), amount);
    await expectConstraint(insertDocument(a, request, { amount: null }), amount);
    await expectConstraint(insertDocument(a, request, { cancelled: true }), amount);
    await expectConstraint(insertDocument(a, request, { name: "PINV-1" }), "erpnext_supplier_balance_documents_pkey");
    await expectConstraint(insertDocument(a, request, { tenant: TENANT_B }), "erpnext_supplier_balance_documents_request_fk");
  });

  it("a wait and a credit stay inside one tenant and make sense", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertWait(a);
    await expectConstraint(insertWait(a, POSTING_1, POSTING_1), "erpnext_posting_waits_not_self");
    await expectConstraint(insertWait(a, POSTING_1, POSTING_B), "erpnext_posting_waits_waits_for_fk");
    await expectConstraint(insertWait(a, POSTING_1, POSTING_B, TENANT_B), "erpnext_posting_waits_intent_fk");
    await expectConstraint(insertCredit(a, { amount: "0" }), "supplier_payment_credits_amount_positive");
    await expectConstraint(insertCredit(a, { seq: 51 }), "supplier_payment_credits_seq_range");
    await expectConstraint(insertCredit(a, { tenant: TENANT_B }), "fk_supplier_payment_credits_payment");
    await insertCredit(a);
    await expectConstraint(insertCredit(a, { seq: 2 }), "supplier_payment_credits_pkey");
  });
});

describe("0165: tenant isolation under FORCE RLS as the app role", () => {
  it("reads and writes only the own tenant; an empty or unset GUC sees nothing; the append-only tables stay so", async () => {
    if (skip()) return;
    const a = guard().admin;
    const request = nextId();
    await insertRequest(a, { id: request, status: "completed", applied: true, current: true });
    await insertDocument(a, request);
    await a.query(`INSERT INTO ${TOTALS} (tenant_id, request_id, supplier_ref, ledger_balance) VALUES ($1, $2, $3, 10.5)`, [
      TENANT_A,
      request,
      SUPPLIER_A,
    ]);
    await insertWait(a);
    await insertCredit(a);
    for (const t of TABLES) {
      const count = (guc: string | null): Promise<number> =>
        asApp(guard(), guc, async (c) => (await c.query(`SELECT 1 FROM ${t}`)).rowCount ?? 0);
      expect({ t, seen: [await count(TENANT_A), await count(TENANT_B), await count(""), await count(null)] }).toEqual({ t, seen: [1, 0, 0, 0] });
      const removed = await asApp(guard(), TENANT_B, (c) => c.query(`DELETE FROM ${t}`));
      expect({ t, removed: removed.rowCount }).toEqual({ t, removed: 0 });
    }
    for (const t of [WAITS, CREDITS]) {
      expect((await asApp(guard(), TENANT_A, (c) => c.query(`DELETE FROM ${t}`))).rowCount).toBe(0);
      expect((await asApp(guard(), TENANT_A, (c) => c.query(`UPDATE ${t} SET tenant_id = tenant_id`))).rowCount).toBe(0);
    }
    for (const write of [
      (c: Q) => insertRequest(c),
      (c: Q) => insertDocument(c, request),
      (c: Q) => insertWait(c, POSTING_2, POSTING_1),
      (c: Q) => insertCredit(c),
    ]) {
      await expect(asApp(guard(), TENANT_B, write)).rejects.toMatchObject({ code: "42501" });
    }
  });
});

describe("0165: down and up again", () => {
  it("refuses while a payment used credit or an open posting waits, also as a NOSUPERUSER owner", async () => {
    if (skip()) return;
    const a = guard().admin;
    const owner = {
      role: "rtv42_migration_owner",
      tables: [...TABLES, "tenants", "erpnext_posting_status", "supplier_returns", "supplier_payments"],
      functions: [],
    };
    const asOwner = (): Promise<string | null> => asMigrationOwner(guard(), owner, () => runDown(owner.role));
    await insertCredit(a);
    expect([await runDown(), await asOwner()]).toEqual(["P0001", "P0001"]);
    await a.query(`DELETE FROM ${CREDITS}`);
    await insertWait(a);
    expect([await runDown(), await asOwner()]).toEqual(["P0001", "P0001"]);
    expect((await a.query(`SELECT to_regclass('${CREDITS}') AS t`)).rows[0]).toEqual({ t: CREDITS });
  });

  it("drops everything once nothing waits, re-runs, and the up re-applies", async () => {
    if (skip()) return;
    const a = guard().admin;
    await insertWait(a);
    await insertRequest(a);
    // The held posting has its outcome: the wait no longer matters.
    await a.query(`UPDATE erpnext_posting_status SET status = 'posted', document_ref = 'DOC-1' WHERE id = $1`, [POSTING_1]);
    expect(await runDown()).toBeNull();
    for (const t of [...TABLES, "idx_supplier_returns_invoice"]) {
      expect((await a.query(`SELECT to_regclass($1) AS t`, [t])).rows[0]).toEqual({ t: null });
    }
    expect(await runDown()).toBeNull();
    expect(await errorCode(() => a.query(upSql))).toBeNull();
    await ensureAppRole(guard());
    const back = await a.query(`SELECT relforcerowsecurity FROM pg_class WHERE relname = $1`, [CREDITS]);
    expect(back.rows[0]).toEqual({ relforcerowsecurity: true });
  });
});
