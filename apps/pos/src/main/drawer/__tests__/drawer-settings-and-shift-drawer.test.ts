/**
 * RTV-154 — the till's drawer setting (manager or admin only) and the drawer openings for shift
 * work, over the real migrations (sql.js) and the real audit emitter, with a fake transport.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Role } from '../../../shared/operator/role.js';
import { AuditEmitter } from '../../audit/audit-emitter.js';
import { bindAuditEventsStoreDb } from '../../audit/audit-events-store.js';
import { handleFor } from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import {
  freshSalesSyncDb,
  initSalesSyncSql,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import type { DrawerKickResult } from '../drawer-kick-transport.js';
import { bindDrawerSettingRepository } from '../drawer-setting-repository.js';
import { createDrawerSettingsService } from '../drawer-settings-service.js';
import { createShiftDrawer } from '../shift-drawer.js';

const SHIFT = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const WHO = {
  operator_id: 'op-1',
  operator_session_id: 'sess-1',
  tenant_id: 'tenant-1',
  branch_id: 'branch-1',
  terminal_id: 'terminal-1',
};
const OPENED: DrawerKickResult = { ok: true };
const FAULT: DrawerKickResult = { ok: false, failure_reason: 'printer_dk_failure' };

let db: SqlJsDatabase;
let events: number;

beforeAll(async () => {
  await initSalesSyncSql();
});

beforeEach(() => {
  db = freshSalesSyncDb();
  events = 0;
});

afterEach(() => {
  db.close();
});

const newEventId = (): string =>
  `0192f5a2-3b4c-7d8e-9f01-${(events += 1).toString(16).padStart(12, '0')}`;
const audit = () => new AuditEmitter(bindAuditEventsStoreDb(handleFor(db)));
const audited = (): unknown[][] =>
  db.exec(
    `SELECT action_category, acting_operator_id, shift_id, payload FROM audit_events
      ORDER BY rowid`,
  )[0]?.values ?? [];

function settings(role: Role | null, result: DrawerKickResult = OPENED) {
  const kick = vi.fn(() => Promise.resolve(result));
  const repo = bindDrawerSettingRepository(handleFor(db));
  const service = createDrawerSettingsService({
    getSession: () => (role === null ? null : { ...WHO, role }),
    isSessionLocked: () => false,
    repo,
    transport: { kick },
    audit: audit(),
    transaction: (fn) => {
      fn();
    },
    now: () => '2026-12-26T08:00:00.000Z',
    newEventId,
  });
  return { service, repo, kick };
}

describe('the drawer setting', () => {
  it('is off until a manager turns it on, and each change is audited once', async () => {
    const { service, repo } = settings('manager');
    await expect(service.get()).resolves.toEqual({ kind: 'ok', hasDrawer: false });
    await service.set({ hasDrawer: true });
    await service.set({ hasDrawer: true });
    expect(repo.hasDrawer()).toBe(true);
    expect(audited()).toEqual([
      ['terminal.drawer.configured', 'op-1', null, expect.stringContaining('true')],
    ]);
  });

  it('can be turned off again', async () => {
    const { service, repo } = settings('manager');
    await service.set({ hasDrawer: true });
    await service.set({ hasDrawer: false });
    expect(repo.hasDrawer()).toBe(false);
  });

  it.each([
    ['cashier', 'not_manager'],
    [null, 'not_signed_in'],
  ] as const)('refuses %s with %s: no change and no opening', async (role, reason) => {
    const { service, repo, kick } = settings(role);
    const refusal = { kind: 'refused', reason };
    await expect(service.get()).resolves.toEqual(refusal);
    await expect(service.set({ hasDrawer: true })).resolves.toEqual(refusal);
    await expect(service.test()).resolves.toEqual(refusal);
    expect(repo.hasDrawer()).toBe(false);
    expect(kick).not.toHaveBeenCalled();
  });

  it.each([
    [OPENED, { kind: 'accepted' }, 'accepted'],
    [FAULT, { kind: 'failed' }, 'failed'],
  ])('audits a test opening', async (result, answer, outcome) => {
    const { service } = settings('admin', result);
    await expect(service.test()).resolves.toEqual(answer);
    expect(audited()).toEqual([
      ['terminal.drawer.test_opened', 'op-1', null, expect.stringContaining(outcome)],
    ]);
  });

  it('says a till without a drawer has none to test', async () => {
    const { service } = settings('manager', { ok: false, failure_reason: 'no_drawer_configured' });
    await expect(service.test()).resolves.toEqual({ kind: 'refused', reason: 'no_drawer' });
    expect(audited()).toEqual([]);
  });
});

function shiftDrawer(results: DrawerKickResult[] = [], hasDrawer = true) {
  const kick = vi.fn(() => Promise.resolve(results.shift() ?? OPENED));
  const emitter = audit();
  const drawer = createShiftDrawer({
    db: handleFor(db),
    transport: { kick },
    hasDrawer: () => hasDrawer,
    actor: () => WHO,
    audit: (event) => {
      emitter.emit(event);
    },
    now: () => '2026-12-26T08:00:00.000Z',
    newEventId,
  });
  return { drawer, kick };
}

describe('drawer openings for shift work', () => {
  it('records who opened it, for what, and on which shift', async () => {
    const { drawer } = shiftDrawer();
    await expect(
      drawer.open({ purpose: 'cash_out', shiftId: SHIFT, movementId: 'm-1' }),
    ).resolves.toBe('opened');
    expect(audited()).toEqual([
      ['shift.drawer.opened', 'op-1', SHIFT, expect.stringContaining('cash_out')],
    ]);
  });

  it('opens once per shift for the closing count, and again only after a failure', async () => {
    const { drawer, kick } = shiftDrawer([FAULT, OPENED]);
    const count = { purpose: 'closing_count', shiftId: SHIFT } as const;
    await expect(drawer.open(count)).resolves.toBe('failed');
    await expect(drawer.open(count)).resolves.toBe('opened');
    await expect(drawer.open(count)).resolves.toBe('already_opened');
    // A restarted till reads the same record.
    await expect(shiftDrawer().drawer.open(count)).resolves.toBe('already_opened');
    expect(kick).toHaveBeenCalledTimes(2);
  });

  it('does not send two pulses for two presses at once', async () => {
    const { drawer, kick } = shiftDrawer();
    const count = { purpose: 'closing_count', shiftId: SHIFT } as const;
    const answers = await Promise.all([drawer.open(count), drawer.open(count)]);
    expect(answers).toEqual(['opened', 'opened']);
    expect(kick).toHaveBeenCalledTimes(1);
  });

  it('does nothing and records nothing on a till with no drawer', async () => {
    const { drawer, kick } = shiftDrawer([], false);
    await expect(drawer.open({ purpose: 'opening_float', shiftId: SHIFT })).resolves.toBe(
      'no_drawer',
    );
    expect(kick).not.toHaveBeenCalled();
    expect(audited()).toEqual([]);
  });
});

describe('shift drawer — faults never reach the shift action', () => {
  it('says whether the till has a drawer', () => {
    expect(shiftDrawer().drawer.hasDrawer()).toBe(true);
    expect(shiftDrawer([], false).drawer.hasDrawer()).toBe(false);
  });

  it('records a transport that throws as a failed opening', async () => {
    const { drawer, kick } = shiftDrawer();
    kick.mockRejectedValueOnce(new Error('usb'));
    await expect(drawer.open({ purpose: 'cash_in', shiftId: SHIFT })).resolves.toBe('failed');
    expect(audited()[0]?.[0]).toBe('shift.drawer.failed');
  });

  it('keeps an opening whose audit cannot be written, and still opens the count once', async () => {
    const warn = vi.fn();
    const drawer = createShiftDrawer({
      db: handleFor(db),
      transport: { kick: () => Promise.resolve(OPENED) },
      hasDrawer: () => true,
      actor: () => WHO,
      audit: () => {
        throw new Error('disk full');
      },
      now: () => '2026-12-26T08:00:00.000Z',
      newEventId,
      logger: { warn },
    });
    const count = { purpose: 'closing_count', shiftId: SHIFT } as const;
    await expect(drawer.open(count)).resolves.toBe('opened');
    await expect(drawer.open(count)).resolves.toBe('already_opened');
    expect(warn).toHaveBeenCalledWith({ err_name: 'Error' }, 'shift_drawer:audit_failed');
  });
});
