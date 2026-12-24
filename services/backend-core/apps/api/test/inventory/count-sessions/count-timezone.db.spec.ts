/**
 * RTV-44: a stock count only while the store and the ERPNext site keep the same local time, on real Postgres. With the
 * store on UTC and ERPNext on Cairo time, the practice ERPNext ended with wrong stock (RTV-37 c20794): these are the
 * refusals that keep such a shop from counting, and what a right shop, an old Connector and a changed zone get.
 */
import { runWithTenantContext } from '@data-pulse-2/db';
import type { Pool, PoolClient } from 'pg';

import type { MembershipRepository } from '../../../src/context/membership.repository';
import { ConnectorHealthService } from '../../../src/connector-health/connector-health.service';
import { inventoryCountSales } from '../../../src/sales/count-sales';
import { isRepeatedHour, refusalOf, zonesMatching } from '../../../src/inventory/count-sessions/count-timezone';
import { CountSessionsSettingService } from '../../../src/inventory/count-sessions/count-sessions-setting.service';
import { CountSessionsService, type CountCaller } from '../../../src/inventory/count-sessions/count-sessions.service';
import { inventoryOpenQuarantine } from '../../../src/sales/quarantine/open-quarantine-devices';
import { StoresRepository } from '../../../src/stores/stores.repository';
import { StoresService } from '../../../src/stores/stores.service';
import type { StorePricingLifecycle } from '../../../src/stores/store-pricing-lifecycle.port';
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from '../../_helpers/postgres-container';
import {
  ACTOR_A,
  PRODUCT_A_ACTIVE,
  STORE_A_X,
  STORE_A_Y,
  TENANT_A,
  seedCatalogIsolationFixture,
} from '../../catalog/__support__/isolation-harness';
import { inventoryStoreDirectory, reportSiteZone } from './__support__/seed-site-zone';

/** The live-clock tests need a zone whose hours never repeat; the fixed moments use Cairo. */
const ZONE = 'Africa/Johannesburg';
const CAIRO = 'Africa/Cairo';
const APPROVER = '0a000000-0000-7000-8000-00000000c0a1';
const caller: CountCaller = { tenantId: TENANT_A, userId: ACTOR_A };

let env: PgTestEnv | null = null;
let admin: PgTestEnv['admin'];
let counts: CountSessionsService;
let setting: CountSessionsSettingService;
const skipped = (): boolean => env === null;

interface Refusal {
  code: string;
  message: string;
  details: { reason: string; storeTimezone: string; siteTimezone: string | null; retryAt: string | null };
}

async function refusal(p: Promise<unknown>): Promise<Refusal> {
  const err = (await p.then(
    () => null,
    (e: unknown) => e,
  )) as { getResponse?: () => Refusal } | null;
  if (!err?.getResponse) throw err ?? new Error('expected a refusal, but the command went through');
  return err.getResponse();
}

const storeZone = (zone: string, changedAgo: string | null = null, store = STORE_A_X): Promise<unknown> =>
  admin.query(`UPDATE stores SET timezone = $2, timezone_changed_at = now() - $3::interval WHERE id = $1`, [store, zone, changedAgo]);
const siteZone = (zone: string | null, at?: { reportedAgo?: string; sinceAgo?: string }): Promise<void> =>
  reportSiteZone(admin, TENANT_A, ACTOR_A, zone, at);
const stateOf = async (id: string): Promise<string> => (await admin.query(`SELECT state FROM count_sessions WHERE id = $1`, [id])).rows[0].state;

async function open(): Promise<string> {
  return (await counts.createSession(caller, STORE_A_X, [PRODUCT_A_ACTIVE], null)).id;
}
const cut = async (id: string): Promise<unknown> => counts.takeCut(caller, STORE_A_X, id);
const approve = async (id: string): Promise<{ state: string }> => counts.approve({ ...caller, userId: APPROVER }, STORE_A_X, id, []);

/** Open, cut, count and submit with zones that match; the store has no tills or warehouses to wait for. */
async function submitted(): Promise<string> {
  const id = await open();
  await cut(id);
  const location = (await admin.query(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [STORE_A_X])).rows[0].id as string;
  await counts.recordObservations(caller, STORE_A_X, id, [
    { productId: PRODUCT_A_ACTIVE, locationId: location, inventoryStatus: 'sellable', countedQuantity: '0', stockingUnit: 'each' },
  ]);
  await counts.submit(caller, STORE_A_X, id);
  return id;
}

/** Move the cut into the past, so that a zone can have changed since. */
const cutAgo = (id: string, ago: string): Promise<unknown> =>
  admin.query(`UPDATE count_sessions SET cut_at = now() - $2::interval WHERE id = $1`, [id, ago]);

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
  } catch (err: unknown) {
    if (process.env['MIGRATION_TEST_ALLOW_SKIP'] === '1') return;
    throw err;
  }
  admin = env.admin;
  await seedCatalogIsolationFixture(env);
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'zone-approver@fixture.invalid') ON CONFLICT DO NOTHING`, [APPROVER]);
  await admin.query(`DELETE FROM devices WHERE tenant_id = $1`, [TENANT_A]).catch(() => undefined);
  await admin.query(`DELETE FROM stock_movements WHERE tenant_product_ref = $1`, [PRODUCT_A_ACTIVE]);
  await admin.query(
    `INSERT INTO tenant_inventory_settings (tenant_id, count_sessions_enabled, updated_by) VALUES ($1, true, $2)
     ON CONFLICT (tenant_id) DO UPDATE SET count_sessions_enabled = true`,
    [TENANT_A, ACTOR_A],
  );
  const memberships = { findRoleCodeForUserInTenant: async () => 'owner' } as unknown as MembershipRepository;
  const app = env.app as unknown as Pool;
  counts = new CountSessionsService(app, memberships, inventoryOpenQuarantine, inventoryCountSales, inventoryStoreDirectory);
  setting = new CountSessionsSettingService(app, memberships, inventoryStoreDirectory);
}, 180_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

beforeEach(async () => {
  if (skipped()) return;
  for (const t of ['count_observations', 'count_session_expected', 'count_session_lines', 'count_sessions']) await admin.query(`DELETE FROM ${t}`);
  await storeZone(ZONE);
  await storeZone(ZONE, null, STORE_A_Y);
  await siteZone(ZONE);
});

describe('the cut', () => {
  it('is taken when the store and the site use the same zone', async () => {
    if (skipped()) return;
    const id = await open();
    await cut(id);
    expect(await stateOf(id)).toBe('cut_taken');
  });

  it('refuses a store left on UTC while ERPNext is on another zone, names both zones and the fix, and writes nothing', async () => {
    if (skipped()) return;
    await storeZone('UTC');
    const id = await open();
    const r = await refusal(cut(id));
    expect(r.code).toBe('count_timezone_not_ready');
    expect(r.details).toEqual({ reason: 'zones_differ', storeTimezone: 'UTC', siteTimezone: ZONE, retryAt: null });
    const name = (await admin.query(`SELECT name FROM stores WHERE id = $1`, [STORE_A_X])).rows[0].name as string;
    for (const part of [name, 'UTC', ZONE, 'store settings', '26 hours after the change']) expect(r.message).toContain(part);
    const after = await admin.query(`SELECT state, cut_at FROM count_sessions WHERE id = $1`, [id]);
    expect(after.rows[0]).toEqual({ state: 'open', cut_at: null });
    expect((await admin.query(`SELECT 1 FROM count_session_expected WHERE session_id = $1`, [id])).rows).toEqual([]);
  });

  it('names both places when it cannot know which zone is wrong', async () => {
    if (skipped()) return;
    await storeZone('Asia/Riyadh');
    await siteZone('Asia/Dubai');
    const r = await refusal(cut(await open()));
    expect(r.message).toContain('Admin Console store settings');
    expect(r.message).toContain('System Settings');
  });

  it('accepts two names that keep the same time', async () => {
    if (skipped()) return;
    await storeZone('Asia/Riyadh');
    await siteZone('Asia/Kuwait');
    await expect(cut(await open())).resolves.toMatchObject({ state: 'cut_taken' });
  });

  it.each([
    ['never reported', null, undefined],
    ['reported 16 minutes ago', ZONE, { reportedAgo: '16 minutes' }],
  ])('refuses a site zone that was %s', async (_name, zone, at) => {
    if (skipped()) return;
    await siteZone(zone, at);
    const r = await refusal(cut(await open()));
    expect(r.details).toEqual({ reason: 'site_zone_unreported', storeTimezone: ZONE, siteTimezone: null, retryAt: null });
  });

  it('refuses a name PostgreSQL does not know, with its own fix', async () => {
    if (skipped()) return;
    await siteZone('Cairo Time');
    const r = await refusal(cut(await open()));
    expect(r.details).toMatchObject({ reason: 'site_zone_unrecognised', siteTimezone: 'Cairo Time' });
    expect(r.message).toContain('Area/City');
  });

  it.each(['EET', 'GMT'])('refuses the short name %s, which PostgreSQL would read as a fixed offset', async (name) => {
    if (skipped()) return;
    await siteZone(name);
    expect((await refusal(cut(await open()))).details).toMatchObject({ reason: 'site_zone_unrecognised', siteTimezone: name });
  });

  it('waits 26 hours after the store zone changed, and says until when', async () => {
    if (skipped()) return;
    await storeZone(ZONE, '25 hours');
    const r = await refusal(cut(await open()));
    expect(r.details.reason).toBe('zone_changed');
    const wait = new Date(r.details.retryAt!).getTime() - Date.now();
    expect(wait).toBeGreaterThan(55 * 60_000);
    expect(wait).toBeLessThan(65 * 60_000);
    expect(r.message).toContain(r.details.retryAt!);
    await storeZone(ZONE, '27 hours');
    await admin.query(`DELETE FROM count_session_lines`);
    await admin.query(`DELETE FROM count_sessions`);
    await expect(cut(await open())).resolves.toMatchObject({ state: 'cut_taken' });
  });

  it('waits 26 hours after the site zone was first reported or changed', async () => {
    if (skipped()) return;
    await siteZone(ZONE, { sinceAgo: '1 hour' });
    expect((await refusal(cut(await open()))).details.reason).toBe('zone_changed');
  });

  it('cannot slip past a zone change that is not committed yet', async () => {
    if (skipped()) return;
    const id = await open();
    const other = await admin.connect();
    try {
      await other.query('BEGIN');
      await other.query(`SELECT 1 FROM stores WHERE id = $1 FOR UPDATE`, [STORE_A_X]);
      await other.query(`UPDATE stores SET timezone = 'UTC', timezone_changed_at = now() WHERE id = $1`, [STORE_A_X]);
      const attempt = refusal(cut(id));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await other.query('COMMIT');
      expect((await attempt).details.reason).toBe('zones_differ');
    } finally {
      other.release();
    }
  });
});

describe('the clock rules at fixed moments', () => {
  const asApp = <T>(read: (client: PoolClient) => Promise<T>): Promise<T> =>
    runWithTenantContext(env!.app as unknown as Pool, { tenantId: TENANT_A, isPlatformAdmin: false }, read);

  it.each([
    ['2026-10-29T19:59:59Z', false],
    ['2026-10-29T20:00:00Z', true], // 23:00, the first time
    ['2026-10-29T20:59:59Z', true],
    ['2026-10-29T21:30:00Z', true], // 23:30, the second time
    ['2026-10-29T22:00:00Z', false],
    ['2026-04-23T22:00:00Z', false], // set forward: an hour is missing, none repeats
  ])('Cairo at %s is in the repeated hour: %s', async (at, repeated) => {
    if (skipped()) return;
    expect(await asApp((c) => isRepeatedHour(c, CAIRO, new Date(at)))).toBe(repeated);
  });

  it('refuses a cut in the repeated hour, not the approval of one taken then', async () => {
    if (skipped()) return;
    const store = { name: 'S', timezone: CAIRO, timezoneChangedAt: null };
    const site = { status: 'known', name: CAIRO, since: new Date('2025-01-01T00:00:00Z') } as const;
    const at = new Date('2026-10-29T20:30:00Z');
    expect(await asApp((c) => refusalOf(c, store, site, { at, taken: false }))).toMatchObject({ reason: 'clock_change_hour' });
    expect(await asApp((c) => refusalOf(c, store, site, { at, taken: true }))).toBeNull();
  });

  it.each([
    // Athens sets its clock forward on 2026-03-29 at 01:00Z, Cairo four weeks later.
    ['2026-03-26T00:00:00Z', true],
    ['2026-03-28T00:00:00Z', false], // equal now, different in 25 hours
    ['2026-04-10T12:00:00Z', false],
    ['2026-04-24T22:00:00Z', false], // equal again, different 25 hours ago
    ['2026-04-26T00:00:00Z', true],
  ])('Athens and Cairo keep the same time around %s: %s', async (at, same) => {
    if (skipped()) return;
    expect((await asApp((c) => zonesMatching(c, ['Europe/Athens'], CAIRO, new Date(at)))).has('Europe/Athens')).toBe(same);
  });
});

describe('the approval', () => {
  it('goes through when nothing changed', async () => {
    if (skipped()) return;
    const id = await submitted();
    await approve(id);
    // The fixture store has no ERPNext warehouse, so nothing is sent; what counts here is that the approval stands.
    const row = (await admin.query(`SELECT approved_by, approved_at FROM count_sessions WHERE id = $1`, [id])).rows[0];
    expect(row).toEqual({ approved_by: APPROVER, approved_at: expect.any(Date) });
  });

  it('refuses when the zones differ now, keeps the session and says to start a new count', async () => {
    if (skipped()) return;
    const id = await submitted();
    await storeZone('UTC');
    const r = await refusal(approve(id));
    expect(r.details.reason).toBe('zones_differ');
    expect(r.message).toContain('Cancel this count');
    expect(await stateOf(id)).toBe('submitted');
  });

  it.each([
    ['store', () => storeZone(ZONE, '1 hour')],
    ['ERPNext site', () => siteZone(ZONE, { sinceAgo: '1 hour' })],
  ])('refuses when the %s zone changed between the cut and the approval, also back to a matching one', async (_name, change) => {
    if (skipped()) return;
    const id = await submitted();
    await cutAgo(id, '2 hours');
    await change();
    const r = await refusal(approve(id));
    expect(r.details.reason).toBe('zone_changed');
    expect(r.message).toContain('or after it');
    expect(r.message).toContain('Cancel this count');
    expect(await stateOf(id)).toBe('submitted');
  });

  it('compares the zones around the cut, not around the approval', async () => {
    if (skipped()) return;
    // Athens and the site (UTC+2 all year) keep the same time in January 2026 and differ from 29 March 2026.
    const id = await submitted();
    await storeZone('Europe/Athens');
    await siteZone(ZONE, { sinceAgo: '20 years' });
    const cutAt = (at: string): Promise<unknown> => admin.query(`UPDATE count_sessions SET cut_at = $2 WHERE id = $1`, [id, at]);
    await cutAt('2026-04-10T12:00:00Z');
    expect((await refusal(approve(id))).details.reason).toBe('zones_differ');
    await cutAt('2026-01-10T12:00:00Z');
    await approve(id);
    expect(await stateOf(id)).not.toBe('submitted');
  });

  it('keeps the name of the site zone it was checked against (RTV-70)', async () => {
    if (skipped()) return;
    const approvedZone = async (id: string): Promise<unknown> =>
      (await admin.query(`SELECT approved_site_timezone AS z FROM count_sessions WHERE id = $1`, [id])).rows[0].z;
    const id = await submitted();
    expect(await approvedZone(id)).toBeNull();
    await siteZone('Africa/Maputo', { sinceAgo: '20 years' }); // the same local time under another name
    await approve(id);
    expect(await approvedZone(id)).toBe('Africa/Maputo');
  });

  it('refuses while the Connector is silent', async () => {
    if (skipped()) return;
    const id = await submitted();
    await siteZone(ZONE, { reportedAgo: '16 minutes' });
    expect((await refusal(approve(id))).details.reason).toBe('site_zone_unreported');
  });
});

/** RTV-70: ERPNext orders the count's document with the zones of its time, so the store's zone waits until it is settled. */
describe('changing the zone of a store after a count was cut', () => {
  const ctx = { userId: ACTOR_A, tenantId: TENANT_A, storeId: null, isPlatformAdmin: false, source: 'session' as const };
  const to = 'Africa/Cairo';
  const noPricing: StorePricingLifecycle = {
    lockForStoreWrite: async () => undefined,
    bootstrapStore: async () => undefined,
    blocksZoneChange: async () => false,
  };
  const everyStore = {
    findActiveMembership: async () => ({ membershipId: 'm', storeAccessKind: 'all' }),
    canAccessStore: async () => true,
  } as unknown as MembershipRepository;
  const stores = (): StoresService =>
    new StoresService(env!.app as unknown as Pool, new StoresRepository(), everyStore, noPricing);
  const change = (store = STORE_A_X) => stores().update(ctx, store, {}, { timezone: to, expectedCurrentTimezone: ZONE });
  const preview = (zone = to) => stores().previewTimezoneChange(ctx, STORE_A_X, zone);
  const zoneOf = async (store = STORE_A_X): Promise<string> =>
    (await admin.query(`SELECT timezone FROM stores WHERE id = $1`, [store])).rows[0].timezone as string;
  const until = async (id: string): Promise<Date> =>
    (await admin.query(`SELECT cut_at + interval '26 hours' AS t FROM count_sessions WHERE id = $1`, [id])).rows[0].t as Date;

  it('is refused for 26 hours after the cut, says until when, and the preview says the same', async () => {
    if (skipped()) return;
    const id = await submitted();
    await cutAgo(id, '1 hour');
    await approve(id);
    const free = await until(id);
    const r = await refusal(change());
    expect(r.code).toBe('stock_count_blocks_timezone_change');
    expect(r.message).toContain(free.toISOString());
    expect(await zoneOf()).toBe(ZONE);
    expect(await preview()).toMatchObject({ stockCountBlocksChangeUntil: free, blockers: [], canApply: false });
    expect(await preview(ZONE)).toMatchObject({ noOp: true, stockCountBlocksChangeUntil: null });
  });

  it('is refused before the approval too, but not for a cancelled count or another store', async () => {
    if (skipped()) return;
    const id = await open();
    expect((await preview()).stockCountBlocksChangeUntil).toBeNull();
    await cut(id);
    expect((await refusal(change())).code).toBe('stock_count_blocks_timezone_change');
    await change(STORE_A_Y);
    expect(await zoneOf(STORE_A_Y)).toBe(to);
    await counts.cancel(caller, STORE_A_X, id, 'wrong zone');
    expect(await preview()).toMatchObject({ stockCountBlocksChangeUntil: null, canApply: true });
    await change();
    expect(await zoneOf()).toBe(to);
  });

  it('is allowed 27 hours after the cut', async () => {
    if (skipped()) return;
    const id = await submitted();
    await cutAgo(id, '27 hours');
    expect(await preview()).toMatchObject({ stockCountBlocksChangeUntil: null, canApply: true });
    await change();
    expect(await zoneOf()).toBe(to);
  });

  it('cannot slip past a cut that is not committed yet', async () => {
    if (skipped()) return;
    const id = await open();
    const holder = await admin.connect();
    let changing: Promise<Refusal>;
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT 1 FROM stores WHERE id = $1 FOR SHARE`, [STORE_A_X]);
      await holder.query(
        `UPDATE count_sessions SET state = 'cut_taken', cut_at = clock_timestamp(), cut_snapshot = pg_current_snapshot(),
                cut_watermark = '1', cut_taken_by = $2 WHERE id = $1`,
        [id, ACTOR_A],
      );
      changing = refusal(change());
      await new Promise((done) => setTimeout(done, 300));
      await holder.query('COMMIT');
    } finally {
      holder.release();
    }
    expect((await changing).code).toBe('stock_count_blocks_timezone_change');
    expect(await zoneOf()).toBe(ZONE);
  });
});

describe('switching counts on', () => {
  const zoneBoundaries = async (): Promise<unknown[]> =>
    ((await setting.getSetting({ ...caller, isPlatformAdmin: true, allStores: true })).unmetReadiness ?? [])
      .filter((u) => u.code.includes('timezone'))
      .map(({ code, storeId, timezones }) => ({ code, storeId, timezones }));

  it('has no zone boundary when every store matches', async () => {
    if (skipped()) return;
    expect(await zoneBoundaries()).toEqual([]);
  });

  it('names each store that differs, a suspended one too, and is refused', async () => {
    if (skipped()) return;
    await storeZone('UTC', null, STORE_A_Y);
    await admin.query(`UPDATE stores SET is_active = false WHERE id = $1`, [STORE_A_Y]);
    await admin.query(`UPDATE tenant_inventory_settings SET count_sessions_enabled = false WHERE tenant_id = $1`, [TENANT_A]);
    try {
      const expected = { code: 'store_timezone_mismatch', storeId: STORE_A_Y, timezones: { store: 'UTC', erpnextSite: ZONE } };
      expect(await zoneBoundaries()).toEqual([expected]);
      const r = (await refusal(setting.setSetting({ ...caller, isPlatformAdmin: true, allStores: true }, true))) as unknown as {
        code: string;
        details: { unmet: unknown[] };
      };
      expect(r.code).toBe('count_sessions_readiness_unmet');
      expect(r.details.unmet).toContainEqual(expect.objectContaining(expected));
    } finally {
      await admin.query(`UPDATE stores SET is_active = true WHERE id = $1`, [STORE_A_Y]);
      await admin.query(`UPDATE tenant_inventory_settings SET count_sessions_enabled = true WHERE tenant_id = $1`, [TENANT_A]);
    }
  });

  it('names a site zone that is missing or not recognised once, for the tenant', async () => {
    if (skipped()) return;
    await siteZone(null);
    expect(await zoneBoundaries()).toEqual([{ code: 'erp_timezone_unreported', storeId: null, timezones: undefined }]);
    await siteZone('Nowhere/City');
    expect(await zoneBoundaries()).toEqual([
      { code: 'erp_timezone_unrecognised', storeId: null, timezones: { store: null, erpnextSite: 'Nowhere/City' } },
    ]);
  });
});

describe('what the reports and the store settings record', () => {
  const zoneRow = async (reg: string): Promise<{ zone: string | null; reported: Date | null; since: Date | null }> =>
    (
      await admin.query(
        `SELECT site_timezone AS zone, site_timezone_reported_at AS reported, site_timezone_since AS since
           FROM connector_health WHERE connector_registration_id = $1`,
        [reg],
      )
    ).rows[0];

  it('a beat without the zone keeps it but does not refresh it; only another zone restarts "since"', async () => {
    if (skipped()) return;
    const reg = (
      await admin.query(
        `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
         VALUES (gen_random_uuid(), $1, 'beats', 'erp.beats.invalid', 'pilot', $2) RETURNING id`,
        [TENANT_A, ACTOR_A],
      )
    ).rows[0].id as string;
    const health = new ConnectorHealthService(env!.app as unknown as Pool);
    const beat = (siteTimezone?: string) => health.recordHeartbeat({ registrationId: reg, tenantId: TENANT_A }, siteTimezone ? { siteTimezone } : {});

    await beat(); // an older Connector
    expect(await zoneRow(reg)).toEqual({ zone: null, reported: null, since: null });
    await beat(ZONE);
    const first = await zoneRow(reg);
    expect(first).toEqual({ zone: ZONE, reported: expect.any(Date), since: first.reported });
    await beat();
    expect(await zoneRow(reg)).toEqual(first);
    await beat(ZONE);
    const again = await zoneRow(reg);
    expect(again.since).toEqual(first.since);
    expect(again.reported!.getTime()).toBeGreaterThan(first.reported!.getTime());
    await beat('UTC');
    const changed = await zoneRow(reg);
    expect(changed).toMatchObject({ zone: 'UTC', since: changed.reported });
    expect((await health.getHealth({ tenantId: TENANT_A, registrationId: reg }))?.siteTimezone).toEqual({
      name: 'UTC',
      reportedAt: changed.reported!.toISOString(),
    });
    await admin.query(`DELETE FROM connector_registration WHERE id = $1`, [reg]);
  });

  it('a store zone change is stamped; the same zone or another field is not', async () => {
    if (skipped()) return;
    const stores = new StoresRepository();
    const update = (next: { name?: string; timezone?: string }) =>
      runWithTenantContext(env!.app as unknown as Pool, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) => stores.update(c, STORE_A_X, next));
    const changedAt = async (): Promise<Date | null> =>
      (await admin.query(`SELECT timezone_changed_at AS t FROM stores WHERE id = $1`, [STORE_A_X])).rows[0].t;

    await update({ timezone: ZONE });
    expect(await changedAt()).toBeNull();
    await update({ timezone: 'UTC' });
    const at = await changedAt();
    expect(at).toBeInstanceOf(Date);
    await update({ timezone: 'UTC' });
    expect(await changedAt()).toEqual(at);
  });
});
