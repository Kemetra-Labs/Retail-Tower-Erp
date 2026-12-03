import { describe, expect, it, vi } from 'vitest';
import type { IpcMain } from 'electron';

import { TRACKED_LINES_IPC_CHANNELS } from '../../../shared/tracked-lines/channels.js';
import { registerTrackedLinesHandlers, validateInputOf } from '../tracked-lines.js';
import type { TrackedLinesService } from '../../tracked-lines/tracked-lines-service.js';

const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const LOT = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const VALIDATION = '0192f5a2-3b4c-7d8e-9f01-0000000000e1';
const COMMON = {
  validationId: VALIDATION,
  validatedAt: '2026-12-03T07:00:00.000Z',
  safetyRevision: 4,
};
const A1 = { identityId: LOT, code: 'A1', expiryDate: '2027-01-31' };

type Handler = (event: unknown, request?: unknown) => Promise<unknown>;

function wire(service: Partial<TrackedLinesService>, session = true) {
  const handlers = new Map<string, Handler>();
  registerTrackedLinesHandlers(
    { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) } as unknown as IpcMain,
    {
      service: {
        listLots: vi.fn(() => Promise.resolve({ kind: 'off' as const })),
        validate: vi.fn(() => Promise.resolve({ kind: 'off' as const })),
        ...service,
      },
      safety: {
        view: () =>
          Promise.resolve({
            trackedSellingEnabled: true,
            stale: false,
            revision: 4,
            syncedAt: '2026-12-03T06:59:00.000Z',
          }),
      },
      hasSession: () => session,
    },
  );
  const call = (channel: string, request?: unknown) => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error(`no handler for ${channel}`);
    return handler({}, request);
  };
  return call;
}

const VALID = {
  product_id: PRODUCT,
  identity_id: LOT,
  quantity: '1',
  selection: 'fefo_suggested',
  draft_line_ref: 'line-1',
};

describe('trackedLines IPC', () => {
  it('refuses every channel without a session', async () => {
    const call = wire({}, false);
    for (const channel of Object.values(TRACKED_LINES_IPC_CHANNELS)) {
      expect(await call(channel, VALID)).toEqual({ kind: 'refused', reason: 'no_session' });
    }
  });

  it('reports the gate as status', async () => {
    expect(await wire({})(TRACKED_LINES_IPC_CHANNELS.STATUS, {})).toEqual({
      kind: 'ok',
      tracked_selling_enabled: true,
      stale: false,
      safety_revision: 4,
      synced_at: '2026-12-03T06:59:00.000Z',
    });
  });

  it('maps the lot list to the bridge shape', async () => {
    const call = wire({
      listLots: () =>
        Promise.resolve({
          kind: 'ok',
          list: {
            productId: PRODUCT,
            businessDate: '2026-12-03',
            fefoPolicy: 'suggest',
            safetyRevision: 4,
            lots: [{ ...A1, fefoRank: 1, sellablePosition: '3' }],
          },
        }),
    });
    expect(await call(TRACKED_LINES_IPC_CHANNELS.LOTS, { product_id: PRODUCT })).toEqual({
      kind: 'ok',
      product_id: PRODUCT,
      business_date: '2026-12-03',
      fefo_policy: 'suggest',
      safety_revision: 4,
      lots: [
        {
          identity_id: LOT,
          code: 'A1',
          expiry_date: '2027-01-31',
          fefo_rank: 1,
          sellable_position: '3',
        },
      ],
    });
  });

  it.each(['off', 'unavailable'] as const)(
    'passes %s through for lots and validate',
    async (kind) => {
      const call = wire({
        listLots: () => Promise.resolve({ kind }),
        validate: () => Promise.resolve({ kind }),
      });
      expect(await call(TRACKED_LINES_IPC_CHANNELS.LOTS, { product_id: PRODUCT })).toEqual({
        kind,
      });
      expect(await call(TRACKED_LINES_IPC_CHANNELS.VALIDATE, VALID)).toEqual({ kind });
    },
  );

  it('refuses a malformed lots request and a service invalid_request', async () => {
    const call = wire({
      listLots: () => Promise.resolve({ kind: 'invalid_request' }),
      validate: () => Promise.resolve({ kind: 'invalid_request' }),
    });
    const refused = { kind: 'refused', reason: 'invalid_request' };
    expect(await call(TRACKED_LINES_IPC_CHANNELS.LOTS, null)).toEqual(refused);
    expect(await call(TRACKED_LINES_IPC_CHANNELS.LOTS, { product_id: 'x' })).toEqual(refused);
    expect(await call(TRACKED_LINES_IPC_CHANNELS.VALIDATE, VALID)).toEqual(refused);
    expect(await call(TRACKED_LINES_IPC_CHANNELS.VALIDATE, 'nope')).toEqual(refused);
  });

  it('maps an acceptance and its FEFO suggestion', async () => {
    const call = wire({
      validate: () =>
        Promise.resolve({
          kind: 'ok',
          validation: { ...COMMON, outcome: 'accepted', identity: A1, fefoSuggestion: null },
        }),
    });
    expect(await call(TRACKED_LINES_IPC_CHANNELS.VALIDATE, VALID)).toEqual({
      kind: 'accepted',
      validation_id: VALIDATION,
      validated_at: '2026-12-03T07:00:00.000Z',
      safety_revision: 4,
      identity: { identity_id: LOT, code: 'A1', expiry_date: '2027-01-31' },
      fefo_suggestion: null,
    });
  });

  it('maps a lot refusal with its reason', async () => {
    const call = wire({
      validate: () =>
        Promise.resolve({
          kind: 'ok',
          validation: { ...COMMON, outcome: 'refused', reason: 'expired' },
        }),
    });
    expect(await call(TRACKED_LINES_IPC_CHANNELS.VALIDATE, VALID)).toMatchObject({
      kind: 'refused_lot',
      reason: 'expired',
      validation_id: VALIDATION,
    });
  });

  it('maps a suggested lot on an acceptance', async () => {
    const call = wire({
      validate: () =>
        Promise.resolve({
          kind: 'ok',
          validation: { ...COMMON, outcome: 'accepted', identity: A1, fefoSuggestion: A1 },
        }),
    });
    expect(await call(TRACKED_LINES_IPC_CHANNELS.VALIDATE, VALID)).toMatchObject({
      fefo_suggestion: { identity_id: LOT },
    });
  });
});

describe('validateInputOf', () => {
  it('reads an identity id or a scanned code, never both', () => {
    expect(validateInputOf(VALID)?.identity).toEqual({ identityId: LOT });
    const scanned = { ...VALID, identity_id: undefined, code: 'A1', expiry_date: '2027-01-31' };
    expect(validateInputOf(scanned)?.identity).toEqual({ code: 'A1', expiryDate: '2027-01-31' });
    expect(validateInputOf({ ...VALID, identity_id: undefined, code: 'A1' })?.identity).toEqual({
      code: 'A1',
    });
  });

  it.each([
    ['both id and code', { ...VALID, code: 'A1' }],
    ['an expiry with an id', { ...VALID, expiry_date: '2027-01-31' }],
    ['neither id nor code', { ...VALID, identity_id: undefined }],
    ['a numeric code', { ...VALID, identity_id: undefined, code: 7 }],
    ['a numeric quantity', { ...VALID, quantity: 1 }],
    ['a missing selection', { ...VALID, selection: undefined }],
    ['a missing line ref', { ...VALID, draft_line_ref: undefined }],
    ['a missing product', { ...VALID, product_id: undefined }],
    ['an array', [VALID]],
  ])('rejects %s', (_name, request) => {
    expect(validateInputOf(request)).toBeNull();
  });
});
