import { describe, expect, it } from 'vitest';

import {
  createTrackedLinesClient,
  readLotList,
  readValidation,
  TRACKED_LINE_VALIDATIONS_PATH,
  trackedLotsPath,
  validationBody,
  type ValidateTrackedLineInput,
} from '../tracked-lines-client.js';

const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const LOT = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const LOT2 = '0192f5a2-3b4c-7d8e-9f01-0000000000c2';
const VALIDATION = '0192f5a2-3b4c-7d8e-9f01-0000000000e1';
const USER = '0192f5a2-3b4c-7d8e-9f01-0000000000f1';

const ENVELOPE = { kind: 'envelope', token: 'env-token' } as const;
const DEVICE = { kind: 'device', token: 'device-token', operatorUserId: USER } as const;

const INPUT: ValidateTrackedLineInput = {
  productId: PRODUCT,
  identity: { identityId: LOT },
  quantity: '2',
  selection: 'fefo_suggested',
  draftLineRef: 'line-1',
};

function lotList(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    productId: PRODUCT,
    businessDate: '2026-12-03',
    fefoPolicy: 'suggest',
    safetyRevision: 4,
    lots: [
      {
        identityId: LOT,
        code: 'A1',
        expiryDate: '2027-01-31',
        fefoRank: 1,
        sellablePosition: '12',
      },
      { identityId: LOT2, code: 'B2', expiryDate: null, fefoRank: 2, sellablePosition: null },
    ],
    ...over,
  };
}

function accepted(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    outcome: 'accepted',
    validationId: VALIDATION,
    validatedAt: '2026-12-03T07:00:00.000Z',
    safetyRevision: 4,
    identity: { identityId: LOT, code: 'A1', expiryDate: '2027-01-31' },
    fefoSuggestion: { identityId: LOT2, code: 'B2', expiryDate: '2026-12-31' },
    ...over,
  };
}

const json = (body: unknown, status = 200): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

function recording(answer: () => Promise<Response>) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init });
    return answer();
  };
  return { client: createTrackedLinesClient({ baseUrl: 'https://bc.test', fetch }), calls };
}

describe('tracked-lines client — reading answers', () => {
  it('reads a lot list in server order', () => {
    expect(readLotList(lotList(), PRODUCT)).toEqual({
      productId: PRODUCT,
      businessDate: '2026-12-03',
      fefoPolicy: 'suggest',
      safetyRevision: 4,
      lots: [
        {
          identityId: LOT,
          code: 'A1',
          expiryDate: '2027-01-31',
          fefoRank: 1,
          sellablePosition: '12',
        },
        { identityId: LOT2, code: 'B2', expiryDate: null, fefoRank: 2, sellablePosition: null },
      ],
    });
  });

  it.each([
    ['another product', lotList({ productId: LOT })],
    ['an unknown FEFO policy', lotList({ fefoPolicy: 'enforce' })],
    ['a bad business date', lotList({ businessDate: '03/12/2026' })],
    ['a negative revision', lotList({ safetyRevision: -1 })],
    ['lots that are not an array', lotList({ lots: {} })],
    [
      'a zero rank',
      lotList({
        lots: [
          { identityId: LOT, code: 'A', expiryDate: null, fefoRank: 0, sellablePosition: null },
        ],
      }),
    ],
    [
      'a float position',
      lotList({
        lots: [
          { identityId: LOT, code: 'A', expiryDate: null, fefoRank: null, sellablePosition: 1.5 },
        ],
      }),
    ],
    [
      'a missing expiry key',
      lotList({ lots: [{ identityId: LOT, code: 'A', fefoRank: null, sellablePosition: null }] }),
    ],
    [
      'over 500 lots',
      lotList({
        lots: Array.from({ length: 501 }, () => ({
          identityId: LOT,
          code: 'A',
          expiryDate: null,
          fefoRank: null,
          sellablePosition: null,
        })),
      }),
    ],
  ])('rejects a lot list with %s', (_name, body) => {
    expect(readLotList(body, PRODUCT)).toBeNull();
  });

  it('reads an acceptance with its FEFO suggestion', () => {
    expect(readValidation(accepted())).toMatchObject({
      outcome: 'accepted',
      validationId: VALIDATION,
      fefoSuggestion: { identityId: LOT2 },
    });
    expect(readValidation(accepted({ fefoSuggestion: null }))).toMatchObject({
      fefoSuggestion: null,
    });
  });

  it('reads a refusal with its one reason', () => {
    const refused = {
      outcome: 'refused',
      reason: 'recalled',
      validationId: VALIDATION,
      validatedAt: '2026-12-03T07:00:00.000Z',
      safetyRevision: 5,
    };
    expect(readValidation(refused)).toEqual({ ...refused });
  });

  it.each([
    ['an unknown outcome', accepted({ outcome: 'maybe' })],
    ['an unknown refusal reason', { ...accepted({ outcome: 'refused' }), reason: 'quantity' }],
    ['a missing FEFO suggestion', accepted({ fefoSuggestion: undefined })],
    ['a malformed FEFO suggestion', accepted({ fefoSuggestion: { identityId: 'x' } })],
    ['a malformed identity', accepted({ identity: null })],
    ['a bad validation id', accepted({ validationId: 'v' })],
    ['an unparseable time', accepted({ validatedAt: 'later' })],
  ])('rejects a validation with %s', (_name, body) => {
    expect(readValidation(body)).toBeNull();
  });
});

describe('tracked-lines client — HTTP', () => {
  it('lists lots with the credential bearer', async () => {
    const { client, calls } = recording(() => json(lotList()));
    expect((await client.listLots(PRODUCT, DEVICE)).kind).toBe('ok');
    expect(new URL(calls[0]?.url ?? '').pathname).toBe(trackedLotsPath(PRODUCT));
    expect(new Headers(calls[0]?.init?.headers).get('Authorization')).toBe('Bearer device-token');
  });

  it('never asks for a malformed product id', async () => {
    const { client, calls } = recording(() => json(lotList()));
    expect(await client.listLots('../x', ENVELOPE)).toEqual({ kind: 'unavailable' });
    expect(calls).toHaveLength(0);
  });

  it('sends operatorUserId on the device path only', () => {
    expect(JSON.parse(validationBody(INPUT, DEVICE))).toEqual({
      productId: PRODUCT,
      identity: { identityId: LOT },
      quantity: '2',
      selection: 'fefo_suggested',
      draftLineRef: 'line-1',
      operatorUserId: USER,
    });
    expect(JSON.parse(validationBody(INPUT, ENVELOPE))).not.toHaveProperty('operatorUserId');
  });

  it('posts the TLV with no Idempotency-Key', async () => {
    const { client, calls } = recording(() => json(accepted()));
    expect((await client.validate(INPUT, ENVELOPE)).kind).toBe('ok');
    const headers = new Headers(calls[0]?.init?.headers);
    expect(new URL(calls[0]?.url ?? '').pathname).toBe(TRACKED_LINE_VALIDATIONS_PATH);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(headers.get('Authorization')).toBe('Bearer env-token');
    expect(headers.get('Idempotency-Key')).toBeNull();
  });

  it.each([400, 401, 403, 404, 429, 500])('treats a %i as unavailable', async (status) => {
    const { client } = recording(() => json({ error: {} }, status));
    expect(await client.validate(INPUT, DEVICE)).toEqual({ kind: 'unavailable' });
    expect(await client.listLots(PRODUCT, DEVICE)).toEqual({ kind: 'unavailable' });
  });

  it('treats an off-contract 200 and a network fault as unavailable', async () => {
    expect(await recording(() => json({})).client.validate(INPUT, DEVICE)).toEqual({
      kind: 'unavailable',
    });
    expect(await recording(() => json({})).client.listLots(PRODUCT, DEVICE)).toEqual({
      kind: 'unavailable',
    });
    const offline = recording(() => Promise.reject(new Error('offline'))).client;
    expect(await offline.validate(INPUT, DEVICE)).toEqual({ kind: 'unavailable' });
  });

  it('sends nothing with an empty token', async () => {
    const { client, calls } = recording(() => json(accepted()));
    expect(await client.validate(INPUT, { kind: 'envelope', token: '' })).toEqual({
      kind: 'unavailable',
    });
    expect(calls).toHaveLength(0);
  });
});
