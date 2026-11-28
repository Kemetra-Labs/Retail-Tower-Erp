/**
 * T134 — StoresService unit spec.
 *
 * Pure-unit coverage for the orchestration / data-policy logic — no
 * Postgres, no Testcontainers. Cross-tenant isolation, RLS, and code-
 * uniqueness are exercised end-to-end in the companion
 * `stores.controller.spec.ts` Testcontainers integration spec.
 *
 * Authorization (role gating for POST/PATCH/DELETE) is owned by
 * `RolesGuard` and covered in `roles.guard.spec.ts`. The tests below
 * pin only what `StoresService` itself decides:
 *
 *   - list  → proxies through `runWithTenantContext`
 *   - create → 23505 on `stores_tenant_code_uidx` → ConflictException;
 *              non-conflict errors re-raised verbatim
 *   - read  → membership store-access policy for kind='specific';
 *              null repo → 404; platform admin / kind='all' / token
 *              skip the access check
 *   - update → null repo → 404 (race with concurrent delete)
 *   - softDelete → lock the store FOR UPDATE → 404 if invisible; otherwise the shared deletion writer
 *                  (guards and audit are covered by stores.deletion.http.integration.spec.ts)
 *
 * Style: hand-rolled `*Like` fakes, mirroring the established repo
 * idiom from `tenants.service.spec.ts`.
 */
import { lockStoreAuthorization } from "../../src/pos-cashier-admissions";
import {
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import type { TenantContext } from "@data-pulse-2/db";
import type { MembershipRepository } from "../../src/context/membership.repository";
import type {
  ResolvedContext,
} from "../../src/context/types";
import type {
  StoreRecord,
  StoresRepository,
} from "../../src/stores/stores.repository";
import { StoresService } from "../../src/stores/stores.service";
import type { StorePricingLifecycle } from "../../src/stores";
import { deleteStoreWithAudit } from "../../src/stores/deletion/store-deletion.write";

// RT-1439: the deletion evaluator and writer have their own real-database specs
// (stores.deletion.http.integration.spec.ts); here only the orchestration of softDelete is pinned.
// RT-1619: the store deletion takes the cashier-admission store lock before the store row lock.
jest.mock("../../src/pos-cashier-admissions", () => ({ lockStoreAuthorization: jest.fn(async () => undefined) }));
jest.mock("../../src/stores/deletion/store-deletion.facts", () => ({
  ...jest.requireActual("../../src/stores/deletion/store-deletion.facts"),
  readStoreDeletionFacts: jest.fn(async (_client: unknown, s: { storeId: string; code: string; name: string; isActive: boolean }) => ({
    counts: { openShifts: 0, totalDevices: 0, unretiredDevices: 0, unsyncedDevices: 0, openCountSessions: 0 },
    store: s,
    openShifts: [],
    devices: [],
    openCountSessions: [],
    warehouseMappings: [],
    singleStoreMembers: [],
    offersRebuiltCount: 0,
  })),
}));
jest.mock("../../src/stores/deletion/store-deletion.write", () => ({
  deleteStoreWithAudit: jest.fn(async () => new Date("2026-11-16T22:45:00Z")),
}));

// RT-1337: store create / delete refresh the offer Pack; these unit specs run on a bare fake client.
// RT-1484 PR-5 (spec 042 §8): Store lifecycle writes take the pricing publish lock and write the
// bootstrap row; these unit specs run on a bare fake client, so the helpers are recorded instead.
const mockPricingCalls: string[] = [];
// RT-1525: the stores port `StorePricingLifecycle`, injected (Pricing's adapter in production).
const mockPricingLifecycle: StorePricingLifecycle = {
  lockForStoreWrite: async () => {
    mockPricingCalls.push("lock");
  },
  bootstrapStore: async () => {
    mockPricingCalls.push("bootstrap");
  },
};

jest.mock("../../src/offers/offer-pack.rebuild", () => ({
  rebuildOfferPackForStoreChange: jest.fn(async () => ({ revision: null, changedStoreIds: [] })),
}));

/**
 * Passthrough runner — fabricates a fake `PoolClient` and invokes the
 * work fn. The repository fakes ignore the client, so the orchestration
 * logic is exercised without a real Postgres pool.
 */
const passthroughTx = jest.fn(
  async <T>(
    _pool: Pool,
    _ctx: TenantContext,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> => work({} as PoolClient),
);

// --- IDs --------------------------------------------------------------

const USER_ID = "0a000000-0000-7000-8000-00000000aa01";
const TENANT_ID = "0a000000-0000-7000-8000-0000000000b2";
const STORE_ID = "0a000000-0000-7000-8000-0000000000c3";
const MEMBERSHIP_ID = "0a000000-0000-7000-8000-0000000000d4";

// --- Fakes ------------------------------------------------------------

class FakeStoresRepository {
  listInTenantResult: StoreRecord[] = [];
  findByIdResult: StoreRecord | null = null;
  createResult: StoreRecord | null = null;
  updateResult: StoreRecord | null = null;
  softDeleteResult = true;
  existsInTenantResult = true;
  /** RT-1439: the row the deletion locks `FOR UPDATE` (null = invisible or already deleted). */
  findByIdForUpdateResult: StoreRecord | null = null;
  findByIdForUpdateCalls: Array<{ storeId: string }> = [];

  listInTenantCalls = 0;
  findByIdCalls: Array<{ storeId: string }> = [];
  createCalls: Array<{
    id: string;
    tenantId: string;
    code: string;
    name: string;
  }> = [];
  updateCalls: Array<{
    storeId: string;
    next: { name?: string; isActive?: boolean };
  }> = [];
  softDeleteCalls: Array<{ storeId: string }> = [];
  existsInTenantCalls: Array<{ storeId: string }> = [];

  async listInTenant(_client: PoolClient): Promise<StoreRecord[]> {
    this.listInTenantCalls += 1;
    return this.listInTenantResult;
  }
  async findById(
    _client: PoolClient,
    storeId: string,
  ): Promise<StoreRecord | null> {
    this.findByIdCalls.push({ storeId });
    return this.findByIdResult;
  }
  async create(
    _client: PoolClient,
    input: {
      id: string;
      tenantId: string;
      code: string;
      name: string;
    },
  ): Promise<StoreRecord> {
    this.createCalls.push(input);
    if (!this.createResult) {
      throw new Error("FakeStoresRepository.create: createResult not set");
    }
    return this.createResult;
  }
  async update(
    _client: PoolClient,
    storeId: string,
    next: { name?: string; isActive?: boolean },
  ): Promise<StoreRecord | null> {
    this.updateCalls.push({ storeId, next });
    return this.updateResult;
  }
  async softDelete(
    _client: PoolClient,
    storeId: string,
  ): Promise<boolean> {
    this.softDeleteCalls.push({ storeId });
    return this.softDeleteResult;
  }
  async existsInTenant(
    _client: PoolClient,
    storeId: string,
  ): Promise<boolean> {
    this.existsInTenantCalls.push({ storeId });
    return this.existsInTenantResult;
  }
  async findByIdForUpdate(
    _client: PoolClient,
    storeId: string,
  ): Promise<StoreRecord | null> {
    this.findByIdForUpdateCalls.push({ storeId });
    return this.findByIdForUpdateResult;
  }
}

class FakeMembershipRepository {
  membership: { membershipId: string; storeAccessKind: "all" | "specific" } | null =
    null;
  canAccess = true;
  findActiveMembershipCalls: Array<{ userId: string; tenantId: string }> = [];
  canAccessStoreCalls: Array<{
    membershipId: string;
    tenantId: string;
    storeId: string;
    kind: "all" | "specific";
  }> = [];

  async findActiveMembership(
    userId: string,
    tenantId: string,
  ): Promise<
    | { membershipId: string; storeAccessKind: "all" | "specific" }
    | null
  > {
    this.findActiveMembershipCalls.push({ userId, tenantId });
    return this.membership;
  }
  async canAccessStore(
    membershipId: string,
    tenantId: string,
    storeId: string,
    kind: "all" | "specific",
  ): Promise<boolean> {
    this.canAccessStoreCalls.push({ membershipId, tenantId, storeId, kind });
    return this.canAccess;
  }
  /** RT-1439: the deleting caller's role, recorded in the `store.deleted` audit row. */
  async findRoleCodeForUserInTenant(): Promise<string | null> {
    return "owner";
  }
}

// --- Helpers ----------------------------------------------------------

function store(overrides: Partial<StoreRecord> = {}): StoreRecord {
  return {
    id: STORE_ID,
    tenantId: TENANT_ID,
    code: "BR-01",
    name: "Branch 01",
    timezone: "UTC",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  };
}

const SESSION_CTX: ResolvedContext = {
  userId: USER_ID,
  tenantId: TENANT_ID,
  storeId: null,
  isPlatformAdmin: false,
  source: "session",
};

const ADMIN_SESSION_CTX: ResolvedContext = {
  ...SESSION_CTX,
  isPlatformAdmin: true,
};

const TOKEN_CTX: ResolvedContext = {
  userId: USER_ID,
  tenantId: TENANT_ID,
  storeId: null,
  isPlatformAdmin: false,
  source: "token",
};

// --- Wiring -----------------------------------------------------------

let repo: FakeStoresRepository;
let memberships: FakeMembershipRepository;
let service: StoresService;
const fakePool = {} as Pool;

beforeEach(() => {
  passthroughTx.mockClear();
  repo = new FakeStoresRepository();
  memberships = new FakeMembershipRepository();
  service = new StoresService(
    fakePool,
    repo as unknown as StoresRepository,
    memberships as unknown as MembershipRepository,
    mockPricingLifecycle,
    passthroughTx as unknown as NonNullable<ConstructorParameters<typeof StoresService>[4]>,
  );
});

// --- list -------------------------------------------------------------

describe("StoresService.list", () => {
  it("proxies repo.listInTenant inside runWithTenantContext", async () => {
    repo.listInTenantResult = [store(), store({ id: "x" })];
    const out = await service.list(SESSION_CTX);
    expect(out).toHaveLength(2);
    expect(repo.listInTenantCalls).toBe(1);
    expect(passthroughTx).toHaveBeenCalledTimes(1);
    const [, ctx] = passthroughTx.mock.calls[0]!;
    expect(ctx).toEqual({
      tenantId: TENANT_ID,
      isPlatformAdmin: false,
    });
  });

  it("RT-142: a platform admin still runs as the selected tenant (no RLS admin branch)", async () => {
    repo.listInTenantResult = [];
    await service.list(ADMIN_SESSION_CTX);
    const [, ctx] = passthroughTx.mock.calls[0]!;
    expect(ctx).toEqual({ tenantId: ADMIN_SESSION_CTX.tenantId, isPlatformAdmin: false });
  });
});

// --- create -----------------------------------------------------------

describe("StoresService.create", () => {
  it("inserts with a freshly-minted id and the active tenant id", async () => {
    repo.createResult = store({ code: "BR-NEW", name: "New" });
    const out = await service.create(SESSION_CTX, {
      code: "BR-NEW",
      name: "New",
    });
    expect(out.code).toBe("BR-NEW");
    expect(repo.createCalls).toHaveLength(1);
    const call = repo.createCalls[0]!;
    expect(call.tenantId).toBe(TENANT_ID);
    expect(call.code).toBe("BR-NEW");
    expect(call.name).toBe("New");
    // id should be a UUID-ish minted by the service, not user-supplied.
    expect(typeof call.id).toBe("string");
    expect(call.id.length).toBeGreaterThan(0);
  });

  it("maps a 23505 on stores_tenant_code_uidx to ConflictException (409)", async () => {
    repo.create = async () => {
      const err = new Error(
        'duplicate key value violates unique constraint "stores_tenant_code_uidx"',
      ) as Error & { code: string; constraint: string };
      err.code = "23505";
      err.constraint = "stores_tenant_code_uidx";
      throw err;
    };
    await expect(
      service.create(SESSION_CTX, { code: "BR-01", name: "Dup" }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("re-raises non-conflict errors verbatim", async () => {
    repo.create = async () => {
      throw new Error("transport blew up");
    };
    await expect(
      service.create(SESSION_CTX, { code: "BR-01", name: "X" }),
    ).rejects.toThrow("transport blew up");
  });

  it("throws 404 defensively when ctx.tenantId is null (TenantContextGuard misfire)", async () => {
    const noTenantCtx: ResolvedContext = { ...SESSION_CTX, tenantId: null };
    await expect(
      service.create(noTenantCtx, { code: "BR-NULL", name: "X" }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.createCalls).toHaveLength(0);
  });
});

// --- read -------------------------------------------------------------

describe("StoresService.read", () => {
  it("session + kind='all' member: skips canAccessStore, returns row", async () => {
    memberships.membership = {
      membershipId: MEMBERSHIP_ID,
      storeAccessKind: "all",
    };
    repo.findByIdResult = store();
    const out = await service.read(SESSION_CTX, STORE_ID);
    expect(out.id).toBe(STORE_ID);
    expect(memberships.findActiveMembershipCalls).toEqual([
      { userId: USER_ID, tenantId: TENANT_ID },
    ]);
    expect(memberships.canAccessStoreCalls).toEqual([
      {
        membershipId: MEMBERSHIP_ID,
        tenantId: TENANT_ID,
        storeId: STORE_ID,
        kind: "all",
      },
    ]);
    expect(repo.findByIdCalls).toEqual([{ storeId: STORE_ID }]);
  });

  it("session + kind='specific' member with access: returns row", async () => {
    memberships.membership = {
      membershipId: MEMBERSHIP_ID,
      storeAccessKind: "specific",
    };
    memberships.canAccess = true;
    repo.findByIdResult = store();
    const out = await service.read(SESSION_CTX, STORE_ID);
    expect(out.id).toBe(STORE_ID);
    expect(memberships.canAccessStoreCalls[0]?.kind).toBe("specific");
  });

  it("session + kind='specific' member without access: 404 (no findById call)", async () => {
    memberships.membership = {
      membershipId: MEMBERSHIP_ID,
      storeAccessKind: "specific",
    };
    memberships.canAccess = false;
    await expect(
      service.read(SESSION_CTX, STORE_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.findByIdCalls).toHaveLength(0);
  });

  it("session with no active membership: 404 (defensive — guard should have rejected)", async () => {
    memberships.membership = null;
    await expect(
      service.read(SESSION_CTX, STORE_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(repo.findByIdCalls).toHaveLength(0);
  });

  it("platform admin session: skips membership lookup entirely", async () => {
    repo.findByIdResult = store();
    const out = await service.read(ADMIN_SESSION_CTX, STORE_ID);
    expect(out.id).toBe(STORE_ID);
    expect(memberships.findActiveMembershipCalls).toEqual([]);
    expect(memberships.canAccessStoreCalls).toEqual([]);
  });

  it("token principal: skips membership lookup, relies on RLS", async () => {
    repo.findByIdResult = store();
    const out = await service.read(TOKEN_CTX, STORE_ID);
    expect(out.id).toBe(STORE_ID);
    expect(memberships.findActiveMembershipCalls).toEqual([]);
  });

  it("repo returns null (cross-tenant under RLS or never-existed): 404", async () => {
    memberships.membership = {
      membershipId: MEMBERSHIP_ID,
      storeAccessKind: "all",
    };
    repo.findByIdResult = null;
    await expect(
      service.read(SESSION_CTX, STORE_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("throws 404 defensively when ctx.tenantId is null", async () => {
    const noTenantCtx: ResolvedContext = { ...SESSION_CTX, tenantId: null };
    await expect(
      service.read(noTenantCtx, STORE_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

// --- update -----------------------------------------------------------

describe("StoresService.update", () => {
  it("happy path: returns updated row", async () => {
    repo.updateResult = store({ name: "Renamed" });
    const out = await service.update(SESSION_CTX, STORE_ID, {
      name: "Renamed",
    });
    expect(out.name).toBe("Renamed");
    expect(repo.updateCalls).toEqual([
      { storeId: STORE_ID, next: { name: "Renamed", isActive: undefined } },
    ]);
  });

  it("translates is_active (snake) to isActive (camel) for the repo", async () => {
    repo.updateResult = store({ isActive: false });
    await service.update(SESSION_CTX, STORE_ID, { is_active: false });
    expect(repo.updateCalls[0]?.next).toEqual({
      name: undefined,
      isActive: false,
    });
  });

  it("repo returns null (cross-tenant or concurrent delete): 404", async () => {
    repo.updateResult = null;
    await expect(
      service.update(SESSION_CTX, STORE_ID, { name: "X" }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

// --- softDelete -------------------------------------------------------

describe("StoresService.softDelete", () => {
  it("happy path: locks the store, then deletes it through the shared writer (api audit)", async () => {
    repo.findByIdForUpdateResult = store();
    await expect(
      service.softDelete(SESSION_CTX, STORE_ID),
    ).resolves.toBeUndefined();
    expect(repo.findByIdForUpdateCalls).toEqual([{ storeId: STORE_ID }]);
    // RT-1619: the cashier-admission store lock is taken for this store (before the row lock, see store-deletion.service).
    expect(lockStoreAuthorization).toHaveBeenCalledWith(expect.anything(), TENANT_ID, STORE_ID);
    expect(deleteStoreWithAudit).toHaveBeenCalledTimes(1);
    expect(deleteStoreWithAudit).toHaveBeenCalledWith(
      expect.anything(),
      repo,
      TENANT_ID,
      expect.objectContaining({ store: expect.objectContaining({ storeId: STORE_ID }) }),
      expect.objectContaining({ channel: "api", reason: null, previewFingerprint: null }),
    );
  });

  it("invisible store (cross-tenant or already-deleted): 404, nothing deleted", async () => {
    repo.findByIdForUpdateResult = null;
    await expect(
      service.softDelete(SESSION_CTX, STORE_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(deleteStoreWithAudit).not.toHaveBeenCalled();
  });
});
