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
  MANAGER_ROLE_A,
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
  await admin.query("DELETE FROM store_access WHERE membership_id = $1", [MUTABLE.membership]);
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

/**
 * A revoke that ends the admissions and then HOLDS its transaction (and its locks) open: `ready` resolves once the end
 * has run, `release` lets it commit, `done` settles when it has. An explicit signal, not a sleep.
 */
function holdRevoke(): { ready: Promise<void>; release: () => void; done: Promise<unknown> } {
  let signalReady!: () => void;
  const ready = new Promise<void>((resolve) => {
    signalReady = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = revokeMutable(async () => {
    signalReady();
    await gate;
  });
  // A revoke that fails before `ready` must not leave the test waiting forever.
  done.catch(() => signalReady());
  return { ready, release, done };
}

/** Start an admit NOW (supertest is lazy until `.then`) and expose whether it has settled. */
function startRequest(device: typeof DEV_A1) {
  let isSettled = false;
  const promise = admitAs(device, online(MUTABLE.id)).then((res) => {
    isSettled = true;
    return res;
  });
  return { promise, settled: (): boolean => isSettled };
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
      // MUTABLE starts with `all` and no grant rows: grant A1, then narrow to `specific`, so only A2 is lost.
      await client.query(
        "INSERT INTO store_access (membership_id, store_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [MUTABLE.membership, STORE_A1, TENANT_A],
      );
      await client.query("UPDATE memberships SET store_access_kind = 'specific' WHERE id = $1", [MUTABLE.membership]);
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
    const held = holdRevoke();
    let admit: ReturnType<typeof startRequest> | null = null;
    try {
      await held.ready; // the revoke has ended the admissions and holds its locks, uncommitted
      admit = startRequest(DEV_A1);
      await sleep(500);
      expect(admit.settled()).toBe(false); // blocked on the authorization lock
    } finally {
      held.release();
      await held.done;
    }
    expectRefused(await admit!.promise);
    expect(await admissionsFor(MUTABLE.id)).toEqual([]);
  });

  it("a heartbeat (renew) racing the revoke waits, then is refused with the definitive `admission_ended` signal", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    const held = holdRevoke();
    let heartbeat: ReturnType<typeof startRequest> | null = null;
    try {
      await held.ready;
      heartbeat = startRequest(DEV_A1); // started now, not when first awaited
      await sleep(500);
      expect(heartbeat.settled()).toBe(false); // the renewal waits on the revoke's locks
    } finally {
      held.release();
      await held.done;
    }
    const res = await heartbeat!.promise;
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
  /** Default: 12 h after creation. */
  readonly expiresAgoS?: number;
}

async function insertAdmission(row: Row, storeId: string = STORE_A1, deviceId: string = DEV_A1.id): Promise<string> {
  const id = randomUUID();
  await h().admin.query(
    `INSERT INTO cashier_admissions
       (id, tenant_id, store_id, user_id, device_id, mode, created_at, renewed_at, expires_at, ended_at, end_reason)
     VALUES ($1, $2, $3, $4, $5, 'online',
             now() - $6::int * interval '1 second', now() - $6::int * interval '1 second',
             COALESCE(now() - $9::int * interval '1 second', now() - $6::int * interval '1 second' + interval '12 hours'),
             CASE WHEN $7::int IS NULL THEN NULL ELSE now() - $7::int * interval '1 second' END, $8)`,
    [id, TENANT_A, storeId, MUTABLE.id, deviceId, row.createdAgoS, row.endedAgoS, row.reason, row.expiresAgoS ?? null],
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
    // A device end 3450 s ago: its tolerance reaches 3330 s ago. The revoked admission began 3400 s ago.
    await insertAdmission({ createdAgoS: 7200, endedAgoS: 3450, reason: "device_end" });
    await insertAdmission({ createdAgoS: 3400, endedAgoS: 1800, reason: "authorization_revoked" });
    // 3425 s ago: before the revoked admission began, so ONLY the normal row's tolerance covers it -> full recheck.
    expect(await verify(occurredAgo(3425))).toEqual({ ok: false, cause: "membership_inactive" });
    // 3350 s ago: the revoked row covers it exactly AND the normal row's tolerance overlaps it -> the revoked cover decides.
    expect(await verify(occurredAgo(3350))).toEqual({ ok: true });
  });

  it("the bypass needs the revoked admission itself within the age limit: a stale one does not skip the live recheck", async () => {
    if (skipped()) return;
    const age = 7 * 24 * 3600;
    // Revoked admission that ended just past the age limit and covers the claim exactly.
    await insertAdmission({ createdAgoS: age + 600, endedAgoS: age + 30, reason: "authorization_revoked" });
    // A fresh normal admission whose start tolerance (120 s) reaches back over the claim.
    await insertAdmission({ createdAgoS: age - 29, endedAgoS: null, reason: null });
    expect(await verify(occurredAgo(age + 31))).toEqual({ ok: false, cause: "membership_inactive" });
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

  it("R1: a row that expired less than 120 s before the loss keeps its expiry tolerance only UP TO the boundary", async () => {
    if (skipped()) return;
    // Expired 1860 s ago, ended by the loss 1800 s ago: the tolerance would reach 1740 s ago without the cap.
    await insertAdmission({ createdAgoS: 7200, expiresAgoS: 1860, endedAgoS: 1800, reason: "authorization_revoked" });
    expect(await verify(occurredAgo(1850))).toEqual({ ok: true }); // after expiry, inside tolerance, before the boundary
    expect(await verify(occurredAgo(1790))).toEqual({ ok: false, cause: "no_covering_admission" }); // past the boundary
  });

  it("the repair: a role lost while the cashier held NO live admission leaves no recorded time, so only a covering admission counts", async () => {
    if (skipped()) return;
    // Membership live, role moved away from store_staff; the cashier's admission had ended normally before that.
    await h().admin.query("UPDATE memberships SET revoked_at = NULL, role_id = $2 WHERE id = $1", [MUTABLE.membership, MANAGER_ROLE_A]);
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    const past = (secondsAgo: number): Promise<boolean> =>
      runWithTenantContext(h().env.app, ctxA, (client) =>
        claimedTimeAfterAuthorizationBoundary(
          client,
          { tenantId: TENANT_A, storeId: STORE_A1, userId: MUTABLE.id },
          new Date(Date.now() - secondsAgo * 1000),
        ),
      );
    expect(await past(600)).toBe(true); // no admission covers it and the role is gone now: refused
    expect(await past(2400)).toBe(false); // inside the ended admission's window: server evidence
    expect(await past(7200)).toBe(false); // before any admission here: no evidence either way, membership rule as before
  });

  it("the repair: a user never admitted at the store (an owner named on a sale) keeps the membership-only rule", async () => {
    if (skipped()) return;
    await h().admin.query("UPDATE memberships SET revoked_at = NULL, role_id = $2 WHERE id = $1", [MUTABLE.membership, MANAGER_ROLE_A]);
    const past = await runWithTenantContext(h().env.app, ctxA, (client) =>
      claimedTimeAfterAuthorizationBoundary(
        client,
        { tenantId: TENANT_A, storeId: STORE_A1, userId: MUTABLE.id },
        new Date(Date.now() - 600 * 1000),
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
// RT-1621: a loss at a store with no live admission is recorded as a marker
// ===========================================================================
describe("RT-1621: authorization-loss markers (RT-1620 option 4)", () => {
  /** Change MUTABLE's membership in ONE tenant transaction and run the ender, as `MembershipsService.update` does. */
  function updateMutable(change: (client: PoolClient) => Promise<unknown>, after?: (client: PoolClient) => Promise<void>) {
    return runWithTenantContext(h().env.app, ctxA, async (client) => {
      await change(client);
      const ended = await endAdmissionsForUser(client, {
        tenantId: TENANT_A,
        userId: MUTABLE.id,
        trigger: "membership_updated",
        ...actor,
      });
      if (after) await after(client);
      return ended;
    });
  }
  const toManager = (client: PoolClient) =>
    client.query("UPDATE memberships SET role_id = $2 WHERE id = $1", [MUTABLE.membership, MANAGER_ROLE_A]);

  async function staffRole(): Promise<string> {
    const r = await h().admin.query<{ role_id: string }>("SELECT role_id FROM memberships WHERE id = $1", [MUTABLE.membership]);
    return r.rows[0]!.role_id;
  }

  async function markers(): Promise<Array<{ store_id: string; lost_at: Date; cause: string }>> {
    const r = await h().admin.query(
      "SELECT store_id, lost_at, cause FROM cashier_authorization_losses WHERE user_id = $1 ORDER BY store_id, lost_at",
      [MUTABLE.id],
    );
    return r.rows;
  }

  /** A live admission of MUTABLE created at an absolute instant (database clock), for exact boundary timing. */
  async function admissionAt(createdAt: Date): Promise<void> {
    await h().admin.query(
      `INSERT INTO cashier_admissions
         (id, tenant_id, store_id, user_id, device_id, mode, created_at, renewed_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'online', $6, $6, $6::timestamptz + interval '12 hours')`,
      [randomUUID(), TENANT_A, STORE_A1, MUTABLE.id, DEV_A1.id, createdAt],
    );
  }

  const pastBoundary = (claimedAt: Date): Promise<boolean> =>
    runWithTenantContext(h().env.app, ctxA, (client) =>
      claimedTimeAfterAuthorizationBoundary(client, { tenantId: TENANT_A, storeId: STORE_A1, userId: MUTABLE.id }, claimedAt),
    );
  const plus = (at: Date, ms: number): Date => new Date(at.getTime() + ms);

  it("matrix 1 and 3: a role lost with no live admission, then restored with no new admission: the gap and the time after the restore are refused; before the loss is not", async () => {
    if (skipped()) return;
    const staff = await staffRole();
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    expect(await updateMutable(toManager)).toEqual([]); // nothing live to end
    const [marker, ...rest] = await markers();
    expect(rest).toEqual([]);
    expect(marker).toMatchObject({ store_id: STORE_A1, cause: "role_ineligible" });
    // Restore the role: the live check no longer sees any loss, the marker still does.
    await h().admin.query("UPDATE memberships SET role_id = $2 WHERE id = $1", [MUTABLE.membership, staff]);
    expect(await pastBoundary(plus(marker!.lost_at, 1))).toBe(true); // inside the gap
    expect(await pastBoundary(plus(marker!.lost_at, 60_000))).toBe(true); // after the restore, no new admission
    expect(await pastBoundary(plus(marker!.lost_at, -60_000))).toBe(false); // before the loss
  });

  it("matrix 2: a new admission after the restore lifts the boundary after it, and the gap before it stays refused", async () => {
    if (skipped()) return;
    const staff = await staffRole();
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    await updateMutable(toManager);
    const [marker] = await markers();
    await h().admin.query("UPDATE memberships SET role_id = $2 WHERE id = $1", [MUTABLE.membership, staff]);
    await admissionAt(plus(marker!.lost_at, 2_000));
    expect(await pastBoundary(plus(marker!.lost_at, 1_000))).toBe(true); // the gap
    expect(await pastBoundary(plus(marker!.lost_at, 3_000))).toBe(false); // after the new admission
  });

  it("a store-access loss is recorded only at the store lost, as `store_not_accessible`", async () => {
    if (skipped()) return;
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" }, STORE_A1, DEV_A1.id);
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" }, STORE_A2, DEV_A2.id);
    await updateMutable(async (client) => {
      await client.query(
        "INSERT INTO store_access (membership_id, store_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [MUTABLE.membership, STORE_A1, TENANT_A],
      );
      await client.query("UPDATE memberships SET store_access_kind = 'specific' WHERE id = $1", [MUTABLE.membership]);
    });
    expect((await markers()).map((m) => [m.store_id, m.cause])).toEqual([[STORE_A2, "store_not_accessible"]]);
  });

  it("matrix 4: a loss with a live admission ends it and writes no marker (the ended admission is the boundary)", async () => {
    if (skipped()) return;
    admitted(await admitAs(DEV_A1, online(MUTABLE.id)));
    const ended = await updateMutable(toManager);
    expect(ended).toHaveLength(1);
    expect(await markers()).toEqual([]);
  });

  it("matrix 5: a user never admitted at the store gets no marker and keeps the membership-only rule", async () => {
    if (skipped()) return;
    await updateMutable(toManager);
    expect(await markers()).toEqual([]);
  });

  it("matrix 6: a change that loses nothing writes nothing, and a repeated change while the loss lasts writes one marker", async () => {
    if (skipped()) return;
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    await updateMutable(async () => undefined); // the same role: no loss
    expect(await markers()).toEqual([]);
    await updateMutable(toManager);
    await updateMutable(toManager); // still lost, not superseded: no second marker
    expect(await markers()).toHaveLength(1);
  });

  it("a backward clock step cannot hide a loss: a marker LATER than the new loss does not suppress it (CodeRabbit, PR #945)", async () => {
    if (skipped()) return;
    const staff = await staffRole();
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    // An earlier loss whose marker the clock placed AFTER the instant of the next loss (the clock then stepped back),
    // already restored, with no admission since.
    await h().admin.query(
      `INSERT INTO cashier_authorization_losses (tenant_id, store_id, user_id, lost_at, cause)
       VALUES ($1, $2, $3, clock_timestamp() + interval '1 hour', 'role_ineligible')`,
      [TENANT_A, STORE_A1, MUTABLE.id],
    );
    await updateMutable(toManager);
    const all = await markers();
    expect(all).toHaveLength(2); // the new loss is written although a later marker exists
    const [newLoss] = all;
    await h().admin.query("UPDATE memberships SET role_id = $2 WHERE id = $1", [MUTABLE.membership, staff]);
    // Between the new loss and the later marker: only the new marker bounds it.
    expect(await pastBoundary(plus(newLoss!.lost_at, 1_000))).toBe(true);
  });

  it("matrix 7: tenant B can neither read nor write tenant A's markers (FORCE RLS on the domain pool)", async () => {
    if (skipped()) return;
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    await updateMutable(toManager);
    expect(await markers()).toHaveLength(1);
    const ctxB = { tenantId: TENANT_B, isPlatformAdmin: false };
    const seen = await runWithTenantContext(h().env.app, ctxB, (client) =>
      client.query("SELECT 1 FROM cashier_authorization_losses"),
    );
    expect(seen.rows).toEqual([]);
    await expect(
      runWithTenantContext(h().env.app, ctxB, (client) =>
        client.query(
          "INSERT INTO cashier_authorization_losses (tenant_id, store_id, user_id, lost_at, cause) VALUES ($1, $2, $3, now(), 'role_ineligible')",
          [TENANT_A, STORE_A1, MUTABLE.id],
        ),
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  it("matrix 8: an admit racing the change waits for the user lock, then is refused, and the marker stays", async () => {
    if (skipped()) return;
    await insertAdmission({ createdAgoS: 3600, endedAgoS: 1800, reason: "device_end" });
    let signalReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      signalReady = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const done = updateMutable(toManager, async () => {
      signalReady();
      await gate;
    });
    done.catch(() => signalReady());
    await ready;
    let admit: ReturnType<typeof startRequest> | undefined;
    try {
      admit = startRequest(DEV_A1);
      await sleep(300);
      expect(admit.settled()).toBe(false); // held by the change's user lock
    } finally {
      // Never leave the change's transaction (and its membership row lock) open for afterEach's reset.
      release();
      await done;
    }
    expectRefused(await admit.promise);
    expect(await markers()).toHaveLength(1); // the refused admit added no admission that would supersede it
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
