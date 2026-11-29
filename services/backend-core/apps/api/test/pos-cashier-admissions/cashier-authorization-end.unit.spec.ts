/**
 * RT-1619 - ending cashier admissions on authorization loss (Docker-free).
 *
 * Drives the three entry points over a scripted fake `PoolClient` and pins what no database is needed for:
 * the ORDER of the locks (authorization lock first, then the cashier locks in ascending store id, then the clock),
 * which stores a change ends (only the ones the cashier no longer holds; a change that loses nothing ends nothing; an
 * already inactive store is not a membership loss), that a row past its expiry is still ended `authorization_revoked`
 * (the boundary is recorded), and that every authorization end writes one audit row with identifiers and categories
 * only. The concurrency
 * itself (revoke versus admit, renew, takeover, lazy expiry) is proven against real PostgreSQL in
 * `cashier-authorization-end.integration.spec.ts`.
 */
import type { PoolClient } from "pg";

import {
  endAdmissionsForStore,
  endAdmissionsForTenant,
  endAdmissionsForUser,
  lockStoreAuthorization,
} from "../../src/pos-cashier-admissions/cashier-authorization-end";

const TENANT = "0190f5a2-3b4c-7d8e-9f01-00000000a001";
const USER = "0190f5a2-3b4c-7d8e-9f01-00000000c001";
const OTHER_USER = "0190f5a2-3b4c-7d8e-9f01-00000000c002";
const STORE_A = "0190f5a2-3b4c-7d8e-9f01-00000000b001";
const STORE_B = "0190f5a2-3b4c-7d8e-9f01-00000000b002";
const ACTOR = "0190f5a2-3b4c-7d8e-9f01-00000000f001";
const AT = new Date("2026-11-28T10:00:00.000Z");

interface Script {
  /** Live (store, user) pairs, as the first and later reads return them. */
  live: Array<{ store_id: string; user_id: string }>;
  /** `authorizationLoss` facts per store: the eligibility row, or null for "no active membership". */
  eligibility: Record<string, { role_eligible: boolean; store_accessible: boolean; store_active?: boolean } | null>;
  /** RT-1621: stores where the user was admitted before but holds no live admission now. */
  past?: string[];
  /** RT-1621 review: stores whose live row a concurrent device end closed before the cashier lock was granted. */
  endedMeanwhile?: string[];
}

function fakeClient(script: Script) {
  const log: Array<{ kind: string; sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const text = sql.replace(/\s+/g, " ").trim();
    if (text.startsWith("SELECT pg_advisory_xact_lock")) {
      log.push({ kind: text.includes("_shared") ? "lock_shared" : "lock", sql: text, params });
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith("SELECT clock_timestamp()")) {
      log.push({ kind: "clock", sql: text, params });
      return { rows: [{ at: AT }], rowCount: 1 };
    }
    if (text.startsWith("SELECT DISTINCT store_id, user_id FROM cashier_admissions")) {
      log.push({ kind: "live", sql: text, params });
      const wanted = (row: { store_id: string; user_id: string }): boolean => {
        if (text.includes("user_id = $2")) return row.user_id === params[1];
        if (text.includes("store_id = $2")) return row.store_id === params[1];
        return true;
      };
      return { rows: script.live.filter(wanted), rowCount: 0 };
    }
    if (text.startsWith("SELECT DISTINCT store_id FROM cashier_admissions")) {
      log.push({ kind: "past", sql: text, params });
      const live = new Set(params[2] as string[]);
      return { rows: (script.past ?? []).filter((s) => !live.has(s)).map((store_id) => ({ store_id })), rowCount: 0 };
    }
    if (text.startsWith("INSERT INTO cashier_authorization_losses")) {
      log.push({ kind: "marker", sql: text, params });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes("FROM memberships m")) {
      log.push({ kind: "eligibility", sql: text, params });
      const facts = script.eligibility[String(params[1])];
      if (facts === null || facts === undefined) return { rows: [], rowCount: 0 };
      return {
        rows: [{ user_deleted: false, display_name: "x", store_active: true, ...facts }],
        rowCount: 1,
      };
    }
    if (text.startsWith("UPDATE cashier_admissions")) {
      log.push({ kind: "end", sql: text, params });
      if ((script.endedMeanwhile ?? []).includes(String(params[1]))) return { rows: [], rowCount: 0 };
      const key = `${String(params[1])}:${String(params[2])}`;
      return {
        rows: [
          {
            id: `adm-${key}`,
            store_id: params[1],
            user_id: params[2],
            device_id: "dev-1",
          },
        ],
        rowCount: 1,
      };
    }
    if (text.startsWith("INSERT INTO audit_events")) {
      log.push({ kind: "audit", sql: text, params });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected SQL: ${text}`);
  });
  return { client: { query } as unknown as PoolClient, log };
}

const kinds = (log: Array<{ kind: string }>): string[] => log.map((entry) => entry.kind);
const auditRows = (log: Array<{ kind: string; params: unknown[] }>) => log.filter((e) => e.kind === "audit");

describe("endAdmissionsForUser", () => {
  it("takes the user lock, then the cashier locks in ascending store id, then the clock, then ends", async () => {
    // The live read returns B before A on purpose: the lock order must not follow the read order.
    const { client, log } = fakeClient({
      live: [
        { store_id: STORE_B, user_id: USER },
        { store_id: STORE_A, user_id: USER },
      ],
      eligibility: { [STORE_A]: null, [STORE_B]: null },
    });
    const ended = await endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_revoked",
      actorUserId: ACTOR,
      requestId: null,
    });
    expect(kinds(log)).toEqual([
      "lock", // the user's authorization lock, exclusive
      "live",
      "lock", // cashier lock, store A
      "lock", // cashier lock, store B
      "clock",
      "eligibility",
      "end",
      "audit",
      "eligibility",
      "end",
      "audit",
      "past", // RT-1621: stores with no live admission, read under the same user lock
    ]);
    const locks = log.filter((e) => e.kind === "lock").map((e) => e.params[0]);
    expect(locks).toEqual([
      `cashier_authz:user:${TENANT}:${USER}`,
      `cashier_admission:${TENANT}:${STORE_A}:${USER}`,
      `cashier_admission:${TENANT}:${STORE_B}:${USER}`,
    ]);
    expect(ended.map((e) => e.storeId)).toEqual([STORE_A, STORE_B]);
  });

  it("ends only the stores the cashier no longer holds: a role change keeps nothing, a store-access change keeps A", async () => {
    const { client, log } = fakeClient({
      live: [
        { store_id: STORE_A, user_id: USER },
        { store_id: STORE_B, user_id: USER },
      ],
      // Store A is still accessible and the role is still `store_staff`; store B lost its access.
      eligibility: {
        [STORE_A]: { role_eligible: true, store_accessible: true },
        [STORE_B]: { role_eligible: true, store_accessible: false },
      },
    });
    const ended = await endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_updated",
      actorUserId: ACTOR,
      requestId: null,
    });
    expect(ended.map((e) => e.storeId)).toEqual([STORE_B]);
    expect(log.filter((e) => e.kind === "end")).toHaveLength(1);
    const [audit] = auditRows(log);
    expect(audit!.params[3]).toBe(STORE_B);
  });

  it("a change that loses nothing ends nothing and writes no audit row", async () => {
    const { client, log } = fakeClient({
      live: [{ store_id: STORE_A, user_id: USER }],
      eligibility: { [STORE_A]: { role_eligible: true, store_accessible: true } },
    });
    const ended = await endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_updated",
      actorUserId: ACTOR,
      requestId: null,
    });
    expect(ended).toEqual([]);
    expect(kinds(log)).not.toContain("end");
    expect(kinds(log)).not.toContain("audit");
  });

  it("a profile gap is not a loss of authorization (the identity link is never read)", async () => {
    // `authorizationLoss` reads the membership facts only; a cashier with no display name stays admitted.
    const { client } = fakeClient({
      live: [{ store_id: STORE_A, user_id: USER }],
      eligibility: { [STORE_A]: { role_eligible: true, store_accessible: true } },
    });
    expect(
      await endAdmissionsForUser(client, {
        tenantId: TENANT,
        userId: USER,
        trigger: "membership_updated",
        actorUserId: null,
        requestId: null,
      }),
    ).toEqual([]);
  });

  it("a user with no live admission takes the user lock and ends nothing", async () => {
    const { client, log } = fakeClient({ live: [], eligibility: {} });
    expect(
      await endAdmissionsForUser(client, {
        tenantId: TENANT,
        userId: USER,
        trigger: "membership_revoked",
        actorUserId: ACTOR,
        requestId: null,
      }),
    ).toEqual([]);
    expect(kinds(log)).toEqual(["lock", "live", "clock", "past"]);
  });

  it("only the named user's admissions are read: another cashier of the tenant is untouched", async () => {
    const { client, log } = fakeClient({
      live: [
        { store_id: STORE_A, user_id: USER },
        { store_id: STORE_A, user_id: OTHER_USER },
      ],
      eligibility: { [STORE_A]: null },
    });
    const ended = await endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_revoked",
      actorUserId: ACTOR,
      requestId: null,
    });
    expect(ended.map((e) => e.userId)).toEqual([USER]);
    expect(log.filter((e) => e.kind === "end").every((e) => e.params[2] === USER)).toBe(true);
  });

  it("a row past its expiry but not yet ended still records the boundary: `authorization_revoked`, audited and returned", async () => {
    // RT-1619 review: stamping such a row `expired` left no boundary for the quarantine repair to read.
    const { client, log } = fakeClient({
      live: [{ store_id: STORE_A, user_id: USER }],
      eligibility: { [STORE_A]: null },
    });
    const ended = await endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_revoked",
      actorUserId: ACTOR,
      requestId: null,
    });
    expect(ended.map((e) => e.storeId)).toEqual([STORE_A]);
    expect(kinds(log)).toContain("audit");
    // One statement, the single clock reading, the one reason whatever the row's expiry.
    const end = log.find((e) => e.kind === "end")!;
    expect(end.sql).toContain("SET ended_at = $4::timestamptz, end_reason = 'authorization_revoked'");
    expect(end.sql).not.toContain("'expired'");
    expect(end.params[3]).toBe(AT);
  });

  it("an already inactive store is not a loss through a membership change: a no-loss update there ends nothing", async () => {
    // RT-1619 review: the store's own state belongs to the store-deletion path, not to a membership trigger.
    const { client, log } = fakeClient({
      live: [{ store_id: STORE_A, user_id: USER }],
      eligibility: { [STORE_A]: { role_eligible: true, store_accessible: true, store_active: false } },
    });
    const ended = await endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_updated",
      actorUserId: ACTOR,
      requestId: null,
    });
    expect(ended).toEqual([]);
    expect(kinds(log)).not.toContain("end");
  });

  it("the audit row names the actor, the cashier, the store, the device, the trigger and the cause, and nothing else", async () => {
    const { client, log } = fakeClient({
      live: [{ store_id: STORE_A, user_id: USER }],
      eligibility: { [STORE_A]: { role_eligible: false, store_accessible: true } },
    });
    await endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_updated",
      actorUserId: ACTOR,
      requestId: "0190f5a2-3b4c-7d8e-9f01-0000000000aa",
    });
    const [audit] = auditRows(log);
    expect(audit!.params[1]).toBe(ACTOR);
    expect(audit!.params[2]).toBe(TENANT);
    expect(audit!.params[3]).toBe(STORE_A);
    expect(audit!.params[4]).toBe("pos.cashier_admission.ended_authorization_revoked");
    expect(audit!.params[5]).toBe(`adm-${STORE_A}:${USER}`);
    expect(JSON.parse(String(audit!.params[7]))).toEqual({
      user_id: USER,
      device_id: "dev-1",
      trigger: "membership_updated",
      cause: "role_ineligible",
    });
  });

  it("a failure in the middle propagates (the caller's transaction rolls every end back)", async () => {
    const { client } = fakeClient({
      live: [
        { store_id: STORE_A, user_id: USER },
        { store_id: STORE_B, user_id: USER },
      ],
      eligibility: { [STORE_A]: null },
    });
    // Store B has no scripted facts: the fake still answers "no membership"; make the audit insert throw instead.
    (client.query as jest.Mock).mockImplementationOnce(async () => ({ rows: [], rowCount: 1 })); // user lock
    const original = (client.query as jest.Mock).getMockImplementation()!;
    (client.query as jest.Mock).mockImplementation(async (sql: string, params?: unknown[]) => {
      if (String(sql).includes("INSERT INTO audit_events")) throw new Error("audit write failed");
      return original(sql, params);
    });
    await expect(
      endAdmissionsForUser(client, {
        tenantId: TENANT,
        userId: USER,
        trigger: "membership_revoked",
        actorUserId: ACTOR,
        requestId: null,
      }),
    ).rejects.toThrow("audit write failed");
  });
});

describe("endAdmissionsForStore", () => {
  it("takes the store lock, then the cashier locks sorted by user, ends every live admission and audits each", async () => {
    const { client, log } = fakeClient({
      live: [
        { store_id: STORE_A, user_id: OTHER_USER },
        { store_id: STORE_A, user_id: USER },
        { store_id: STORE_B, user_id: USER },
      ],
      eligibility: {},
    });
    const ended = await endAdmissionsForStore(client, { tenantId: TENANT, storeId: STORE_A, actorUserId: ACTOR, requestId: null });
    const locks = log.filter((e) => e.kind === "lock").map((e) => e.params[0]);
    expect(locks).toEqual([
      `cashier_authz:store:${TENANT}:${STORE_A}`,
      `cashier_admission:${TENANT}:${STORE_A}:${USER}`,
      `cashier_admission:${TENANT}:${STORE_A}:${OTHER_USER}`,
    ]);
    // Store B's cashier is not at the deleted store.
    expect(ended.map((e) => `${e.storeId}:${e.userId}`).sort()).toEqual(
      [`${STORE_A}:${USER}`, `${STORE_A}:${OTHER_USER}`].sort(),
    );
    expect(JSON.parse(String(auditRows(log)[0]!.params[7])).trigger).toBe("store_deleted");
    // No eligibility read: a deleted store ends every admission whatever the cashier's own eligibility.
    expect(kinds(log)).not.toContain("eligibility");
  });
});

describe("endAdmissionsForTenant", () => {
  it("takes the tenant lock EXCLUSIVE first (no admit is in flight after it), reads the live set once, ends all and audits each", async () => {
    const { client, log } = fakeClient({
      live: [
        { store_id: STORE_B, user_id: USER },
        { store_id: STORE_A, user_id: OTHER_USER },
      ],
      eligibility: {},
    });
    const ended = await endAdmissionsForTenant(client, { tenantId: TENANT, actorUserId: null, requestId: null });
    const locks = log.filter((e) => e.kind === "lock").map((e) => e.params[0]);
    expect(locks).toEqual([
      `cashier_authz:tenant:${TENANT}`,
      `cashier_admission:${TENANT}:${STORE_A}:${OTHER_USER}`,
      `cashier_admission:${TENANT}:${STORE_B}:${USER}`,
    ]);
    expect(ended).toHaveLength(2);
    expect(JSON.parse(String(auditRows(log)[0]!.params[7])).trigger).toBe("tenant_deleted");
    // The tenant lock is taken BEFORE the live set is read: a read first could miss an admit still in flight.
    expect(kinds(log).indexOf("lock")).toBeLessThan(kinds(log).indexOf("live"));
    expect(log.filter((e) => e.kind === "live")).toHaveLength(1);
  });
});

describe("lockStoreAuthorization", () => {
  it("takes the store's authorization lock EXCLUSIVE (a store deletion calls it before the stores row lock)", async () => {
    const { client, log } = fakeClient({ live: [], eligibility: {} });
    await lockStoreAuthorization(client, TENANT, STORE_A);
    expect(log.map((e) => e.params[0])).toEqual([`cashier_authz:store:${TENANT}:${STORE_A}`]);
  });
});

describe("RT-1621: a loss at a store with no live admission is recorded as a marker", () => {
  const update = (client: PoolClient) =>
    endAdmissionsForUser(client, {
      tenantId: TENANT,
      userId: USER,
      trigger: "membership_updated",
      actorUserId: ACTOR,
      requestId: null,
    });
  const markers = (log: Array<{ kind: string; params: unknown[] }>) => log.filter((e) => e.kind === "marker");

  it("writes one marker per lost store, at the same clock reading as the ends, with the loss cause", async () => {
    const { client, log } = fakeClient({
      live: [{ store_id: STORE_A, user_id: USER }],
      past: [STORE_A, STORE_B],
      eligibility: {
        [STORE_A]: { role_eligible: false, store_accessible: true },
        [STORE_B]: { role_eligible: true, store_accessible: false },
      },
    });
    const ended = await update(client);
    // Store A had a live admission: it is ended (the ended row is the boundary), no marker.
    expect(ended.map((e) => e.storeId)).toEqual([STORE_A]);
    // Store B had none: one marker, at the end's clock reading.
    expect(markers(log).map((e) => e.params)).toEqual([[TENANT, STORE_B, USER, AT, "store_not_accessible"]]);
    const past = log.find((e) => e.kind === "past")!;
    expect(past.params).toEqual([TENANT, USER, [STORE_A]]);
  });

  it("writes a role loss as `role_ineligible`", async () => {
    const { client, log } = fakeClient({
      live: [],
      past: [STORE_A],
      eligibility: { [STORE_A]: { role_eligible: false, store_accessible: true } },
    });
    await update(client);
    expect(markers(log).map((e) => e.params[4])).toEqual(["role_ineligible"]);
  });

  it("writes nothing for a change that loses nothing", async () => {
    const { client, log } = fakeClient({
      live: [],
      past: [STORE_A],
      eligibility: { [STORE_A]: { role_eligible: true, store_accessible: true } },
    });
    await update(client);
    expect(markers(log)).toEqual([]);
  });

  it("writes nothing for a loss the membership itself records (revoked: `revoked_at`) or an inactive store", async () => {
    const { client, log } = fakeClient({
      live: [],
      past: [STORE_A, STORE_B],
      eligibility: { [STORE_A]: null, [STORE_B]: { role_eligible: true, store_accessible: true, store_active: false } },
    });
    await update(client);
    expect(markers(log)).toEqual([]);
  });

  it("a live row a device end closed while the change waited for the cashier lock still gets a marker (review race)", async () => {
    // The live read saw store A; a concurrent device end (cashier lock only) committed first, so the end matched no
    // row. Without a marker, store A would have neither an `authorization_revoked` end nor a marker.
    const { client, log } = fakeClient({
      live: [{ store_id: STORE_A, user_id: USER }],
      past: [STORE_A],
      endedMeanwhile: [STORE_A],
      eligibility: { [STORE_A]: { role_eligible: false, store_accessible: true } },
    });
    expect(await update(client)).toEqual([]);
    expect(markers(log).map((e) => [e.params[1], e.params[4]])).toEqual([[STORE_A, "role_ineligible"]]);
    expect(log.find((e) => e.kind === "past")!.params).toEqual([TENANT, USER, []]);
  });

  it("reads no past store and writes nothing for a user never admitted anywhere", async () => {
    const { client, log } = fakeClient({ live: [], past: [], eligibility: {} });
    await update(client);
    expect(kinds(log)).toEqual(["lock", "live", "clock", "past"]);
  });
});
