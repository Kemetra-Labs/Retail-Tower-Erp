/**
 * RTV-83 — the morning summary email on real PostgreSQL (every migration applied), the sweep running as
 * `app_test` (NOSUPERUSER, NOBYPASSRLS). No mail leaves: the sender records. Docker policy: HARD failure
 * unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../../../packages/db/__tests__/_helpers/postgres-container";
import {
  BRIEFING_FROM_HOUR,
  MORNING_BRIEFING_JOB_NAME,
  MorningBriefingProcessor,
  readerZone,
} from "../../src/morning-briefing/morning-briefing.processor";
import { PgMorningBriefingRepository } from "../../src/morning-briefing/morning-briefing.repository";
import type { BriefingEmail } from "../../src/morning-briefing/morning-briefing.template";

const TENANT = "0a000000-0000-7000-8000-000000083001";
const STORE_A = "0a000000-0000-7000-8000-000000083010";
const STORE_B = "0a000000-0000-7000-8000-000000083011";
const OWNER = "0a000000-0000-7000-8000-0000000830a1";
const MANAGER_B = "0a000000-0000-7000-8000-0000000830a2";
const STAFF = "0a000000-0000-7000-8000-0000000830a3";
const EMAIL = (id: string): string => `u-${id.slice(-2)}@fixture.invalid`;
/** 09:00 in Cairo (the stores' zone) on 2026-12-24. */
const MORNING = new Date("2026-12-24T07:00:00.000Z");

let env: PgTestEnv | null = null;
let roles = 0;

async function member(userId: string, roleCode: string, stores: "all" | string[]): Promise<void> {
  const a = env!.admin;
  roles += 1;
  const roleId = `0a000000-0000-7000-8000-0000000830f${roles}`;
  const membershipId = `0a000000-0000-7000-8000-0000000830e${roles}`;
  await a.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, $2, NULL)`, [userId, EMAIL(userId)]);
  await a.query(`INSERT INTO roles (id, tenant_id, code, name) VALUES ($1, $2, $3, $3)`, [roleId, TENANT, roleCode]);
  await a.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES ($1, $2, $3, $4, $5)`,
    [membershipId, TENANT, userId, roleId, stores === "all" ? "all" : "specific"],
  );
  if (stores !== "all") {
    for (const store of stores) {
      await a.query(`INSERT INTO store_access (membership_id, store_id, tenant_id) VALUES ($1, $2, $3)`, [membershipId, store, TENANT]);
    }
  }
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] !== "1") throw err;
    return;
  }
  await applyAllUpAndCreateAppRole(env);
  const a = env.admin;
  await a.query(`INSERT INTO tenants (id, slug, name, status) VALUES ($1, 'rtv83', 'Delta Markets', 'active')`, [TENANT]);
  await a.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone) VALUES
       ($1, $3, 'A', 'Alpha', 'Africa/Cairo'), ($2, $3, 'B', 'Beta', 'Africa/Cairo')`,
    [STORE_A, STORE_B, TENANT],
  );
  await member(OWNER, "owner", "all");
  await member(MANAGER_B, "store_manager", [STORE_B]);
  await member(STAFF, "store_staff", "all");
  await a.query(
    `INSERT INTO morning_briefing_subscriptions (tenant_id, user_id, enabled, locale)
     VALUES ($1, $2, true, 'en'), ($1, $3, true, 'ar'), ($1, $4, true, 'en')`,
    [TENANT, OWNER, MANAGER_B, STAFF],
  );
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
});

beforeEach(async () => {
  if (env) await env.admin.query(`DELETE FROM morning_briefing_deliveries`);
});

function sweeper(at: Date, options: { enabled?: boolean; fail?: boolean } = {}) {
  const sent: BriefingEmail[] = [];
  const logs: string[] = [];
  const processor = new MorningBriefingProcessor({
    repo: new PgMorningBriefingRepository(env!.app),
    sender: {
      send: async (message) => {
        if (options.fail) throw new Error(`provider refused ${message.to}`);
        sent.push(message);
      },
    },
    consoleUrl: "https://console.example.invalid",
    enabled: options.enabled ?? true,
    clock: () => at,
    log: (line) => logs.push(JSON.stringify(line)),
  });
  return { sweep: () => processor.process(MORNING_BRIEFING_JOB_NAME), sent, logs };
}

async function deliveries() {
  const r = await env!.admin.query<{ user_id: string; status: string; attempts: number; last_error_class: string | null }>(
    `SELECT user_id::text, status, attempts, last_error_class FROM morning_briefing_deliveries ORDER BY user_id`,
  );
  return r.rows;
}

describe("RTV-83 morning summary email", () => {
  it("sends nothing while switched off", async () => {
    if (!env) return;
    const { sweep, sent } = sweeper(MORNING, { enabled: false });
    await expect(sweep()).resolves.toMatchObject({ enabled: false, sent: 0 });
    expect(sent).toHaveLength(0);
    expect(await deliveries()).toEqual([]);
  });

  it("sends each recipient their own stores once a day, in their language", async () => {
    if (!env) return;
    const { sweep, sent } = sweeper(MORNING);
    await expect(sweep()).resolves.toMatchObject({ sent: 2, failed: 0 });
    await expect(sweep()).resolves.toMatchObject({ sent: 0 });
    expect(sent.map((m) => m.to).sort()).toEqual([EMAIL(OWNER), EMAIL(MANAGER_B)]);
    const owner = sent.find((m) => m.to === EMAIL(OWNER))!;
    const manager = sent.find((m) => m.to === EMAIL(MANAGER_B))!;
    expect(owner.textBody).toContain("Alpha");
    expect(owner.textBody).toContain("Beta");
    expect(manager.textBody).toContain("Beta");
    expect(manager.textBody).not.toContain("Alpha");
    expect(manager.htmlBody).toContain('dir="rtl"');
    expect((await deliveries()).map((d) => d.status)).toEqual(["sent", "sent"]);
  });

  it("sends only in the reader's morning", async () => {
    if (!env) return;
    const early = sweeper(new Date("2026-12-24T03:00:00.000Z")); // 05:00 Cairo
    const late = sweeper(new Date("2026-12-24T11:00:00.000Z")); // 13:00 Cairo
    await early.sweep();
    await late.sweep();
    expect([...early.sent, ...late.sent]).toEqual([]);
    expect(BRIEFING_FROM_HOUR).toBe(7);
  });

  it("retries a refused send up to three times and keeps addresses out of logs and rows", async () => {
    if (!env) return;
    const failing = sweeper(MORNING, { fail: true });
    for (let i = 0; i < 5; i += 1) await failing.sweep();
    const rows = await deliveries();
    expect(rows.map((d) => [d.status, d.attempts, d.last_error_class])).toEqual([
      ["failed", 3, "Error"],
      ["failed", 3, "Error"],
    ]);
    expect(failing.logs.join("\n")).not.toContain("@fixture.invalid");
  });

  it("takes the zone most stores are in", () => {
    expect(readerZone(["Africa/Cairo", "Asia/Riyadh", "Asia/Riyadh"])).toBe("Asia/Riyadh");
    expect(readerZone([])).toBeNull();
  });
});
