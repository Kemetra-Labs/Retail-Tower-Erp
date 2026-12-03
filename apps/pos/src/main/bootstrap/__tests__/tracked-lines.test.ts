import { describe, expect, it, vi } from 'vitest';

vi.mock('../env.js', () => ({ resolveApiBaseUrl: () => 'https://bc.test' }));

import { registerTrackedLines } from '../tracked-lines.js';
import type { CatalogueDeps } from '../catalogue.js';
import type { SafetyFeedService } from '../../inventory-safety/safety-feed-service.js';
import { TRACKED_LINES_IPC_CHANNELS } from '../../../shared/tracked-lines/channels.js';

/**
 * RT-454 S3 — `registerTrackedLines` wiring: the three `trackedLines:*` handlers, the session gate, the
 * safety gate, and the credential taken from the operator session (envelope for a manager, device token
 * plus `operatorUserId` for a cashier). Nothing is sent while tracked selling is off.
 */

const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const USER = '0192F5A2-3B4C-7D8E-9F01-0000000000E1';

type Handler = (event: unknown, request?: unknown) => Promise<unknown>;

const LOT_LIST = {
  productId: PRODUCT,
  businessDate: '2026-12-03',
  fefoPolicy: 'suggest',
  safetyRevision: 3,
  lots: [],
};

function wire(session: Record<string, unknown> | null, enabled: boolean) {
  const handlers = new Map<string, Handler>();
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const backendFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init });
    return Promise.resolve(new Response(JSON.stringify(LOT_LIST), { status: 200 }));
  });
  const deps = {
    guardedIpcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
    operatorSessionManager: { getCurrent: () => session },
    operatorEnvelopeHolder: { get: (id: string) => (id === 'bs-1' ? 'envelope-token' : null) },
    readSendableDeviceToken: () => Promise.resolve('device-token'),
    backendFetch,
  } as unknown as CatalogueDeps;
  const safety = {
    view: () =>
      Promise.resolve({
        trackedSellingEnabled: enabled,
        stale: false,
        revision: enabled ? 3 : null,
        syncedAt: enabled ? '2026-12-03T06:00:00.000Z' : null,
      }),
    sync: vi.fn(() => Promise.resolve('synced' as const)),
  } as unknown as SafetyFeedService;
  registerTrackedLines(deps, safety);
  const call = (channel: string, request?: unknown): Promise<unknown> => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error(`no handler for ${channel}`);
    return handler({}, request);
  };
  return { handlers, calls, backendFetch, call };
}

const MANAGER = { role: 'manager', backend_session_id: 'bs-1', admission_id: null, user_id: USER };
const CASHIER = { role: 'cashier', backend_session_id: null, admission_id: 'adm-1', user_id: USER };

describe('registerTrackedLines', () => {
  it('registers the three trackedLines channels', () => {
    const { handlers } = wire(MANAGER, true);
    expect([...handlers.keys()].sort()).toEqual(
      Object.values(TRACKED_LINES_IPC_CHANNELS).slice().sort(),
    );
  });

  it('reads the lot list with the manager envelope', async () => {
    const { calls, call } = wire(MANAGER, true);
    const response = await call(TRACKED_LINES_IPC_CHANNELS.LOTS, { product_id: PRODUCT });
    expect(response).toMatchObject({ kind: 'ok' });
    expect(new Headers(calls[0]?.init?.headers).get('Authorization')).toBe('Bearer envelope-token');
  });

  it('sends a cashier validation with the device token and the session user', async () => {
    const { calls, call } = wire(CASHIER, true);
    await call(TRACKED_LINES_IPC_CHANNELS.VALIDATE, {
      product_id: PRODUCT,
      code: 'LOT-42',
      quantity: '1',
      selection: 'scanned',
      draft_line_ref: 'line-1',
    });
    const init = calls[0]?.init;
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer device-token');
    expect(JSON.parse(init?.body as string)).toMatchObject({ operatorUserId: USER.toLowerCase() });
  });

  it('sends nothing while tracked selling is off', async () => {
    const { backendFetch, call } = wire(MANAGER, false);
    expect(await call(TRACKED_LINES_IPC_CHANNELS.LOTS, { product_id: PRODUCT })).toMatchObject({
      kind: 'off',
    });
    expect(backendFetch).not.toHaveBeenCalled();
  });

  it('refuses without an operator session', async () => {
    const { backendFetch, call } = wire(null, true);
    expect(await call(TRACKED_LINES_IPC_CHANNELS.LOTS, { product_id: PRODUCT })).toMatchObject({
      kind: 'refused',
      reason: 'no_session',
    });
    expect(backendFetch).not.toHaveBeenCalled();
  });
});
