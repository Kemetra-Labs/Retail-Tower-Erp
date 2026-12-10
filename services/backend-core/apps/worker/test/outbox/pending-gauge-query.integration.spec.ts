/**
 * RT-1765 (PERF-WK-05) — the `outbox_pending_total` read against real Postgres.
 *
 *   PQ-1 — returns exactly the per-event_type counts of rows in PENDING_STATES
 *          (pending, claimed, failed); delivered and dead_lettered are excluded.
 *   PQ-2 — with sequential scans disabled, the plan uses the two partial indexes
 *          (`outbox_events_drainer_claim_idx`, `outbox_events_stale_claim_idx`) and
 *          has no Seq Scan on outbox_events. The former `= ANY($1)` predicate matched
 *          neither partial index, so it could only seq-scan the whole table.
 *
 * Both run as the production gauge does: the non-superuser app role (RLS enforced)
 * inside `runWithTenantContext` with the platform-admin context (worker.metrics.ts).
 *
 * Docker-backed: excluded from the fast job, runs in db-integration
 * (WORKER_INCLUDE_DB_TESTS=1). Set MIGRATION_TEST_ALLOW_SKIP=1 to soft-skip
 * when Docker is unavailable.
 */
import { runWithTenantContext } from "@data-pulse-2/db";

import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../../../packages/db/__tests__/_helpers/postgres-container";
import {
  PENDING_BY_EVENT_TYPE_SQL,
  PENDING_STATES,
  pendingOutboxByEventType,
} from "../../src/outbox/pending-by-event-type";

const TENANT = "0fa00000-0000-7000-8000-000000001765";
/** The gauge's context (worker.metrics.ts): platform admin, no tenant. */
const PLATFORM_ADMIN = { tenantId: null, isPlatformAdmin: true } as const;

/** [event_type, delivery_state, rows] seeded for the equivalence check. */
const SEED: ReadonlyArray<readonly [string, string, number]> = [
  ["sale.captured", "pending", 3],
  ["sale.captured", "claimed", 2],
  ["sale.captured", "failed", 1],
  ["sale.captured", "delivered", 40],
  ["erpnext.posting.requested", "pending", 1],
  ["erpnext.posting.requested", "dead_lettered", 4],
  ["erpnext.posting.requested", "delivered", 25],
  ["audit.only", "delivered", 10],
];

let env: PgTestEnv | null = null;
let dockerSkipped = false;

beforeAll(async () => {
  // Only a container that cannot start may be skipped (MIGRATION_TEST_ALLOW_SKIP=1);
  // a migration or fixture failure after it starts always fails the suite.
  try {
    env = await startPgEnv();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      console.warn(`\n[outbox/pending-gauge-query] Docker NOT AVAILABLE: ${msg}\n`);
      dockerSkipped = true;
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await applyAllUpAndCreateAppRole(env);
  await env.admin.query(
    `INSERT INTO tenants (id, slug, name) VALUES ($1, 'rt-1765-pending', 'RT-1765 pending gauge')`,
    [TENANT],
  );
  for (const [eventType, state, rows] of SEED) {
    await env.admin.query(
      `INSERT INTO outbox_events
         (event_id, tenant_id, event_type, payload, delivery_state, attempts, claimed_at)
       SELECT gen_random_uuid(), $1, $2, '{}'::jsonb, $3, 0,
              CASE WHEN $3 = 'claimed' THEN now() ELSE NULL END
         FROM generate_series(1, $4)`,
      [TENANT, eventType, state, rows],
    );
  }
  await env.admin.query("ANALYZE outbox_events");
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

describe("RT-1765 outbox pending gauge query", () => {
  it("PQ-1: counts exactly the pending, claimed and failed rows per event_type", async () => {
    if (dockerSkipped) return;
    const expected = new Map<string, number>();
    for (const [eventType, state, rows] of SEED) {
      if (PENDING_STATES.includes(state)) {
        expected.set(eventType, (expected.get(eventType) ?? 0) + rows);
      }
    }

    const rows = await runWithTenantContext(env!.app, PLATFORM_ADMIN, (client) =>
      pendingOutboxByEventType(client),
    );

    const actual = new Map(rows.map((r) => [r.event_type, r.count]));
    expect(actual).toEqual(expected);
  });

  it("PQ-2: the plan is served by the two partial indexes, with no Seq Scan", async () => {
    if (dockerSkipped) return;
    // runWithTenantContext owns the transaction, so SET LOCAL ends with it and the
    // client is never released mid-transaction.
    const plan = await runWithTenantContext(env!.app, PLATFORM_ADMIN, async (client) => {
      await client.query("SET LOCAL enable_seqscan = off");
      const res = await client.query<{ "QUERY PLAN": string }>(
        `EXPLAIN ${PENDING_BY_EVENT_TYPE_SQL}`,
      );
      return res.rows.map((r) => r["QUERY PLAN"]).join("\n");
    });

    expect(plan).toContain("outbox_events_drainer_claim_idx");
    expect(plan).toContain("outbox_events_stale_claim_idx");
    expect(plan).not.toMatch(/Seq Scan on outbox_events/);
  });
});
