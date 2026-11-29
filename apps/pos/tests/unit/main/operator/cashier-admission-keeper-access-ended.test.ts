import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CashierAdmissionKeeper,
  SAFE_POINT_RECHECK_MS,
  heartbeatIntervalMs,
} from '../../../../src/main/operator/cashier-admission-keeper.js';
import { SessionManager } from '../../../../src/main/operator/session-manager.js';
import type { CashierAdmissionResult } from '../../../../src/main/operator/cashier-admission-client.js';
import {
  ADMITTED,
  FAKE_ADMISSION_ID,
  FAKE_GENERATION,
  FAKE_USER_ID,
  fakeCashierAdmission,
} from '../../../../src/main/operator/__tests__/__helpers__/fake-cashier-admission.js';

/**
 * RT-1622 (owner decisions 1 and 2) — a heartbeat or reconcile `refused` that
 * names `authorization_revoked` does exactly what a plain 403 does today
 * (grant invalidated, session latched `account_disabled_mid_session`, ended at
 * its first safe point, nothing reversed) AND raises the "access ended" notice
 * for that cashier. A plain 403 raises nothing.
 */

const TTL_S = 600;
const HALF_TTL_MS = heartbeatIntervalMs(TTL_S);
const OPERATOR_ID = 'user_clerk_1';
const REVOKED: CashierAdmissionResult = {
  kind: 'refused',
  admissionEnded: 'authorization_revoked',
};

function setup() {
  const sessions = new SessionManager();
  const fake = fakeCashierAdmission({ ...ADMITTED, admission_ttl_seconds: TTL_S });
  fake.setReconcile({ ...ADMITTED, admission_ttl_seconds: TTL_S });
  const safe = { value: true };
  const ends: (string | undefined)[] = [];
  sessions.onEnded((_r, cause) => ends.push(cause));
  const raised: string[] = [];
  const keeper = new CashierAdmissionKeeper({
    sessionManager: sessions,
    admission: fake.deps,
    isAtSafePoint: () => safe.value,
    onAccessEnded: (operator_id) => raised.push(operator_id),
  });
  return { sessions, fake, keeper, safe, ends, raised };
}

const BASE = {
  operator_id: OPERATOR_ID,
  display_name: 'Mona',
  role: 'cashier' as const,
  tenant_id: 't1',
  branch_id: 'b1',
  backend_session_id: '',
};

function signInOnline(sessions: SessionManager) {
  return sessions.create({
    ...BASE,
    cashier_admission: {
      user_id: FAKE_USER_ID,
      admission_id: FAKE_ADMISSION_ID,
      admission_ttl_seconds: TTL_S,
      offline_grace_seconds: 86_400,
      admission_generation: FAKE_GENERATION,
    },
  });
}

function signInOffline(sessions: SessionManager) {
  return sessions.create({
    ...BASE,
    offline_admission: {
      user_id: FAKE_USER_ID,
      valid_until_ms: Date.now() + 3_600_000,
      deadline_mono_ms: performance.now() + 3_600_000,
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RT-1622 heartbeat: refused with authorization_revoked', () => {
  it('latches, invalidates the grant, ends account_disabled_mid_session and raises the notice', async () => {
    const h = setup();
    signInOnline(h.sessions);
    h.fake.setAdmit(REVOKED);
    await vi.advanceTimersByTimeAsync(HALF_TTL_MS);
    expect(h.fake.invalidated).toEqual([{ reason: 'refused', user_id: FAKE_USER_ID }]);
    expect(h.ends).toEqual(['account_disabled_mid_session']);
    expect(h.raised).toEqual([OPERATOR_ID]);
  });

  it('mid-tender: the notice is raised at once, the end still waits for the safe point', async () => {
    const h = setup();
    const record = signInOnline(h.sessions);
    h.safe.value = false;
    h.fake.setAdmit(REVOKED);
    await vi.advanceTimersByTimeAsync(HALF_TTL_MS);
    expect(h.sessions.getCurrent()?.id).toBe(record.id);
    expect(h.sessions.getCurrent()?.authority_latch).toBe('account_disabled_mid_session');
    expect(h.raised).toEqual([OPERATOR_ID]);
    expect(h.ends).toEqual([]);
    h.safe.value = true;
    await vi.advanceTimersByTimeAsync(SAFE_POINT_RECHECK_MS);
    expect(h.ends).toEqual(['account_disabled_mid_session']);
    expect(h.fake.admitCalls).toHaveLength(1);
  });

  it('a plain 403 behaves as today and raises no notice', async () => {
    const h = setup();
    signInOnline(h.sessions);
    h.fake.setAdmit({ kind: 'refused' });
    await vi.advanceTimersByTimeAsync(HALF_TTL_MS);
    expect(h.fake.invalidated).toEqual([{ reason: 'refused', user_id: FAKE_USER_ID }]);
    expect(h.ends).toEqual(['account_disabled_mid_session']);
    expect(h.raised).toEqual([]);
  });

  it('an orphaned answer (the session is gone) raises no notice', async () => {
    const h = setup();
    signInOnline(h.sessions);
    let settle: (r: CashierAdmissionResult) => void = () => undefined;
    h.fake.setAdmit(
      () =>
        new Promise<CashierAdmissionResult>((resolve) => {
          settle = resolve;
        }),
    );
    await vi.advanceTimersByTimeAsync(HALF_TTL_MS);
    h.sessions.end('signed_out');
    settle(REVOKED);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.raised).toEqual([]);
  });

  it('a throwing notice hook never breaks the latch', async () => {
    const sessions = new SessionManager();
    const fake = fakeCashierAdmission({ ...ADMITTED, admission_ttl_seconds: TTL_S });
    const ends: (string | undefined)[] = [];
    sessions.onEnded((_r, cause) => ends.push(cause));
    new CashierAdmissionKeeper({
      sessionManager: sessions,
      admission: fake.deps,
      isAtSafePoint: () => true,
      onAccessEnded: () => {
        throw new Error('boom');
      },
    });
    signInOnline(sessions);
    fake.setAdmit(REVOKED);
    await vi.advanceTimersByTimeAsync(HALF_TTL_MS);
    expect(ends).toEqual(['account_disabled_mid_session']);
  });
});

describe('RT-1622 offline reconcile: refused with authorization_revoked', () => {
  it('latches, invalidates the grant, ends account_disabled_mid_session and raises the notice', async () => {
    const h = setup();
    h.fake.setReconcile(REVOKED);
    signInOffline(h.sessions);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.fake.invalidated).toEqual([{ reason: 'refused', user_id: FAKE_USER_ID }]);
    expect(h.ends).toEqual(['account_disabled_mid_session']);
    expect(h.raised).toEqual([OPERATOR_ID]);
  });

  it('a plain 403 behaves as today and raises no notice', async () => {
    const h = setup();
    h.fake.setReconcile({ kind: 'refused' });
    signInOffline(h.sessions);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.ends).toEqual(['account_disabled_mid_session']);
    expect(h.raised).toEqual([]);
  });

  it('after stop() nothing is raised', async () => {
    const h = setup();
    let settle: (r: CashierAdmissionResult) => void = () => undefined;
    h.fake.setReconcile(
      () =>
        new Promise<CashierAdmissionResult>((resolve) => {
          settle = resolve;
        }),
    );
    signInOffline(h.sessions);
    await vi.advanceTimersByTimeAsync(0);
    h.keeper.stop();
    settle(REVOKED);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.raised).toEqual([]);
  });
});
