/**
 * RT-1619 (decisions D1 to D5 of RT-1618) - ending cashier admissions on authorization loss, on real PostgreSQL.
 *
 * The test matrix of the decision record, Backend-Core side:
 *   - the end is atomic with the triggering change: the row is `ended_at` + `authorization_revoked` with an audit row,
 *     and a rollback ends nothing;
 *   - each trigger ends ONLY the affected stores; a change that loses nothing ends nothing; a repeat ends nothing more;
 *   - concurrent revoke versus admit and versus renew (heartbeat): the admit or renew waits for the revoke's locks and is
 *     then refused, never admitted past the end; a replay of an idempotent admit after the end is refused;
 *   - the definitive `admission_ended` signal: only on this device's own ended admission, validated against the contract;
 *   - the verifier rules R1 to R5: a pre-boundary sale with evidence is attributed (and audited as late (verified)), the boundary has
 *     no tolerance (119 s past it, or before the admission's creation, is refused), a normal ended admission keeps today's
 *     tolerance, a mixed cover keeps the full recheck, the store's own state is still evaluated;
 *   - the repair boundary (R4): a claimed time past the boundary with no later covering admission is not attributed;
 *   - cross-tenant: ending in tenant A leaves tenant B's admissions alone (FORCE RLS holds on the domain pool).
 *
 * Docker policy: the shared harness hard-fails without Docker unless MIGRATION_TEST_ALLOW_SKIP=1 (CI MUST NOT set it).
 */
import { randomUUID } from "node:crypto";

import { runWithTenantContext } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

import {
  PgOperatorAttributionVerifier,
  claimedTimeAfterAuthorizationBoundary,
  endAdmissionsForStore,
  endAdmissionsForTenant,
  endAdmissionsForUser,
} from "../../src/pos-cashier-admissions";
import {
  CASHIER_B,
  DEV_A1,
  DEV_A2,
  DEV_B1,
  MANAGER,
  MUTABLE,
  STORE_A1,
  STORE_A2,
  STORE_A3,
  TENANT_A,
  TENANT_B,
  admissionsFor,
  admitAs,
  admitted,
  expectRefused,
  expectSchema,
  h,
  online,
  resetState,
  skipped,
  startHarness,
  stopHarness,
} from "./__support__/admissions-harness";

beforeAll(async () => {
  await startHarness("cashier-authorization-end.integration.spec");
}, 240_000);

afterAll(async () => {
  await stopHarness();
}, 60_000);

/** audit_events is append-only: tests read only the rows written since their own start. */
let testStart = new Date(0);
beforeEach(async () => {
  if (skipped()) return;
  testStart = (await h().admin.query<{ at: Date }>("SELECT clock_timestamp() AS at")).rows[0]!.at;
});

afterEach(async () => {
  await resetState();
  if (skipped()) return;
  const { admin } = h();
  // Mutated by this spec beyond what resetState restores.
  await admin.query("UPDATE memberships SET store_access_kind = 'all' WHERE id = $1", [MUTABLE.membership]);
  await admin.query("DELETE FROM store_access WHERE membership_id = $1 AND store_id <> $2", [MUTABLE.membership, STORE_A1]);
});

const ctxA = { tenantId: TENANT_A, isPlatformAdmin: false };
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const actor = { actorUserId: null, requestId: null };

/** Revoke MUTABLE's membership and end its admissions in ONE tenant transaction, as `MembershipsService.revoke` does. */
function revokeMutable(after?: (client: PoolClient) => Promise<void>): Promise<unknown> {
  return runWithTenantContext(h().env.app, ctxA, async (client) => {
    await client.query("UPDATE memberships SET revoked_at = now() WHERE id = $1", [MUTABLE.membership]);
    const ended = await endAdmissionsForUser(client, {
      tenantId: TENANT_A,
      userId: MUTABLE.id,
      trigger: "membership_revoked",
      ...actor,
    });
    if (after) await after(client);
    return ended;
  });
}

async function endedAudits(): Promise<Array<{ target_id: string; metadata: Record<string, unknown> }>> {
  const r = await h().admin.query(
    `SELECT target_id, metadata FROM audit_events
      WHERE action = 'pos.cashier_admission.ended_authorization_revoked' AND occurred_at >= $1 ORDER BY occurred_at, id`,
    [testStart],
  );
  return r.rows;
}

// ===========================================================================
// Atomic end, rollback, scope of each trigger
// ===========================================================================
describe("the end is atomic with the change", () => {
  it("a revoke ends the live admission with `authorization_revoked`, an audit row, and a repeat ends nothing more", async () => {
    if (skipped()) return;
    const first = admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    const ended = (await revokeMutable()) as Array<{ admissionId: string }>;
    expect(ended.map((e) => e.admissionId)).toEqual([first.admission_id]);
    const [row] = await admissionsFor(MUTABLE.id);
    expect(row!.end_reason).toBe("authorization_revoked");
    expect(row!.ended_at).not.toBeNull();
    const audits = await endedAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]!.target_id).toBe(first.admission_id);
    expect(audits[0]!.metadata).toEqual({
      user_id: MUTABLE.id,
      device_id: DEV_A1.id,
      trigger: "membership_revoked",
      cause: "membership_inactive",
    });
    // Replay of the revoke after the end: nothing left to end, no second audit row.
    const again = await runWithTenantContext(h().env.app, ctxA, (client) =>
      endAdmissionsForUser(client, { tenantId: TENANT_A, userId: MUTABLE.id, trigger: "membership_revoked", ...actor }),
    );
    expect(again).toEqual([]);
    expect(await endedAudits()).toHaveLength(1);
  });

  it("a rollback keeps both the membership and the admission", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    await expect(
      revokeMutable(async () => {
        throw new Error("fail after the end");
      }),
    ).rejects.toThrow("fail after the end");
    const [row] = await admissionsFor(MUTABLE.id);
    expect(row!.ended_at).toBeNull();
    expect(row!.end_reason).toBeNull();
    const m = await h().admin.query("SELECT revoked_at FROM memberships WHERE id = $1", [MUTABLE.membership]);
    expect(m.rows[0].revoked_at).toBeNull();
  });

  it("a store-access change ends only the stores the cashier lost; the store they still hold stays admitted", async () => {
    if (skipped()) return;
    const atA1 = admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    const atA2 = admitted(await admitAs(DEV_A2, online(MUTABLE.id)));
    await runWithTenantContext(h().env.app, ctxA, async (client) => {
      await client.query("UPDATE memberships SET store_access_kind = 'specific' WHERE id = $1", [MUTABLE.membership]);
      await client.query("DELETE FROM store_access WHERE membership_id = $1 AND store_id <> $2", [MUTABLE.membership, STORE_A1]);
      await endAdmissionsForUser(client, { tenantId: TENANT_A, userId: MUTABLE.id, trigger: "membership_updated", ...actor });
    });
    const rows = await admissionsFor(MUTABLE.id);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(atA1.admission_id)!.ended_at).toBeNull();
    expect(byId.get(atA2.admission_id)!.end_reason).toBe("authorization_revoked");
  });

  it("a change that loses nothing ends nothing (a role set to the same cashier role)", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    const ended = await runWithTenantContext(h().env.app, ctxA, (client) =>
      endAdmissionsForUser(client, { tenantId: TENANT_A, userId: MUTABLE.id, trigger: "membership_updated", ...actor }),
    );
    expect(ended).toEqual([]);
    expect((await admissionsFor(MUTABLE.id))[0]!.ended_at).toBeNull();
  });

  it("a deleted store ends every live admission at that store and no other store's", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    const atA2 = admitted(await admitAs(DEV_A2, online(MUTABLE.id)));
    const ended = await runWithTenantContext(h().env.app, ctxA, async (client) => {
      await client.query("UPDATE stores SET deleted_at = now() WHERE id = $1", [STORE_A2]);
      return endAdmissionsForStore(client, { tenantId: TENANT_A, storeId: STORE_A2, ...actor });
    });
    expect(ended.map((e) => e.admissionId)).toEqual([atA2.admission_id]);
    const rows = await admissionsFor(MUTABLE.id);
    expect(rows.filter((r) => r.ended_at === null).map((r) => r.store_id)).toEqual([STORE_A1]);
    await h().admin.query("UPDATE stores SET deleted_at = NULL WHERE id = $1", [STORE_A2]);
  });

  it("a deleted tenant ends every live admission of that tenant only (FORCE RLS: tenant B is untouched)", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    admitted(await admitAs(DEV_B1, online(CASHIER_B.id)));
    const ended = await runWithTenantContext(h().env.app, ctxA, (client) =>
      endAdmissionsForTenant(client, { tenantId: TENANT_A, ...actor }),
    );
    expect(ended).toHaveLength(1);
    expect((await admissionsFor(CASHIER_B.id))[0]!.ended_at).toBeNull();
    // Called under tenant A's context for tenant B's user: RLS hides the row, so nothing ends.
    const cross = await runWithTenantContext(h().env.app, ctxA, (client) =>
      endAdmissionsForUser(client, { tenantId: TENANT_B, userId: CASHIER_B.id, trigger: "membership_revoked", ...actor }),
    );
    expect(cross).toEqual([]);
    expect((await admissionsFor(CASHIER_B.id))[0]!.ended_at).toBeNull();
  });

  it("a suspension ends nothing (it is not a trigger)", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    await h().admin.query(
      `INSERT INTO cashier_suspensions (tenant_id, store_id, user_id, status, changed_at, changed_by_user_id)
       VALUES ($1, $2, $3, 'suspended', now(), $4)
       ON CONFLICT (tenant_id, store_id, user_id) DO UPDATE SET status = 'suspended'`,
      [TENANT_A, STORE_A1, MUTABLE.id, MANAGER.id],
    );
    expect((await admissionsFor(MUTABLE.id))[0]!.ended_at).toBeNull();
    await h().admin.query("DELETE FROM cashier_suspensions WHERE user_id = $1", [MUTABLE.id]);
  });
});

// ===========================================================================
// Concurrency
// ===========================================================================
describe("concurrent revoke versus admit, renew and replay", () => {
  it("an admit that arrives while the revoke holds its locks waits, then is refused (never admitted past the end)", async () => {
    if (skipped()) return;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const revoke = revokeMutable(() => gate);
    await sleep(300); // the revoke has its locks and has not committed
    let settled = false;
    const admit = admitAs(DEV_A1, online(MUTABLE.id)).then((res) => {
      settled = true;
      return res;
    });
    await sleep(500);
    expect(settled).toBe(false); // blocked on the authorization lock
    release();
    await revoke;
    expectRefused(await admit);
    expect(await admissionsFor(MUTABLE.id)).toEqual([]);
  });

  it("a heartbeat (renew) racing the revoke waits, then is refused with the definitive `admission_ended` signal", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const revoke = revokeMutable(() => gate);
    await sleep(300);
    const heartbeat = admitAs(DEV_A1, online(MUTABLE.id));
    await sleep(300);
    release();
    await revoke;
    const res = await heartbeat;
    expect(res.status).toBe(403);
    expectSchema("RefusedError", res.body);
    expect((res.body as { error: { admission_ended?: string } }).error.admission_ended).toBe("authorization_revoked");
    expect((await admissionsFor(MUTABLE.id))[0]!.end_reason).toBe("authorization_revoked");
  });

  it("a replay of an idempotent admit after the end is refused, not replayed", async () => {
    if (skipped()) return;
    const body = online(MUTABLE.id);
    admitted(await admitAs(DEV_A1, body));
    await revokeMutable();
    const replay = await admitAs(DEV_A1, body);
    expect(replay.status).toBe(403);
  });
});

// ===========================================================================
// The definitive signal
// ===========================================================================
describe("the `admission_ended` signal", () => {
  it("is on this device's own ended admission; another device, and a cashier never admitted here, get the generic refusal", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    await revokeMutable();
    const own = await admitAs(DEV_A1, online(MUTABLE.id));
    expect(own.status).toBe(403);
    expectSchema("RefusedError", own.body);
    expect((own.body as { error: { admission_ended?: string } }).error.admission_ended).toBe("authorization_revoked");
    // A device of another store that never admitted this cashier learns nothing (uniform `refused`).
    const other = await admitAs(DEV_A2, online(MUTABLE.id));
    expectRefused(other);
    expect((other.body as { error: object }).error).not.toHaveProperty("admission_ended");
  });
});

// ===========================================================================
// Verifier R1 to R5 and the repair boundary
// ===========================================================================
interface Row {
  readonly createdAgoS: number;
  /** null: live. */
  readonly endedAgoS: number | null;
  readonly reason: string | null;
}

async function insertAdmission(row: Row, storeId: string = STORE_A1, deviceId: string = DEV_A1.id): Promise<string> {
  const id = randomUUID();
  await h().admin.query(
    `INSERT INTO cashier_admissions
       (id, tenant_id, store_id, user_id, device_id, mode, created_at, renewed_at, expires_at, ended_at, end_reason)
     VALUES ($1, $2, $3, $4, $5, 'online',
             now() - $6::int * interval '1 second', now() - $6::int * interval '1 second',
             now() - $6::int * interval '1 second' + interval '12 hours',
             CASE WHEN $7::int IS NULL THEN NULL ELSE now() - $7::int * interval '1 second' END, $8)`,
    [id, TENANT_A, storeId, MUTABLE.id, deviceId, row.createdAgoS, row.endedAgoS, row.reason],
  );
  return id;
}

const occurredAgo = (seconds: number): string => new Date(Date.now() - seconds * 1000).toISOString();

function verify(occurredAt: string) {
  return new PgOperatorAttributionVerifier(h().env.app).verify({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    deviceId: DEV_A1.id,
    userId: MUTABLE.id,
    occurredAt,
  });
}

const REVOKED_AT_30MIN = { createdAgoS: 3600, endedAgoS: 1800, reason: "authorization_revoked" } as const;

describe("operator attribution after an `authorization_revoked` end (R1 to R5)", () => {
  beforeEach(async () => {
    if (skipped()) return;
    // The cashier lost authorization: membership revoked, as the trigger leaves it.
    await h().admin.query("UPDATE memberships SET revoked_at = now() WHERE id = $1", [MUTABLE.membership]);
  });

  it("R2/R5: a sale before the boundary, covered by the revoked admission, is attributed although the membership is revoked, and audited as late (verified)", async () => {
    if (skipped()) return;
    const admissionId = await insertAdmission(REVOKED_AT_30MIN);
    expect(await verify(occurredAgo(2400))).toEqual({ ok: true });
    const r = await h().admin.query(
      `SELECT target_id, actor_user_id, metadata FROM audit_events
        WHERE action = 'pos.cashier_admission.late_sale_verified' AND occurred_at >= $1`,
      [testStart],
    );
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].target_id).toBe(admissionId);
    expect(r.rows[0].actor_user_id).toBe(MUTABLE.id);
  });

  it("R1: no tolerance past the boundary: 119 s after it is refused (a normal ended admission would accept it)", async () => {
    if (skipped()) return;
    await insertAdmission(REVOKED_AT_30MIN);
    expect(await verify(occurredAgo(1800 - 119))).toEqual({ ok: false, cause: "no_covering_admission" });
  });

  it("R1/R3: no tolerance before the admission's creation either: a claimed time 60 s before it is refused", async () => {
    if (skipped()) return;
    await insertAdmission(REVOKED_AT_30MIN);
    expect(await verify(occurredAgo(3600 + 60))).toEqual({ ok: false, cause: "no_covering_admission" });
  });

  it("R4: with no covering admission at all, the sale is refused as today (the POS then quarantines it)", async () => {
    if (skipped()) return;
    expect(await verify(occurredAgo(60))).toEqual({ ok: false, cause: "no_covering_admission" });
  });

  it("a normal ended admission keeps today's tolerance: 119 s past a device end is accepted for an eligible cashier", async () => {
    if (skipped()) return;
    await h().admin.query("UPDATE memberships SET revoked_at = NULL WHERE id = $1", [MUTABLE.membership]);
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    expect(await verify(occurredAgo(1800 - 119))).toEqual({ ok: true });
  });

  it("a normal covering admission keeps the full live recheck: revoked membership is refused", async () => {
    if (skipped()) return;
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    expect(await verify(occurredAgo(2400))).toEqual({ ok: false, cause: "membership_inactive" });
  });

  it("a mixed cover (a revoked and a normal admission both cover the instant EXACTLY) keeps the full live recheck", async () => {
    if (skipped()) return;
    await insertAdmission(REVOKED_AT_30MIN);
    await insertAdmission({ createdAgoS: 3000, endedAgoS: 1200, reason: "device_end" });
    expect(await verify(occurredAgo(2400))).toEqual({ ok: false, cause: "membership_inactive" });
  });

  it("a normal row that covers only through its 120 s tolerance does not turn a revoked cover into a full recheck", async () => {
    if (skipped()) return;
    // A device end 3550 s ago: its tolerance reaches 3430 s ago. The revoked admission began 3400 s ago and covers 3300 s ago exactly.
    await insertAdmission({ createdAgoS: 7200, endedAgoS: 3550, reason: "device_end" });
    await insertAdmission({ createdAgoS: 3400, endedAgoS: 1800, reason: "authorization_revoked" });
    expect(await verify(occurredAgo(3425))).toEqual({ ok: false, cause: "membership_inactive" }); // only the normal row's tolerance covers it
    expect(await verify(occurredAgo(3300))).toEqual({ ok: true }); // the revoked row covers exactly, no normal row does
  });

  it("R2: the store's own state is still evaluated: a deleted store refuses the pre-boundary sale", async () => {
    if (skipped()) return;
    await insertAdmission(REVOKED_AT_30MIN);
    await h().admin.query("UPDATE stores SET deleted_at = now() WHERE id = $1", [STORE_A1]);
    try {
      expect(await verify(occurredAgo(2400))).toEqual({ ok: false, cause: "store_inactive" });
    } finally {
      await h().admin.query("UPDATE stores SET deleted_at = NULL WHERE id = $1", [STORE_A1]);
    }
  });

  it("the repair boundary (R4): past the boundary with no later covering admission is not attributed; inside the window it is", async () => {
    if (skipped()) return;
    await insertAdmission(REVOKED_AT_30MIN);
    const past = (secondsAgo: number): Promise<boolean> =>
      runWithTenantContext(h().env.app, ctxA, (client) =>
        claimedTimeAfterAuthorizationBoundary(
          client,
          { tenantId: TENANT_A, storeId: STORE_A1, userId: MUTABLE.id },
          new Date(Date.now() - secondsAgo * 1000),
        ),
      );
    expect(await past(600)).toBe(true); // 10 min ago: after the boundary (30 min ago), nothing covers it
    expect(await past(2400)).toBe(false); // inside the revoked admission's own window
    expect(await past(7200)).toBe(false); // before the admission: not past a boundary
    await insertAdmission({ createdAgoS: 900, endedAgoS: null, reason: null }); // a later admission began 15 min ago
    expect(await past(600)).toBe(false);
  });

  it("the repair boundary is superseded by a re-grant: a later admission that has since ended no longer gates the gap after it", async () => {
    if (skipped()) return;
    await insertAdmission(REVOKED_AT_30MIN); // revoked 30 min ago
    // Re-admitted 20 min ago, ended normally 15 min ago: a claimed time 5 min ago has no cover, but the old revoke is superseded.
    await insertAdmission({ createdAgoS: 1200, endedAgoS: 900, reason: "device_end" });
    const past = await runWithTenantContext(h().env.app, ctxA, (client) =>
      claimedTimeAfterAuthorizationBoundary(
        client,
        { tenantId: TENANT_A, storeId: STORE_A1, userId: MUTABLE.id },
        new Date(Date.now() - 300 * 1000),
      ),
    );
    expect(past).toBe(false);
  });

  it("the repair boundary does not touch a cashier who never lost authorization at the store", async () => {
    if (skipped()) return;
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    const past = await runWithTenantContext(h().env.app, ctxA, (client) =>
      claimedTimeAfterAuthorizationBoundary(
        client,
        { tenantId: TENANT_A, storeId: STORE_A1, userId: MUTABLE.id },
        new Date(Date.now() - 600 * 1000),
      ),
    );
    expect(past).toBe(false);
  });
});

// ===========================================================================
// STORE_A3 stays untouched by this spec (the harness resets it)
// ===========================================================================
describe("fixtures", () => {
  it("the spec leaves the shared fixtures as it found them", async () => {
    if (skipped()) return;
    const r = await h().admin.query("SELECT deleted_at FROM stores WHERE id = ANY($1::uuid[])", [[STORE_A1, STORE_A2, STORE_A3]]);
    expect(r.rows.every((row) => row.deleted_at === null)).toBe(true);
  });
});
