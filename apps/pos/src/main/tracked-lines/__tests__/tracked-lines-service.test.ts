import { describe, expect, it, vi } from 'vitest';

import type {
  TrackedLineCredential,
  TrackedLinesClient,
  ValidateTrackedLineInput,
} from '../tracked-lines-client.js';
import { createTrackedLinesService, isValidRequest } from '../tracked-lines-service.js';

const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const LOT = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const VALIDATION = '0192f5a2-3b4c-7d8e-9f01-0000000000e1';
const CREDENTIAL: TrackedLineCredential = { kind: 'envelope', token: 'env' };

const INPUT: ValidateTrackedLineInput = {
  productId: PRODUCT,
  identity: { identityId: LOT },
  quantity: '1',
  selection: 'operator_selected',
  draftLineRef: 'line-1',
};

const LIST = {
  productId: PRODUCT,
  businessDate: '2026-12-03',
  fefoPolicy: 'suggest' as const,
  safetyRevision: 4,
  lots: [],
};

function harness(opts: {
  enabled?: boolean;
  revision?: number | null;
  credential?: TrackedLineCredential | null;
  serverRevision?: number;
}) {
  const listLots = vi.fn<TrackedLinesClient['listLots']>(() =>
    Promise.resolve({
      kind: 'ok',
      list: { ...LIST, safetyRevision: opts.serverRevision ?? 4 },
    }),
  );
  const validate = vi.fn<TrackedLinesClient['validate']>(() =>
    Promise.resolve({
      kind: 'ok',
      validation: {
        outcome: 'refused',
        reason: 'held',
        validationId: VALIDATION,
        validatedAt: '2026-12-03T07:00:00.000Z',
        safetyRevision: opts.serverRevision ?? 4,
      },
    }),
  );
  const sync = vi.fn(() => Promise.resolve('synced' as const));
  const service = createTrackedLinesService({
    client: { listLots, validate },
    safety: {
      view: () =>
        Promise.resolve({
          trackedSellingEnabled: opts.enabled ?? true,
          stale: false,
          revision: opts.revision === undefined ? 4 : opts.revision,
          syncedAt: '2026-12-03T06:59:00.000Z',
        }),
      sync,
    },
    resolveCredential: () =>
      Promise.resolve(opts.credential === undefined ? CREDENTIAL : opts.credential),
  });
  return { service, listLots, validate, sync };
}

describe('tracked-lines service — the gate', () => {
  it('answers off and calls nothing while tracked selling is off', async () => {
    const { service, listLots, validate } = harness({ enabled: false });
    expect(await service.listLots(PRODUCT)).toEqual({ kind: 'off' });
    expect(await service.validate(INPUT)).toEqual({ kind: 'off' });
    expect(listLots).not.toHaveBeenCalled();
    expect(validate).not.toHaveBeenCalled();
  });

  it('answers off before any sync', async () => {
    const { service, validate } = harness({ revision: null });
    expect(await service.validate(INPUT)).toEqual({ kind: 'off' });
    expect(validate).not.toHaveBeenCalled();
  });

  it('is unavailable without a credential', async () => {
    const { service, validate } = harness({ credential: null });
    expect(await service.validate(INPUT)).toEqual({ kind: 'unavailable' });
    expect(validate).not.toHaveBeenCalled();
  });

  it('passes the session credential to the client', async () => {
    const { service, listLots, validate } = harness({});
    expect((await service.listLots(PRODUCT)).kind).toBe('ok');
    expect((await service.validate(INPUT)).kind).toBe('ok');
    expect(listLots).toHaveBeenCalledWith(PRODUCT, CREDENTIAL);
    expect(validate).toHaveBeenCalledWith(INPUT, CREDENTIAL);
  });
});

describe('tracked-lines service — requests and revisions', () => {
  it.each([
    ['a bad product id', { ...INPUT, productId: 'p' }],
    ['a bad identity id', { ...INPUT, identity: { identityId: 'x' } }],
    ['an empty code', { ...INPUT, identity: { code: '' } }],
    ['a long code', { ...INPUT, identity: { code: 'x'.repeat(129) } }],
    ['a bad scanned expiry', { ...INPUT, identity: { code: 'A1', expiryDate: '2027/01/31' } }],
    ['a zero quantity', { ...INPUT, quantity: '0.000' }],
    ['a negative quantity', { ...INPUT, quantity: '-1' }],
    ['an unknown selection', { ...INPUT, selection: 'guessed' as never }],
    ['an empty line ref', { ...INPUT, draftLineRef: '' }],
    ['a long line ref', { ...INPUT, draftLineRef: 'x'.repeat(101) }],
  ])('refuses %s before asking', async (_name, input) => {
    expect(isValidRequest(input)).toBe(false);
    const { service, validate } = harness({});
    expect(await service.validate(input)).toEqual({ kind: 'invalid_request' });
    expect(validate).not.toHaveBeenCalled();
  });

  it('accepts a scanned code with its expiry and a fractional quantity', () => {
    expect(
      isValidRequest({
        ...INPUT,
        identity: { code: 'A1', expiryDate: '2027-01-31' },
        quantity: '0.5',
      }),
    ).toBe(true);
  });

  it('refuses a malformed product id for the lot list', async () => {
    const { service, listLots } = harness({});
    expect(await service.listLots('x')).toEqual({ kind: 'invalid_request' });
    expect(listLots).not.toHaveBeenCalled();
  });

  it('starts a safety sync when the server is ahead of the till', async () => {
    const { service, sync } = harness({ serverRevision: 6 });
    await service.validate(INPUT);
    await service.listLots(PRODUCT);
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('does not sync when the till is current', async () => {
    const { service, sync } = harness({ serverRevision: 4 });
    await service.validate(INPUT);
    expect(sync).not.toHaveBeenCalled();
  });
});
