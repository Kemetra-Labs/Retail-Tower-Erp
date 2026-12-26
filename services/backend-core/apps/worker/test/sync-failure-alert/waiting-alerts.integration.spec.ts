/**
 * RTV-153 — the waiting alerts on real PostgreSQL (every migration applied), swept as the production alert role built
 * from the repo's deploy template, with a recording email adapter (no mail is sent): each condition opens once, does
 * not repeat, closes when it recovers; two businesses never see each other's facts; a retired or unpaired till and an
 * overnight or day-off closure are quiet; with the switch off nothing about tills or waiting postings is read.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1 (RT-123 retention-rls precedent).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Pool } from "pg";

import {
  applyAllUpAndCreateAppRole,
  guardPool,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../../../packages/db/__tests__/_helpers/postgres-container";
import { verifySyncFailureAlertRole } from "../../src/database-role-verifier";
import { RecordingEmailAdapter } from "../../src/email/email.adapter";
import {
  SYNC_FAILURE_ALERT_JOB_NAME,
  SyncFailureAlertProcessor,
} from "../../src/sync-failure-alert/sync-failure-alert.processor";
import { PgSyncFailureAlertRepository } from "../../src/sync-failure-alert/sync-failure-alert.repository";

const TENANT_A = "0a000000-0000-7000-8000-000000015301";
const TENANT_B = "0b000000-0000-7000-8000-000000015302";
const STORE_A = "0a000000-0000-7000-8000-000000015310";
const STORE_B = "0b000000-0000-7000-8000-000000015311";
const U_A = "0a000000-0000-7000-8000-0000000153a1";
const U_B = "0b000000-0000-7000-8000-0000000153b1";
const TILL_1 = "0a000000-0000-7000-8000-000000015321";
const TILL_2 = "0a000000-0000-7000-8000-000000015322";
const TILL_B = "0b000000-0000-7000-8000-000000015323";

const NOW = new Date("2026-11-21T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const ago = (hours: number, from: Date = NOW): Date => new Date(from.getTime() - hours * HOUR);

let env: PgTestEnv | null = null;
let alertPool: Pool | null = null;
let seq = 0;

const db = (): Pool => env!.admin;

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") return;
    throw err;
  }
  await applyAllUpAndCreateAppRole(env);
  await db().query(
    `INSERT INTO tenants (id, slug, name, status) VALUES ($1, 'rtv153-a', 'A', 'active'), ($2, 'rtv153-b', 'B', 'active')`,
    [TENANT_A, TENANT_B],
  );
  await db().query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'a@fixture.invalid', NULL), ($2, 'b@fixture.invalid', NULL)`, [U_A, U_B]);
  await db().query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $3, 'A', 'Alpha'), ($2, $4, 'B', 'Beta')`, [
    STORE_A,
    STORE_B,
    TENANT_A,
    TENANT_B,
  ]);
  for (const [tenant, user] of [
    [TENANT_A, U_A],
    [TENANT_B, U_B],
  ] as const) {
    const role = await db().query<{ id: string }>(
      `INSERT INTO roles (id, tenant_id, code, name) VALUES (gen_random_uuid(), $1, 'owner', 'owner') RETURNING id`,
      [tenant],
    );
    await db().query(
      `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES (gen_random_uuid(), $1, $2, $3, 'all')`,
      [tenant, user, role.rows[0]!.id],
    );
  }
  await db().query(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES
       ($1, $4, $6, 'Front counter', '\\x01'), ($2, $4, $6, NULL, '\\x02'), ($3, $5, $7, 'Beta till', '\\x03')`,
    [TILL_1, TILL_2, TILL_B, TENANT_A, TENANT_B, STORE_A, STORE_B],
  );

  const template = readFileSync(resolve(__dirname, "../../../../docs/operations/sql/sync-failure-alert-role.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.startsWith("\\"))
    .join("\n")
    .replaceAll(':"alert_role"', `"sync_failure_alert"`)
    .replaceAll(":'alert_role'", `'sync_failure_alert'`);
  await db().query(template);
  await db().query(`ALTER ROLE sync_failure_alert PASSWORD 'sync_failure_alert_test'`);
  alertPool = guardPool(
    new Pool({ connectionString: `postgres://sync_failure_alert:sync_failure_alert_test@${env.host}:${env.port}/test` }),
  );
}, 240_000);

afterAll(async () => {
  if (alertPool) await alertPool.end().catch(() => undefined);
  if (env) await stopPgEnv(env);
});

beforeEach(async () => {
  if (!env) return;
  for (const table of [
    "sync_failure_alert_deliveries",
    "sync_failure_alert_windows",
    "erpnext_posting_status",
    "books_start_dates",
    "sales",
    "device_health",
  ]) {
    await db().query(`DELETE FROM ${table}`);
  }
  await db().query(`UPDATE devices SET revoked_at = NULL, retired_at = NULL, retire_reason = NULL, last_seen_at = NULL`);
  await db().query(`UPDATE stores SET is_active = true`);
});

/** The till's last stored beat: when it reported, and what it then held unsent. */
async function beat(till: string, reportedAt: Date, unsent = 0, oldestUnsentAt: Date | null = null): Promise<void> {
  await db().query(
    `INSERT INTO device_health (device_id, tenant_id, last_seen_at, source_clock_at, sale_queue_pending,
                                sale_queue_dead_letter, sale_queue_held, sale_queue_oldest_pending_at)
     SELECT d.id, d.tenant_id, $2, $2, $3, 0, 0, $4 FROM devices d WHERE d.id = $1
     ON CONFLICT (device_id) DO UPDATE SET last_seen_at = $2, source_clock_at = $2,
       sale_queue_pending = $3, sale_queue_oldest_pending_at = $4`,
    [till, reportedAt, unsent, oldestUnsentAt],
  );
}

async function sale(till: string | null, occurredAt: Date, tenant = TENANT_A, store = STORE_A): Promise<string> {
  seq += 1;
  const r = await db().query<{ id: string }>(
    `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
                        source_system, external_id, payload_hash, created_by, sync_status, device_id)
     VALUES (gen_random_uuid(), $1, $2, 'USD', 5, $3, $3::timestamptz::date, 'pos-t153', $4, $5, $6, 'synced', $7)
     RETURNING id`,
    [tenant, store, occurredAt, `t153-${seq}`, "a".repeat(64), tenant === TENANT_A ? U_A : U_B, till],
  );
  return r.rows[0]!.id;
}

async function posting(createdAt: Date, status = "pending"): Promise<void> {
  const saleId = await sale(null, createdAt);
  await db().query(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status,
        document_ref, created_at, updated_at, posted_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'sale_post', $3, 'pos-t153', $4, $5, $6, $7, $8, $8, $9)`,
    [
      TENANT_A, STORE_A, saleId, `p-${saleId}`, "b".repeat(64), status,
      status === "posted" ? "SINV-1" : null, createdAt, status === "posted" ? createdAt : null,
    ],
  );
}

async function sweep(at: Date = NOW, waiting = true): Promise<RecordingEmailAdapter> {
  const adapter = new RecordingEmailAdapter();
  const processor = new SyncFailureAlertProcessor(
    new PgSyncFailureAlertRepository(alertPool!, { waiting }),
    adapter,
    true,
    () => undefined,
    () => at,
    () => undefined,
  );
  await processor.process(SYNC_FAILURE_ALERT_JOB_NAME, {});
  return adapter;
}

const open = async (): Promise<string[]> =>
  (
    await db().query<{ condition_key: string; device_id: string | null }>(
      `SELECT condition_key, device_id FROM sync_failure_alert_windows WHERE cleared_at IS NULL
        ORDER BY condition_key, device_id`,
    )
  ).rows.map((r) => (r.device_id === null ? r.condition_key : `${r.condition_key}:${r.device_id.slice(-2)}`));

describe("RTV-153 waiting alerts (PostgreSQL)", () => {
  it("the production alert role holds exactly the grants the worker checks at boot", async () => {
    if (!env) return;
    await expect(verifySyncFailureAlertRole(alertPool!, env.app)).resolves.toBeUndefined();
  });

  it("unsent sales: one email naming the store and till, none again, closed when sent", async () => {
    if (!env) return;
    await beat(TILL_1, ago(0.1), 3, ago(3));
    // A till that has just reconnected gets time to send before anybody is told.
    expect((await sweep(ago(0.6))).sent).toEqual([]);
    const first = await sweep();
    expect(first.sent.map((m) => m.to)).toEqual(["a@fixture.invalid"]);
    expect(first.sent[0]!.subject).toBe("Retail Tower: unsent sales on a till at Alpha");
    expect(first.sent[0]!.textBody).toContain("Till Front counter at Alpha holds 3 sale(s)");
    expect((await sweep()).sent).toEqual([]);
    expect(await open()).toEqual(["till_unsent_sales:21"]);

    await beat(TILL_1, NOW, 0);
    expect((await sweep()).sent).toEqual([]);
    expect(await open()).toEqual([]);
  });

  it("unsent sales: back within a day sends nothing again, later it does", async () => {
    if (!env) return;
    await beat(TILL_1, ago(0.1), 1, ago(3));
    await sweep(ago(0.6));
    expect((await sweep()).sent).toHaveLength(1);
    await beat(TILL_1, NOW, 0);
    await sweep();
    await beat(TILL_1, NOW, 1, ago(3));
    expect((await sweep(new Date(NOW.getTime() + HOUR))).sent).toEqual([]);
    expect(await open()).toEqual(["till_unsent_sales:21"]);

    await beat(TILL_1, NOW, 0);
    const cleared = new Date(NOW.getTime() + 2 * HOUR);
    await sweep(cleared);
    await beat(TILL_1, NOW, 1, ago(3));
    const again = cleared.getTime() + 25 * HOUR;
    await sweep(new Date(again));
    expect((await sweep(new Date(again + HOUR))).sent).toHaveLength(1);
  });

  it("unsent sales: a till that catches up within the grace period sends nothing", async () => {
    if (!env) return;
    await beat(TILL_1, ago(0.6), 5, ago(4));
    await sweep(ago(0.6));
    await beat(TILL_1, ago(0.5), 0);
    expect((await sweep()).sent).toEqual([]);
    expect(await open()).toEqual([]);
  });

  it("a till switched off at closing with a fresh unsent sale is quiet overnight and on a day off", async () => {
    if (!env) return;
    const closed = ago(40);
    await beat(TILL_1, closed, 1, ago(0.2, closed));
    await sale(TILL_1, ago(0.2, closed));
    expect((await sweep()).sent).toEqual([]);
    // Past 48 hours with a sale known to be unsent, it is silent.
    const later = await sweep(new Date(closed.getTime() + 49 * HOUR));
    expect(later.sent.map((m) => m.subject)).toEqual(["Retail Tower: a till at Alpha has gone silent"]);
  });

  it("silent: after 72 hours for a till that sold that week, once; closed by the next contact", async () => {
    if (!env) return;
    await beat(TILL_2, ago(71));
    await sale(TILL_2, ago(72));
    expect((await sweep()).sent).toEqual([]);
    const at = new Date(NOW.getTime() + 2 * HOUR);
    const sent = await sweep(at);
    expect(sent.sent[0]!.textBody).toContain("Till ending 5322 at Alpha has not contacted Retail Tower");
    expect((await sweep(at)).sent).toEqual([]);
    await db().query(`UPDATE devices SET last_seen_at = $2 WHERE id = $1`, [TILL_2, at]);
    await sweep(at);
    expect(await open()).toEqual([]);
  });

  it("silent: a never used, idle, retired or unpaired till and a deactivated store are quiet", async () => {
    if (!env) return;
    await beat(TILL_1, ago(100)); // never sold
    await beat(TILL_2, ago(100));
    await sale(TILL_2, ago(100 + 8 * 24)); // last sold more than a week before it went silent
    expect((await sweep()).sent).toEqual([]);

    await sale(TILL_1, ago(101));
    await db().query(`UPDATE devices SET revoked_at = now(), retired_at = now(), retire_reason = 'gone' WHERE id = $1`, [TILL_1]);
    expect((await sweep()).sent).toEqual([]);
    await db().query(`UPDATE devices SET retired_at = NULL, retire_reason = NULL WHERE id = $1`, [TILL_1]);
    expect((await sweep()).sent).toEqual([]);
    await db().query(`UPDATE devices SET revoked_at = NULL WHERE id = $1`, [TILL_1]);
    await db().query(`UPDATE stores SET is_active = false WHERE id = $1`, [STORE_A]);
    expect((await sweep()).sent).toEqual([]);
  });

  it("each business hears only of its own tills", async () => {
    if (!env) return;
    await beat(TILL_B, ago(0.1), 2, ago(5));
    await sweep(ago(0.6));
    const sent = await sweep();
    expect(sent.sent.map((m) => m.to)).toEqual(["b@fixture.invalid"]);
    expect(sent.sent[0]!.textBody).toContain("Till Beta till at Beta");
    expect(sent.sent[0]!.textBody).not.toContain("Alpha");
  });

  it("postings: waiting over 4 hours alerts once and closes when they post", async () => {
    if (!env) return;
    await posting(ago(3));
    expect((await sweep()).sent).toEqual([]);
    await posting(ago(5));
    const sent = await sweep();
    expect(sent.sent[0]!.textBody).toContain("1 record(s) at Alpha have waited more than 4 hours");
    expect((await sweep()).sent).toEqual([]);
    await db().query(`UPDATE erpnext_posting_status SET status = 'posted', document_ref = 'SINV-1'`);
    await sweep();
    expect(await open()).toEqual([]);
  });

  it("postings: a row held on purpose does not hide the link working, a repaired one starts again", async () => {
    if (!env) return;
    await posting(ago(30));
    await posting(ago(1), "posted"); // something posted since: the old row is held, ERPNext is taking the rest
    await sweep();
    expect(await open()).toEqual([]);
    await db().query(`DELETE FROM erpnext_posting_status`);
    await posting(ago(30));
    await db().query(`UPDATE erpnext_posting_status SET updated_at = $1`, [ago(0.1)]);
    await sweep();
    expect(await open()).toEqual([]);
  });

  it("a window nobody watched for a day is a new incident when watched again", async () => {
    if (!env) return;
    await posting(ago(5));
    expect((await sweep()).sent).toHaveLength(1);
    expect((await sweep(new Date(NOW.getTime() + 48 * HOUR))).sent).toHaveLength(1);
  });

  it("postings that wait for the opening are not counted", async () => {
    if (!env) return;
    await db().query(
      `INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id) VALUES (gen_random_uuid(), $1, '2026-11-21', $2)`,
      [TENANT_A, U_A],
    );
    await posting(ago(30));
    await sweep();
    expect(await open()).toEqual([]);
  });

  it("with the switch off nothing opens, and open waiting windows are left alone", async () => {
    if (!env) return;
    await beat(TILL_1, ago(0.1), 1, ago(3));
    await posting(ago(5));
    expect((await sweep(NOW, false)).sent).toEqual([]);
    expect(await open()).toEqual([]);

    await sweep();
    await beat(TILL_1, NOW, 0);
    expect((await sweep(NOW, false)).sent).toEqual([]);
    expect(await open()).toEqual(["posting_waiting", "till_unsent_sales:21"]);
  });

  it("postings: an opening that posted does not count as the backlog behind it moving", async () => {
    if (!env) return;
    await posting(ago(30));
    await posting(ago(6), "posted");
    await db().query(`UPDATE erpnext_posting_status SET kind = 'opening_ledger', sale_id = NULL WHERE status = 'posted'`);
    await sweep();
    expect(await open()).toEqual(["posting_waiting"]);
  });

  it("unsent sales: a beat that cannot say keeps the window; a beat without the till's clock opens none", async () => {
    if (!env) return;
    await beat(TILL_1, ago(0.1), 2, ago(3));
    await db().query(`UPDATE device_health SET source_clock_at = NULL`);
    await sweep();
    expect(await open()).toEqual([]);

    await beat(TILL_1, ago(0.1), 2, ago(3));
    await sweep(ago(0.6));
    await db().query(
      `UPDATE device_health SET sale_queue_pending = NULL, sale_queue_dead_letter = NULL,
              sale_queue_held = NULL, sale_queue_oldest_pending_at = NULL`,
    );
    await sweep();
    expect(await open()).toEqual(["till_unsent_sales:21"]);
  });

  it("unsent sales: a send that only failed does not use up the catch-up time of the next time", async () => {
    if (!env) return;
    await beat(TILL_1, ago(0.1), 1, ago(3));
    await sweep(ago(0.6));
    await db().query(
      `INSERT INTO sync_failure_alert_deliveries
         (id, tenant_id, window_id, recipient_user_id, status, attempts, claimed_at, updated_at)
       SELECT gen_random_uuid(), tenant_id, id, $1, 'failed', 1, $2, $2 FROM sync_failure_alert_windows`,
      [U_A, ago(0.1)],
    );
    await beat(TILL_1, NOW, 0);
    await sweep();
    await beat(TILL_1, NOW, 1, ago(3));
    expect((await sweep(new Date(NOW.getTime() + 0.1 * HOUR))).sent).toEqual([]);
    expect((await sweep(new Date(NOW.getTime() + 0.7 * HOUR))).sent).toHaveLength(1);
  });

  it("silent: a sale stamped long after the till's last contact does not count as recent", async () => {
    if (!env) return;
    await beat(TILL_2, ago(200));
    await sale(TILL_2, ago(100));
    await sweep();
    expect(await open()).toEqual([]);
  });

  it("a failing till read leaves the other alerts and the open waiting windows alone", async () => {
    if (!env) return;
    await posting(ago(5));
    await sweep();
    await posting(ago(5), "permanently_rejected");
    await db().query(`ALTER TABLE device_health RENAME TO device_health_away`);
    try {
      const sent = await sweep();
      expect(sent.sent.length).toBe(1);
      expect(await open()).toEqual(["posting_permanently_rejected", "posting_waiting"]);
    } finally {
      await db().query(`ALTER TABLE device_health_away RENAME TO device_health`);
    }
  });
});
