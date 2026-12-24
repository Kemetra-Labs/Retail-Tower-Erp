/**
 * Docker-free unit tests for `runWithTenantContext` and `readTenantContext`.
 *
 * Covers: input validation, happy-path lifecycle, GUC param encoding,
 * error/rollback path, swallowed-rollback-error path, return-value
 * propagation, client release in all paths, and readTenantContext
 * null-coalesce branches.
 *
 * NOT covered here (deferred to the integration suite in tenant-context.spec.ts):
 *   - Actual GUC persistence and leak prevention — requires real Postgres
 *     transaction semantics.
 *   - RLS row isolation — unit mocks cannot substitute for PostgreSQL RLS.
 *   - Concurrent safety (`pg_sleep` overlap).
 *
 * EXPLICIT EXCLUSION: RLS enforcement is NOT verified by these unit tests.
 */
import type { Pool, PoolClient } from "pg";
import {
  isCommitOutcomeUnknown,
  readTenantContext,
  runWithTenantContext,
} from "../../src/middleware/tenant-context";

const TENANT_A = "0a000000-0000-7000-8000-00000000a001";

// ---------------------------------------------------------------------------
// Mock factory
// ---------------------------------------------------------------------------

function makeClient(overrides: Partial<{ queryImpl: jest.Mock; releaseImpl: jest.Mock }> = {}) {
  const query = overrides.queryImpl ?? jest.fn().mockResolvedValue({ rows: [] });
  const release = overrides.releaseImpl ?? jest.fn();
  const client = { query, release } as unknown as PoolClient;
  return { client, query, release };
}

function makePool(client: PoolClient) {
  return {
    connect: jest.fn().mockResolvedValue(client),
  } as unknown as Pool;
}

// ---------------------------------------------------------------------------
// TC-U1 through TC-U8 — input validation (throws before pool.connect())
// ---------------------------------------------------------------------------

describe("runWithTenantContext — the transaction it begins", () => {
  it.each([
    ["the default", undefined, "BEGIN"],
    ["oneSnapshot", { oneSnapshot: true }, "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY"],
  ])("%s", async (_name, options, begin) => {
    const { client, query } = makeClient();
    await runWithTenantContext(makePool(client), { tenantId: TENANT_A, isPlatformAdmin: false }, async () => undefined, options);
    expect(query.mock.calls[0]).toEqual([begin]);
  });
});

describe("runWithTenantContext — input validation", () => {
  const { client } = makeClient();
  const pool = makePool(client);

  it("TC-U1: rejects invalid tenantId string before pool.connect()", async () => {
    await expect(
      runWithTenantContext(pool, { tenantId: "not-a-uuid", isPlatformAdmin: false }, async () => undefined),
    ).rejects.toThrow(/UUID/i);
    expect((pool.connect as jest.Mock)).not.toHaveBeenCalled();
  });

  it("TC-U2: rejects empty string tenantId before pool.connect()", async () => {
    await expect(
      runWithTenantContext(pool, { tenantId: "", isPlatformAdmin: false }, async () => undefined),
    ).rejects.toThrow(/UUID/i);
    expect((pool.connect as jest.Mock)).not.toHaveBeenCalled();
  });

  it("TC-U3: rejects non-string tenantId (number) before pool.connect()", async () => {
    await expect(
      runWithTenantContext(
        pool,
        // @ts-expect-error — testing the runtime guard
        { tenantId: 42, isPlatformAdmin: false },
        async () => undefined,
      ),
    ).rejects.toThrow(/UUID/i);
    expect((pool.connect as jest.Mock)).not.toHaveBeenCalled();
  });

  it("TC-U4: accepts tenantId null (skips UUID check)", async () => {
    const { client: c } = makeClient();
    const p = makePool(c);
    await expect(
      runWithTenantContext(p, { tenantId: null, isPlatformAdmin: true }, async () => undefined),
    ).resolves.toBeUndefined();
  });

  it.each([
    ["TC-U5: accepts valid UUID tenantId", { tenantId: TENANT_A, isPlatformAdmin: false }],
    ["TC-U7: accepts isPlatformAdmin true", { tenantId: TENANT_A, isPlatformAdmin: true }],
    ["TC-U8: accepts isPlatformAdmin false", { tenantId: TENANT_A, isPlatformAdmin: false }],
  ])("%s", async (_label, ctx) => {
    const { client: c } = makeClient();
    const p = makePool(c);
    await expect(runWithTenantContext(p, ctx, async () => undefined)).resolves.toBeUndefined();
  });

  it("TC-U6: rejects non-boolean isPlatformAdmin before pool.connect()", async () => {
    await expect(
      runWithTenantContext(
        pool,
        // @ts-expect-error — testing the runtime guard
        { tenantId: TENANT_A, isPlatformAdmin: "yes" },
        async () => undefined,
      ),
    ).rejects.toThrow(/boolean/i);
    expect((pool.connect as jest.Mock)).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// TC-U9 — happy path lifecycle
// ---------------------------------------------------------------------------

describe("runWithTenantContext — happy path lifecycle", () => {
  it("TC-U9: begins transaction, sets context GUCs, runs work, commits, releases client", async () => {
    const { client, query, release } = makeClient();
    const pool = makePool(client);
    const work = jest.fn().mockResolvedValue("result");

    await runWithTenantContext(pool, { tenantId: TENANT_A, isPlatformAdmin: false }, work);

    // Transaction lifecycle — BEGIN is first, COMMIT is last query call
    expect(query.mock.calls[0][0]).toBe("BEGIN");
    const lastCall = query.mock.calls[query.mock.calls.length - 1];
    expect(lastCall[0]).toBe("COMMIT");

    // work was called with the client
    expect(work).toHaveBeenCalledWith(client);

    // release always fires
    expect(release).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// TC-U10 through TC-U12 — GUC param encoding
// ---------------------------------------------------------------------------

describe("runWithTenantContext — GUC param encoding", () => {
  it("TC-U10: tenantId null maps to NIL UUID GUC param (not empty string)", async () => {
    const { client, query } = makeClient();
    const pool = makePool(client);

    await runWithTenantContext(pool, { tenantId: null, isPlatformAdmin: false }, async () => undefined);

    // Find the set_config call for app.current_tenant and check its param value.
    // NIL UUID is required so the RLS ::uuid cast succeeds; empty string throws
    // "invalid input syntax for type uuid: ''" before the OR branch fires.
    const tenantCall = query.mock.calls.find(
      (args: unknown[]) => typeof args[0] === "string" && (args[0] as string).includes("app.current_tenant"),
    );
    expect(tenantCall).toBeDefined();
    expect(tenantCall![1]).toEqual(["00000000-0000-0000-0000-000000000000"]);
  });

  it("TC-U11: isPlatformAdmin true maps to literal string 'true'", async () => {
    const { client, query } = makeClient();
    const pool = makePool(client);

    await runWithTenantContext(pool, { tenantId: TENANT_A, isPlatformAdmin: true }, async () => undefined);

    const adminCall = query.mock.calls.find(
      (args: unknown[]) => typeof args[0] === "string" && (args[0] as string).includes("app.is_platform_admin"),
    );
    expect(adminCall).toBeDefined();
    expect(adminCall![1]).toEqual(["true"]);
  });

  it("TC-U12: isPlatformAdmin false maps to literal string 'false'", async () => {
    const { client, query } = makeClient();
    const pool = makePool(client);

    await runWithTenantContext(pool, { tenantId: TENANT_A, isPlatformAdmin: false }, async () => undefined);

    const adminCall = query.mock.calls.find(
      (args: unknown[]) => typeof args[0] === "string" && (args[0] as string).includes("app.is_platform_admin"),
    );
    expect(adminCall).toBeDefined();
    expect(adminCall![1]).toEqual(["false"]);
  });
});

// ---------------------------------------------------------------------------
// TC-U13 through TC-U14 — error and rollback paths
// ---------------------------------------------------------------------------

describe("runWithTenantContext — error path", () => {
  it("TC-U13: work error triggers rollback, rethrows original error, releases client", async () => {
    const workError = new Error("work-failed");
    const { client, query, release } = makeClient();
    const pool = makePool(client);
    const work = jest.fn().mockRejectedValue(workError);

    await expect(
      runWithTenantContext(pool, { tenantId: TENANT_A, isPlatformAdmin: false }, work),
    ).rejects.toThrow("work-failed");

    const rollbackCall = query.mock.calls.find(
      (args: unknown[]) => args[0] === "ROLLBACK",
    );
    expect(rollbackCall).toBeDefined();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("TC-U14: rollback error is swallowed and original work error is rethrown", async () => {
    const workError = new Error("original-error");
    const rollbackError = new Error("rollback-failed");

    const query = jest.fn().mockImplementation((sql: string) => {
      if (sql === "ROLLBACK") return Promise.reject(rollbackError);
      return Promise.resolve({ rows: [] });
    });
    const release = jest.fn();
    const client = { query, release } as unknown as PoolClient;
    const pool = makePool(client);
    const work = jest.fn().mockRejectedValue(workError);

    await expect(
      runWithTenantContext(pool, { tenantId: TENANT_A, isPlatformAdmin: false }, work),
    ).rejects.toThrow("original-error");

    expect(release).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// TC-U15 — return value propagation
// ---------------------------------------------------------------------------

describe("runWithTenantContext — return value", () => {
  it("TC-U15: work return value propagates to caller", async () => {
    const { client } = makeClient();
    const pool = makePool(client);

    const result = await runWithTenantContext(
      pool,
      { tenantId: TENANT_A, isPlatformAdmin: false },
      async () => ({ answer: 42 }),
    );

    expect(result).toEqual({ answer: 42 });
  });
});

// ---------------------------------------------------------------------------
// TC-U16 through TC-U17 — client release in all paths (verified above; explicit)
// ---------------------------------------------------------------------------

describe("runWithTenantContext — client always released", () => {
  it("TC-U16: release called on happy path", async () => {
    const { client, release } = makeClient();
    const pool = makePool(client);

    await runWithTenantContext(pool, { tenantId: TENANT_A, isPlatformAdmin: false }, async () => undefined);

    expect(release).toHaveBeenCalledTimes(1);
  });

  it("TC-U17: release called even when work throws", async () => {
    const { client, release } = makeClient();
    const pool = makePool(client);

    await expect(
      runWithTenantContext(
        pool,
        { tenantId: TENANT_A, isPlatformAdmin: false },
        async () => { throw new Error("boom"); },
      ),
    ).rejects.toThrow("boom");

    expect(release).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// TC-U18 through TC-U20 — readTenantContext
// ---------------------------------------------------------------------------

describe("readTenantContext — return value mapping", () => {
  it("TC-U18: returns nulls when row fields are null", async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [{ current_tenant: null, is_platform_admin: null }],
    });
    const client = { query } as unknown as PoolClient;

    const result = await readTenantContext(client);

    expect(result).toEqual({ currentTenant: null, isPlatformAdmin: null });
  });

  it("TC-U19: maps row values to camelCase fields", async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [{ current_tenant: TENANT_A, is_platform_admin: "true" }],
    });
    const client = { query } as unknown as PoolClient;

    const result = await readTenantContext(client);

    expect(result).toEqual({ currentTenant: TENANT_A, isPlatformAdmin: "true" });
  });

  it("TC-U20: returns nulls when rows array is empty", async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    const client = { query } as unknown as PoolClient;

    const result = await readTenantContext(client);

    expect(result).toEqual({ currentTenant: null, isPlatformAdmin: null });
  });
});

// ---------------------------------------------------------------------------
// RT-1548 (BR-7) — the optional, synchronous `beforeCommit` hook
// ---------------------------------------------------------------------------

describe("runWithTenantContext — beforeCommit hook (RT-1548 BR-7)", () => {
  const ctx = { tenantId: TENANT_A, isPlatformAdmin: false } as const;
  const sqls = (query: jest.Mock): string[] => query.mock.calls.map((c) => String(c[0]));

  it("BC-1: runs after the work and before COMMIT, with the same client", async () => {
    const { client, query } = makeClient();
    const order: string[] = [];
    query.mockImplementation(async (sql: string) => {
      order.push(sql);
      return { rows: [] };
    });
    const result = await runWithTenantContext(
      makePool(client),
      ctx,
      async () => {
        order.push("work");
        return 7;
      },
      {
        beforeCommit: (c) => {
          expect(c).toBe(client);
          order.push("beforeCommit");
        },
      },
    );
    expect(result).toBe(7);
    expect(order.slice(-3)).toEqual(["work", "beforeCommit", "COMMIT"]);
  });

  it("BC-2: a throwing hook means ROLLBACK, never COMMIT, and the hook's error propagates", async () => {
    const { client, query, release } = makeClient();
    const boom = new Error("deadline passed");
    await expect(
      runWithTenantContext(makePool(client), ctx, async () => "done", {
        beforeCommit: () => {
          throw boom;
        },
      }),
    ).rejects.toBe(boom);
    expect(sqls(query)).toContain("ROLLBACK");
    expect(sqls(query)).not.toContain("COMMIT");
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("BC-3: with no hook the lifecycle is unchanged (COMMIT after the work)", async () => {
    const { client, query } = makeClient();
    await runWithTenantContext(makePool(client), ctx, async () => undefined);
    expect(sqls(query).slice(-1)).toEqual(["COMMIT"]);
  });
});

// ---------------------------------------------------------------------------
// RTV-76 — whether a failed COMMIT may have been applied
// ---------------------------------------------------------------------------

describe("isCommitOutcomeUnknown", () => {
  const sent = (severity: string, code: string) => Object.assign(new Error("from the server"), { severity, code });

  async function failureOf(statement: string, error: unknown): Promise<unknown> {
    const query = jest.fn((text: string) => (text === statement ? Promise.reject(error) : Promise.resolve({ rows: [] })));
    const { client } = makeClient({ queryImpl: query as unknown as jest.Mock });
    return runWithTenantContext(makePool(client), { tenantId: TENANT_A, isPlatformAdmin: false }, (c) => c.query("SELECT 1")).then(
      () => undefined,
      (err: unknown) => err,
    );
  }

  it.each([
    ["the connection ended", new Error("Connection terminated unexpectedly")],
    ["the socket broke", Object.assign(new Error("write EPIPE"), { code: "EPIPE" })],
    ["the server was shut down", sent("FATAL", "57P01")],
    ["the server reports a broken connection", sent("FATAL", "08006")],
    ["the server crashed", sent("PANIC", "XX000")],
  ])("is true when %s during COMMIT, and the same error is thrown", async (_name, error) => {
    expect(await failureOf("COMMIT", error)).toBe(error);
    expect(isCommitOutcomeUnknown(error)).toBe(true);
  });

  it.each([
    ["a serialization failure", sent("ERROR", "40001")],
    ["a deferred constraint", sent("ERROR", "23503")],
  ])("is false when the server refused the COMMIT: %s", async (_name, error) => {
    expect(await failureOf("COMMIT", error)).toBe(error);
    expect(isCommitOutcomeUnknown(error)).toBe(false);
  });

  it.each([
    ["Client has encountered a connection error and is not queryable"],
    ["Client was closed and is not queryable"],
  ])("is false when pg never sent the COMMIT: %s", async (message) => {
    const error = new Error(message);
    expect(await failureOf("COMMIT", error)).toBe(error);
    expect(isCommitOutcomeUnknown(error)).toBe(false);
  });

  it("is false when the connection ended before COMMIT", async () => {
    const error = new Error("Connection terminated unexpectedly");
    expect(await failureOf("SELECT 1", error)).toBe(error);
    expect(isCommitOutcomeUnknown(error)).toBe(false);
  });

  it.each([[null], [undefined], ["text"]])("is false for %p", (value) => {
    expect(isCommitOutcomeUnknown(value)).toBe(false);
  });
});
