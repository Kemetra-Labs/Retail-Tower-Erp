/**
 * RT-1730 — the store-authority gate of the Count Session switch, Docker-free.
 *
 *  1. `CountActivationAccessGuard` on its own: a platform admin or an all-store member passes; a store-limited
 *     member and a caller with no resolved store authority are 403 "Insufficient role."; no context is a 401.
 *  2. `CountSessionsSettingController` over HTTP against a fake service, with the REAL `RolesGuard` (over a
 *     stubbed membership lookup), the real `CountActivationAccessGuard`, the real Zod pipe and the real
 *     `GlobalExceptionFilter`; only authentication and the tenant context are scripted:
 *       - GET hands the service `allStores` from the membership's store authority (never the active store), and
 *         a caller with no resolved store authority is a 403 that never reaches the service;
 *       - PUT by a store-limited owner / tenant_admin is a 403 before body validation and before the service.
 *
 * What the service does with `allStores` (the on/off-only body, no readiness evaluation) is proven against
 * Postgres in `count-sessions-setting-store-access.http.integration.spec.ts`.
 */
import 'reflect-metadata';

import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  type INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { DashboardAuthGuard } from '../../../src/auth/dashboard-auth.guard';
import { RolesGuard } from '../../../src/auth/roles.guard';
import { GlobalExceptionFilter } from '../../../src/common/exception.filter';
import { MembershipRepository } from '../../../src/context/membership.repository';
import { TenantContextGuard } from '../../../src/context/tenant-context.guard';
import type { ResolvedContext, StoreAccess } from '../../../src/context/types';
import { CountActivationAccessGuard } from '../../../src/inventory/count-sessions/count-activation-access.guard';
import { CountSessionsSettingController } from '../../../src/inventory/count-sessions/count-sessions-setting.controller';
import {
  CountSessionsSettingService,
  type CountSessionsCaller,
} from '../../../src/inventory/count-sessions/count-sessions-setting.service';

const TENANT = '0a000000-0000-7000-8000-000000173001';
const USER = '0a000000-0000-7000-8000-000000173002';
const S1 = '0a000000-0000-7000-8000-000000173003';
const PATH = '/api/inventory/v1/settings/count-sessions';
const ON_OFF = { enabled: true, changedAt: null, changedBy: null, readinessMet: null, unmetReadiness: null };

const ALL: StoreAccess = { kind: 'all' };
const ONLY_S1: StoreAccess = { kind: 'specific', storeIds: [S1] };

function context(over: Partial<ResolvedContext> = {}): ResolvedContext {
  return { userId: USER, tenantId: TENANT, storeId: null, isPlatformAdmin: false, source: 'session', storeAccess: ALL, ...over };
}

// ---------------------------------------------------------------------------
// 1. The guard on its own
// ---------------------------------------------------------------------------

function exec(ctx: ResolvedContext | undefined): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ context: ctx }) }) } as unknown as ExecutionContext;
}

describe('RT-1730 CountActivationAccessGuard', () => {
  const guard = new CountActivationAccessGuard();

  it('admits a member with all-store access', () => {
    expect(guard.canActivate(exec(context({ storeAccess: ALL })))).toBe(true);
  });

  it('admits a platform admin (no membership)', () => {
    expect(guard.canActivate(exec(context({ isPlatformAdmin: true, storeAccess: ALL })))).toBe(true);
  });

  it('refuses a member limited to specific stores with 403, whatever the active store', () => {
    expect(() => guard.canActivate(exec(context({ storeAccess: ONLY_S1 })))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(exec(context({ storeAccess: ONLY_S1, storeId: S1 })))).toThrow(ForbiddenException);
  });

  it('refuses a caller with no resolved store authority (a bearer-token context) with 403', () => {
    const { storeAccess: _omit, ...bearer } = context({ source: 'token' });
    expect(() => guard.canActivate(exec(bearer))).toThrow(ForbiddenException);
  });

  it('is a 401 without a resolved tenant context', () => {
    expect(() => guard.canActivate(exec(undefined))).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(exec(context({ tenantId: null })))).toThrow(UnauthorizedException);
  });
});

// ---------------------------------------------------------------------------
// 2. The controller over HTTP
// ---------------------------------------------------------------------------

class FakeService {
  public calls: Array<{ op: string; caller: CountSessionsCaller; enabled?: boolean }> = [];
  async getSetting(caller: CountSessionsCaller) {
    this.calls.push({ op: 'get', caller });
    return ON_OFF;
  }
  async setSetting(caller: CountSessionsCaller, enabled: boolean) {
    this.calls.push({ op: 'set', caller, enabled });
    return { ...ON_OFF, enabled };
  }
}

class FakeMemberships {
  public role: string | null = 'owner';
  async findRoleCodeForUserInTenant(): Promise<string | null> {
    return this.role;
  }
  async isPlatformAdmin(): Promise<boolean> {
    return false;
  }
}

/** Publishes the principal and the scripted context, as the real guards do. */
class ScriptedContextGuard implements CanActivate {
  public ctx: ResolvedContext = context();
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ context?: ResolvedContext; principal?: unknown }>();
    req.principal = { kind: 'session', sessionId: 's1', userId: USER };
    req.context = this.ctx;
    return true;
  }
}
class PassAuthGuard implements CanActivate {
  canActivate(): boolean {
    return true;
  }
}

let app: INestApplication;
const fake = new FakeService();
const memberships = new FakeMemberships();
const scripted = new ScriptedContextGuard();

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [CountSessionsSettingController],
    providers: [
      { provide: CountSessionsSettingService, useValue: fake },
      { provide: MembershipRepository, useValue: memberships },
      RolesGuard,
    ],
  })
    .overrideGuard(DashboardAuthGuard)
    .useValue(new PassAuthGuard())
    .overrideGuard(TenantContextGuard)
    .useValue(scripted)
    .compile();
  app = moduleRef.createNestApplication({ bufferLogs: true });
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();
});

afterAll(async () => {
  if (app) await app.close();
});

beforeEach(() => {
  fake.calls = [];
  memberships.role = 'owner';
  scripted.ctx = context();
});

const get = () => request(app.getHttpServer()).get(PATH);
const put = (body: unknown) => request(app.getHttpServer()).put(PATH).send(body as object);

function expectForbidden(res: request.Response): void {
  expect(res.status).toBe(403);
  expect((res.body as { error?: { code?: string } }).error?.code).toBe('forbidden');
  expect(fake.calls).toEqual([]);
}

describe('RT-1730 GET /settings/count-sessions — the store authority reaches the service', () => {
  it.each([
    ['owner', ALL, true],
    ['tenant_admin', ALL, true],
    ['owner', ONLY_S1, false],
    ['tenant_admin', ONLY_S1, false],
    ['store_manager', ONLY_S1, false],
  ] as const)('%s with %o -> allStores %s', async (role, storeAccess, allStores) => {
    memberships.role = role;
    scripted.ctx = context({ storeAccess });
    const res = await get();
    expect(res.status).toBe(200);
    expect(fake.calls).toEqual([{ op: 'get', caller: { tenantId: TENANT, userId: USER, isPlatformAdmin: false, allStores } }]);
  });

  it('a store-limited tenant_admin with its own store active is still not all-store', async () => {
    memberships.role = 'tenant_admin';
    scripted.ctx = context({ storeAccess: ONLY_S1, storeId: S1 });
    expect((await get()).status).toBe(200);
    expect(fake.calls[0]?.caller.allStores).toBe(false);
  });

  it('a platform admin is all-store', async () => {
    memberships.role = null;
    scripted.ctx = context({ isPlatformAdmin: true, storeAccess: ALL });
    expect((await get()).status).toBe(200);
    expect(fake.calls[0]?.caller).toEqual({ tenantId: TENANT, userId: USER, isPlatformAdmin: true, allStores: true });
  });

  it('a caller with no resolved store authority (bearer token) is a 403 that never reaches the service', async () => {
    const { storeAccess: _omit, ...bearer } = context({ source: 'token' });
    scripted.ctx = bearer;
    expectForbidden(await get());
  });

  it('store_staff is refused by the role gate', async () => {
    memberships.role = 'store_staff';
    expectForbidden(await get());
  });
});

describe('RT-1730 PUT /settings/count-sessions — all-store authority required', () => {
  it.each(['owner', 'tenant_admin'])('%s with all-store access reaches the service', async (role) => {
    memberships.role = role;
    const res = await put({ enabled: false });
    expect(res.status).toBe(200);
    expect(fake.calls).toEqual([
      { op: 'set', caller: { tenantId: TENANT, userId: USER, isPlatformAdmin: false, allStores: true }, enabled: false },
    ]);
  });

  it('a platform admin reaches the service', async () => {
    memberships.role = null;
    scripted.ctx = context({ isPlatformAdmin: true, storeAccess: ALL });
    expect((await put({ enabled: true })).status).toBe(200);
    expect(fake.calls).toHaveLength(1);
  });

  it.each(['owner', 'tenant_admin'])('%s limited to specific stores is a 403 that never reaches the service', async (role) => {
    memberships.role = role;
    scripted.ctx = context({ storeAccess: ONLY_S1 });
    expectForbidden(await put({ enabled: true }));
    expectForbidden(await put({ enabled: false }));
  });

  it('a store-limited tenant_admin with an invalid body is a 403 before validation', async () => {
    memberships.role = 'tenant_admin';
    scripted.ctx = context({ storeAccess: ONLY_S1 });
    expectForbidden(await put({ enabled: 'yes', extra: 1 }));
  });

  it('a caller with no resolved store authority (bearer token) is a 403', async () => {
    const { storeAccess: _omit, ...bearer } = context({ source: 'token' });
    scripted.ctx = bearer;
    expectForbidden(await put({ enabled: false }));
  });

  it('store_manager is refused by the role gate', async () => {
    memberships.role = 'store_manager';
    scripted.ctx = context({ storeAccess: ONLY_S1 });
    expectForbidden(await put({ enabled: false }));
  });

  it('an all-store owner with an invalid body still gets the 400 (validation unchanged)', async () => {
    const res = await put({ enabled: 'yes' });
    expect(res.status).toBe(400);
    expect(fake.calls).toEqual([]);
  });
});
