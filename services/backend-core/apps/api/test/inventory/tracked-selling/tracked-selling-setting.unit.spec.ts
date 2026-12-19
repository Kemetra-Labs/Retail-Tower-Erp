/**
 * Jira RT-451 S2 — Docker-free unit tests of the tracked-selling switch:
 *   - the controller answers the deployment gate's non-disclosing 404 after
 *     authentication, never reaching the service while the gate is off, and
 *     hands the service the caller from the context only;
 *   - the routes carry the contract's roles (read: owner, tenant_admin,
 *     store_manager; write: owner, tenant_admin);
 *   - the Q13 precondition checks fail closed, in the contract's order.
 */
import 'reflect-metadata';

import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { PoolClient } from 'pg';

import { ROLES_METADATA_KEY, type RolesMetadata } from '../../../src/auth/roles.decorator';
import { CountActivationAccessGuard } from '../../../src/inventory/count-sessions/count-activation-access.guard';
import { TRACKED_SELLING_GATE } from '../../../src/inventory/tracked-selling/tracked-selling-gate';
import type { TenantContextRequest } from '../../../src/context/types';
import {
  TRACKED_SELLING_PRECONDITIONS,
  TrackedSellingPreconditions,
} from '../../../src/inventory/tracked-selling/tracked-selling-preconditions';
import { TrackedSellingSettingController } from '../../../src/inventory/tracked-selling/tracked-selling-setting.controller';
import type {
  TrackedSellingCaller,
  TrackedSellingSettingService,
} from '../../../src/inventory/tracked-selling/tracked-selling-setting.service';

const TENANT = '0a000000-0000-7000-8000-000000451201';
const USER = '0a000000-0000-7000-8000-000000451202';
const BODY = { enabled: false, changedAt: null, changedBy: null, preconditionsMet: false, unmetPreconditions: [] };

type Ctx = NonNullable<TenantContextRequest['context']>;

function request(context: { [K in keyof Ctx]?: Ctx[K] | undefined } | undefined): TenantContextRequest {
  return {
    context:
      context === undefined
        ? undefined
        : {
            userId: USER,
            tenantId: TENANT,
            storeId: null,
            isPlatformAdmin: false,
            source: 'session',
            storeAccess: { kind: 'all' },
            ...context,
          },
  } as unknown as TenantContextRequest;
}

describe('TrackedSellingSettingController', () => {
  const calls: Array<[string, TrackedSellingCaller, boolean?]> = [];
  const service = {
    getSetting: async (caller: TrackedSellingCaller) => {
      calls.push(['get', caller]);
      return BODY;
    },
    setSetting: async (caller: TrackedSellingCaller, enabled: boolean) => {
      calls.push(['set', caller, enabled]);
      return { ...BODY, enabled };
    },
  } as unknown as TrackedSellingSettingService;
  const controller = new TrackedSellingSettingController(service);

  beforeEach(() => {
    calls.length = 0;
    delete process.env[TRACKED_SELLING_GATE];
  });
  afterAll(() => {
    delete process.env[TRACKED_SELLING_GATE];
  });

  it('answers the non-disclosing 404 while the gate is off and never reaches the service', async () => {
    await expect(controller.getTrackedSellingSetting(request({}))).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.setTrackedSellingSetting(request({}), { enabled: true })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(calls).toEqual([]);
  });

  it('is 401 before the gate for a context without a tenant or a user', async () => {
    for (const ctx of [undefined, { tenantId: null }, { userId: null }]) {
      await expect(controller.getTrackedSellingSetting(request(ctx))).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(calls).toEqual([]);
  });

  it('with the gate on, hands the service the caller from the context only', async () => {
    process.env[TRACKED_SELLING_GATE] = 'true';
    expect(await controller.getTrackedSellingSetting(request({ isPlatformAdmin: true }))).toEqual(BODY);
    expect((await controller.setTrackedSellingSetting(request({}), { enabled: true })).enabled).toBe(true);
    expect(calls).toEqual([
      ['get', { tenantId: TENANT, userId: USER, isPlatformAdmin: true, allStores: true }],
      ['set', { tenantId: TENANT, userId: USER, isPlatformAdmin: false, allStores: true }, true],
    ]);
  });

  it('RTV-10: hands a store-limited member to the service as not all-store, so the read is on/off only', async () => {
    process.env[TRACKED_SELLING_GATE] = 'true';
    const limited = { storeAccess: { kind: 'specific' as const, storeIds: ['s1'] } };
    await controller.getTrackedSellingSetting(request(limited));
    expect(calls).toEqual([['get', { tenantId: TENANT, userId: USER, isPlatformAdmin: false, allStores: false }]]);
  });

  it('RTV-10: refuses a caller with no resolved store authority with 403, before the gate, never tenant-wide', async () => {
    for (const gate of [undefined, 'true']) {
      if (gate === undefined) delete process.env[TRACKED_SELLING_GATE];
      else process.env[TRACKED_SELLING_GATE] = gate;
      await expect(controller.getTrackedSellingSetting(request({ storeAccess: undefined }))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(
        controller.setTrackedSellingSetting(request({ storeAccess: undefined }), { enabled: false }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(calls).toEqual([]);
  });

  it('RTV-10: a platform admin without store authority stays tenant-wide', async () => {
    process.env[TRACKED_SELLING_GATE] = 'true';
    await controller.getTrackedSellingSetting(request({ isPlatformAdmin: true, storeAccess: undefined }));
    expect(calls).toEqual([['get', { tenantId: TENANT, userId: USER, isPlatformAdmin: true, allStores: true }]]);
  });

  it('RTV-10: guards the tenant-wide write with the all-store access guard (RT-1730 reuse)', () => {
    const guards = Reflect.getMetadata('__guards__', TrackedSellingSettingController.prototype.setTrackedSellingSetting) as unknown[];
    expect(guards).toContain(CountActivationAccessGuard);
  });

  it('declares the contract roles on both routes, denied as 403', () => {
    const meta = (name: 'getTrackedSellingSetting' | 'setTrackedSellingSetting') =>
      Reflect.getMetadata(ROLES_METADATA_KEY, TrackedSellingSettingController.prototype[name]) as RolesMetadata;
    expect(meta('getTrackedSellingSetting')).toMatchObject({
      any: ['owner', 'tenant_admin', 'store_manager'],
      denyAs: 403,
    });
    expect(meta('setTrackedSellingSetting')).toMatchObject({ any: ['owner', 'tenant_admin'], denyAs: 403 });
  });
});

describe('TrackedSellingPreconditions (fail closed)', () => {
  const client = (activated: boolean | undefined) =>
    ({
      query: async () => ({ rows: activated === undefined ? [] : [{ active: activated }] }),
    }) as unknown as PoolClient;

  it('lists every unconfirmable precondition as unmet, in the contract order', async () => {
    const unmet = await new TrackedSellingPreconditions().unmet(client(true), TENANT);
    expect(unmet).toEqual([
      'erp_tracking_import',
      'erp_batch_posting_verified',
      'identity_anchor',
      'tracking_grain_reconciliation',
    ]);
    expect(TRACKED_SELLING_PRECONDITIONS.filter((p) => unmet.includes(p))).toEqual(unmet);
  });

  it('reads sale_effects_active as unmet without an activation or without a settings row', async () => {
    for (const activated of [false, undefined]) {
      expect((await new TrackedSellingPreconditions().unmet(client(activated), TENANT))[0]).toBe('sale_effects_active');
    }
  });
});
