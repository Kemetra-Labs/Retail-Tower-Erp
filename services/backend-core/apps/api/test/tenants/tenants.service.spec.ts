/**
 * T130 — TenantsService unit spec.
 *
 * Pure-unit coverage for the **data-path / orchestration** logic — no
 * Postgres, no Testcontainers. Authorization (platform-admin gating,
 * tenant role-set checks) was moved to `RolesGuard` and is covered by
 * `test/auth/roles.guard.spec.ts`. The end-to-end behavior (status
 * codes, body shapes, soft-delete visibility transitions) is covered
 * by the Testcontainers integration spec `tenants.controller.spec.ts`
 * — that spec is the behavior-preservation oracle for this refactor
 * and is intentionally untouched.
 *
 * Coverage retained here:
 *   - list as platform admin             → listAll
 *   - list as regular user with userId   → listForUser
 *   - list as null-tenant token          → [] (RT-149: no platform-admin implication)
 *   - list as user-less token            → []
 *   - create: admin path seeds 4 roles atomically
 *   - create: 23505 on slug index → 409
 *   - create: non-conflict errors re-raised verbatim
 *   - read as admin                      → admin path; missing → 404
 *   - read as regular user with no role  → 404
 *   - read as user-less token            → 404
 *   - update: admin path returns the row
 *   - update: 404 if the tenant is gone at the lock (race with concurrent delete)
 *   - update: non-admin caller may rename when reached (the guard
 *     filters ineligible callers) but may not change `status`:
 *     that is platform-admin only (owner decision 2026-12-09)
 *   - softDelete: invokes repo softDelete and returns void
 *
 * Tests removed in the RolesGuard refactor:
 *   - create > 403 for non-platform-admin sessions / tokens
 *   - update > 404 when no role / insufficient role / store_manager
 *   - softDelete > 403 for non-platform-admin
 *   These now belong to `roles.guard.spec.ts`.
 *
 * Style: hand-written `*Like` fakes for the repository + membership
 * repository, mirroring the prior context specs.
 */
// RT-1619: the services end cashier admissions through this port; its SQL is proven in the integration specs.
jest.mock("../../src/pos-cashier-admissions", () => ({
  endAdmissionsForUser: jest.fn(async () => []),
  endAdmissionsForStore: jest.fn(async () => []),
  endAdmissionsForTenant: jest.fn(async () => []),
}));

import { NotFoundException } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import type { TenantContext } from "@data-pulse-2/db";
import type { Principal } from "../../src/auth/auth.guard";
import type { MembershipRepository } from "../../src/context/membership.repository";
import type {
  TenantRecord,
  TenantsRepository,
} from "../../src/tenants/tenants.repository";
import { TenantsService } from "../../src/tenants/tenants.service";

/**
 * Passthrough runner — fabricates a fake `PoolClient` (it only
 * answers the audit INSERT) and invokes the work function with it. The repository
 * fakes ignore the client argument, so this is sufficient to drive
 * the service's orchestration without a real Postgres pool.
 */
const passthroughTx = jest.fn(
  async <T>(
    _pool: Pool,
    _ctx: TenantContext,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> => work({ query: async () => ({ rows: [], rowCount: 1 }) } as unknown as PoolClient),
);

// --- IDs --------------------------------------------------------------

const REQUEST_ID = "0a000000-0000-7000-8000-0000000000e5";
const USER_ID = "0a000000-0000-7000-8000-00000000aa01";
const SESSION_ID = "0a000000-0000-7000-8000-0000000000a1";
const TENANT_ID = "0a000000-0000-7000-8000-0000000000b2";
const OTHER_TENANT_ID = "0a000000-0000-7000-8000-0000000000c3";

// --- Fakes ------------------------------------------------------------

class FakeTenantsRepository {
  listForUserResult: TenantRecord[] = [];
  listAllResult: TenantRecord[] = [];
  findByIdAdminResult: TenantRecord | null = null;
  findByIdResult: TenantRecord | null = null;
  lockLiveResult: TenantRecord | null = tenant();
  updateResult: TenantRecord | null = null;
  createResult: TenantRecord | null = null;
  softDeleteResult = true;

  listForUserCalls: Array<{ userId: string }> = [];
  listAllCalls: number = 0;
  findByIdAdminCalls: Array<{ tenantId: string }> = [];
  findByIdCalls: Array<{ tenantId: string }> = [];
  updateCalls: Array<{
    tenantId: string;
    next: { name?: string; status?: "active" | "suspended" };
  }> = [];
  createCalls: Array<{ id: string; slug: string; name: string }> = [];
  seedDefaultRolesCalls: Array<{ tenantId: string }> = [];
  softDeleteCalls: Array<{ tenantId: string }> = [];

  async listForUser(_pool: Pool, userId: string): Promise<TenantRecord[]> {
    this.listForUserCalls.push({ userId });
    return this.listForUserResult;
  }
  async listAll(_pool: Pool): Promise<TenantRecord[]> {
    this.listAllCalls += 1;
    return this.listAllResult;
  }
  async findByIdAdmin(
    _pool: Pool,
    tenantId: string,
  ): Promise<TenantRecord | null> {
    this.findByIdAdminCalls.push({ tenantId });
    return this.findByIdAdminResult;
  }
  async findById(_client: unknown, tenantId: string): Promise<TenantRecord | null> {
    this.findByIdCalls.push({ tenantId });
    return this.findByIdResult;
  }
  async lockLive(_client: unknown, _tenantId: string): Promise<TenantRecord | null> {
    return this.lockLiveResult;
  }
  async create(
    _client: unknown,
    input: { id: string; slug: string; name: string },
  ): Promise<TenantRecord> {
    this.createCalls.push(input);
    if (!this.createResult) {
      throw new Error("FakeTenantsRepository.create: createResult not set");
    }
    return this.createResult;
  }
  async seedDefaultRoles(_client: unknown, tenantId: string): Promise<void> {
    this.seedDefaultRolesCalls.push({ tenantId });
  }
  async update(
    _client: unknown,
    tenantId: string,
    next: { name?: string; status?: "active" | "suspended" },
  ): Promise<TenantRecord | null> {
    this.updateCalls.push({ tenantId, next });
    return this.updateResult;
  }
  async softDelete(_client: unknown, tenantId: string): Promise<boolean> {
    this.softDeleteCalls.push({ tenantId });
    return this.softDeleteResult;
  }
}

class FakeMembershipRepository {
  isPlatformAdminResult = false;
  storeAccessKind: "all" | "specific" = "all";
  async findActiveMembership(): Promise<{ membershipId: string; storeAccessKind: "all" | "specific" }> {
    return { membershipId: "m", storeAccessKind: this.storeAccessKind };
  }
  roleByTenant = new Map<string, string | null>();

  async isPlatformAdmin(_userId: string): Promise<boolean> {
    return this.isPlatformAdminResult;
  }
  async findRoleCodeForUserInTenant(
    _userId: string,
    tenantId: string,
  ): Promise<string | null> {
    return this.roleByTenant.get(tenantId) ?? null;
  }
}

// --- Helpers ----------------------------------------------------------

function tenant(overrides: Partial<TenantRecord> = {}): TenantRecord {
  return {
    id: TENANT_ID,
    slug: "acme",
    name: "Acme",
    status: "active",
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  };
}

const SESSION_PRINCIPAL: Principal = {
  kind: "session",
  sessionId: SESSION_ID,
  userId: USER_ID,
};

const NULL_TENANT_TOKEN: Principal = {
  kind: "token",
  tokenId: "0a000000-0000-7000-8000-0000000000d4",
  tenantId: null,
  userId: null,
  storeId: null,
  scope: "dashboard_api",
};

const TENANT_TOKEN: Principal = {
  kind: "token",
  tokenId: "0a000000-0000-7000-8000-0000000000d4",
  tenantId: TENANT_ID,
  userId: USER_ID,
  storeId: null,
  scope: "dashboard_api",
};

// --- Wiring -----------------------------------------------------------

let repo: FakeTenantsRepository;
let memberships: FakeMembershipRepository;
let service: TenantsService;
const fakePool = {} as Pool;

beforeEach(() => {
  passthroughTx.mockClear();
  repo = new FakeTenantsRepository();
  memberships = new FakeMembershipRepository();
  service = new TenantsService(
    fakePool,
    repo as unknown as TenantsRepository,
    memberships as unknown as MembershipRepository,
    passthroughTx as unknown as NonNullable<ConstructorParameters<typeof TenantsService>[3]>,
  );
});

// --- list -------------------------------------------------------------

describe("TenantsService.list", () => {
  it("returns listAll for platform admin", async () => {
    memberships.isPlatformAdminResult = true;
    repo.listAllResult = [tenant({ id: TENANT_ID }), tenant({ id: OTHER_TENANT_ID })];
    const out = await service.list(SESSION_PRINCIPAL);
    expect(out).toHaveLength(2);
    expect(repo.listAllCalls).toBe(1);
    expect(repo.listForUserCalls).toHaveLength(0);
  });

  it("returns listForUser for regular user", async () => {
    memberships.isPlatformAdminResult = false;
    repo.listForUserResult = [tenant()];
    const out = await service.list(SESSION_PRINCIPAL);
    expect(out).toHaveLength(1);
    expect(repo.listForUserCalls).toEqual([{ userId: USER_ID }]);
    expect(repo.listAllCalls).toBe(0);
  });

  it("returns empty list for null-tenant user-less token (RT-149: never platform admin)", async () => {
    repo.listAllResult = [tenant()];
    const out = await service.list(NULL_TENANT_TOKEN);
    expect(out).toEqual([]);
    expect(repo.listAllCalls).toBe(0);
  });

  it("returns listForUser for tenant-bound token with userId", async () => {
    memberships.isPlatformAdminResult = false;
    repo.listForUserResult = [tenant()];
    const out = await service.list(TENANT_TOKEN);
    expect(out).toHaveLength(1);
    expect(repo.listForUserCalls).toEqual([{ userId: USER_ID }]);
  });

  it("returns empty list for user-less, non-platform token", async () => {
    const userlessTenantToken: Principal = {
      kind: "token",
      tokenId: "0a000000-0000-7000-8000-0000000000d5",
      tenantId: TENANT_ID,
      userId: null,
      storeId: null,
      scope: "dashboard_api",
    };
    const out = await service.list(userlessTenantToken);
    expect(out).toEqual([]);
    expect(repo.listAllCalls).toBe(0);
    expect(repo.listForUserCalls).toHaveLength(0);
  });
});

// --- create -----------------------------------------------------------

describe("TenantsService.create", () => {
  // Authz (platform-admin gating, tenant-bound token rejection) is
  // owned by RolesGuard and covered in roles.guard.spec.ts. The tests
  // below pin only the data-path / orchestration logic.

  it("creates the tenant and seeds default roles atomically", async () => {
    repo.createResult = tenant({ slug: "acme", name: "Acme" });
    const out = await service.create(SESSION_PRINCIPAL, {
      slug: "acme",
      name: "Acme",
    }, REQUEST_ID);
    expect(out.slug).toBe("acme");
    expect(repo.createCalls).toHaveLength(1);
    // Same tenantId is forwarded to seedDefaultRoles → atomicity
    // shape pin (real `runWithTenantContext` would commit both writes
    // in one transaction).
    expect(repo.seedDefaultRolesCalls).toHaveLength(1);
    expect(repo.seedDefaultRolesCalls[0]?.tenantId).toBe(
      repo.createCalls[0]?.id,
    );
  });

  it("maps a unique-violation on tenants_slug_active_uidx to ConflictException (409)", async () => {
    // Trigger the conflict path: have create throw a 23505 with the
    // expected constraint name.
    repo.createResult = tenant();
    const original = repo.create.bind(repo);
    repo.create = async (_client, _input) => {
      void original; // silence unused-var lint
      const err = new Error(
        'duplicate key value violates unique constraint "tenants_slug_active_uidx"',
      ) as Error & { code: string; constraint: string };
      err.code = "23505";
      err.constraint = "tenants_slug_active_uidx";
      throw err;
    };
    await expect(
      service.create(SESSION_PRINCIPAL, {
        slug: "acme",
        name: "Acme",
      }, REQUEST_ID),
    ).rejects.toThrow(/Slug already in use/);
  });

  it("re-raises non-conflict errors verbatim", async () => {
    repo.create = async () => {
      throw new Error("transport blew up");
    };
    await expect(
      service.create(SESSION_PRINCIPAL, {
        slug: "acme",
        name: "Acme",
      }, REQUEST_ID),
    ).rejects.toThrow("transport blew up");
  });
});

// --- read -------------------------------------------------------------

describe("TenantsService.read", () => {
  it("returns the tenant via admin path for platform admin", async () => {
    memberships.isPlatformAdminResult = true;
    repo.findByIdAdminResult = tenant();
    const out = await service.read(SESSION_PRINCIPAL, TENANT_ID);
    expect(out.id).toBe(TENANT_ID);
    expect(repo.findByIdAdminCalls).toEqual([{ tenantId: TENANT_ID }]);
  });

  it("throws 404 when admin path returns null (tenant doesn't exist)", async () => {
    memberships.isPlatformAdminResult = true;
    repo.findByIdAdminResult = null;
    await expect(
      service.read(SESSION_PRINCIPAL, TENANT_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("throws 404 when regular user has no role in the tenant", async () => {
    memberships.isPlatformAdminResult = false;
    memberships.roleByTenant.set(TENANT_ID, null);
    await expect(
      service.read(SESSION_PRINCIPAL, TENANT_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    // No DB read attempted via the tenant-scoped path either.
    expect(repo.findByIdCalls).toHaveLength(0);
  });

  it("throws 404 for user-less tokens", async () => {
    const userlessTenantToken: Principal = {
      kind: "token",
      tokenId: "0a000000-0000-7000-8000-0000000000d5",
      tenantId: TENANT_ID,
      userId: null,
      storeId: null,
      scope: "dashboard_api",
    };
    await expect(
      service.read(userlessTenantToken, TENANT_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

// --- update -----------------------------------------------------------

describe("TenantsService.update", () => {
  // Authz (no-membership / wrong-role rejection) is owned by RolesGuard
  // and covered in roles.guard.spec.ts. The tests below pin only the
  // data-path / orchestration logic — picking the RLS context based on
  // platform-admin status, the concurrent-delete race, and the row passthrough.

  it("admin path: updates and returns the row", async () => {
    memberships.isPlatformAdminResult = true;
    repo.updateResult = tenant({ name: "New Name" });
    const out = await service.update(SESSION_PRINCIPAL, TENANT_ID, {
      name: "New Name",
    }, REQUEST_ID);
    expect(out.name).toBe("New Name");
    expect(repo.updateCalls).toHaveLength(1);
  });

  it("admin path: 404 if the tenant is gone at the lock (concurrent delete race)", async () => {
    memberships.isPlatformAdminResult = true;
    repo.lockLiveResult = null;
    await expect(
      service.update(SESSION_PRINCIPAL, TENANT_ID, { name: "New" }, REQUEST_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("non-admin path: succeeds when reached (guard already authorized)", async () => {
    // RolesGuard would have rejected the call before it reached the
    // service for any caller without owner/tenant_admin. The service
    // commits a rename via `runWithTenantContext` with
    // `isPlatformAdmin: false` so RLS scopes the UPDATE to the active tenant.
    memberships.isPlatformAdminResult = false;
    repo.updateResult = tenant({ name: "New" });
    const out = await service.update(SESSION_PRINCIPAL, TENANT_ID, { name: "New" }, REQUEST_ID);
    expect(out.name).toBe("New");
    expect(repo.updateCalls[0]?.next).toEqual({ name: "New" });
  });

  it("non-admin path: a rename needs access to every store (403, nothing written)", async () => {
    memberships.storeAccessKind = "specific";
    const err = await service
      .update(SESSION_PRINCIPAL, TENANT_ID, { name: "New" }, REQUEST_ID)
      .catch((e: unknown) => e);
    expect((err as { getStatus?: () => number }).getStatus?.()).toBe(403);
    expect(repo.updateCalls).toHaveLength(0);
  });

  it.each([
    ["an all-store member's token not bound to a store", "all", TENANT_TOKEN, null],
    ["a limited member's token", "specific", TENANT_TOKEN, 403],
    ["a token bound to one store", "all", { ...TENANT_TOKEN, storeId: "0a000000-0000-7000-8000-0000000000e1" }, 403],
  ] as [string, "all" | "specific", Principal, number | null][])("rename by %s", async (_who, kind, principal, status) => {
    memberships.storeAccessKind = kind;
    repo.updateResult = tenant({ name: "New" });
    const err = await service.update(principal, TENANT_ID, { name: "New" }, REQUEST_ID).then(
      () => null,
      (e: { getStatus: () => number }) => e.getStatus(),
    );
    expect(err).toBe(status);
    expect(repo.updateCalls).toHaveLength(status === null ? 1 : 0);
  });

  it("non-admin path: a status change is refused with 403 and nothing is written", async () => {
    memberships.isPlatformAdminResult = false;
    const err = await service
      .update(SESSION_PRINCIPAL, TENANT_ID, { status: "suspended" }, REQUEST_ID)
      .catch((e: unknown) => e);
    expect((err as { getStatus?: () => number }).getStatus?.()).toBe(403);
    expect(repo.updateCalls).toHaveLength(0);
  });
});

// --- softDelete -------------------------------------------------------

describe("TenantsService.softDelete", () => {
  // Authz (platform-admin gating) is owned by RolesGuard and covered
  // in roles.guard.spec.ts. The service now trusts that only platform
  // admins reach this method.
  it("invokes repo softDelete and returns void", async () => {
    await expect(
      service.softDelete(SESSION_PRINCIPAL, TENANT_ID, REQUEST_ID),
    ).resolves.toBeUndefined();
    expect(repo.softDeleteCalls).toEqual([{ tenantId: TENANT_ID }]);
  });

  // RT-1619 (D1, D2): the deleted tenant's live cashier admissions end in the same transaction.
  it("RT-1619: ends the tenant's cashier admissions only when this call deleted it", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ports = require("../../src/pos-cashier-admissions") as { endAdmissionsForTenant: jest.Mock };
    ports.endAdmissionsForTenant.mockClear();
    await service.softDelete(SESSION_PRINCIPAL, TENANT_ID, REQUEST_ID);
    expect(ports.endAdmissionsForTenant).toHaveBeenCalledTimes(1);
    expect(ports.endAdmissionsForTenant.mock.calls[0]![1]).toEqual({ tenantId: TENANT_ID, actorUserId: null, requestId: null });
    ports.endAdmissionsForTenant.mockClear();
    repo.lockLiveResult = null; // a repeat delete is a no-op and ends nothing
    await service.softDelete(SESSION_PRINCIPAL, TENANT_ID, REQUEST_ID);
    expect(ports.endAdmissionsForTenant).not.toHaveBeenCalled();
  });
});
