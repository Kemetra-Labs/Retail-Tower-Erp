import { describe, expect, it, vi } from 'vitest';

import {
  createSafetyFeedClient,
  readDeltaPage,
  readSnapshotPage,
  SAFETY_DELTAS_PATH,
  SAFETY_SNAPSHOT_PATH,
} from '../safety-feed-client.js';

const STORE = '0192f5a2-3b4c-7d8e-9f01-0000000000a1';
const HOLD = '0192f5a2-3b4c-7d8e-9f01-0000000000b1';
const IDENTITY = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-000000000001';

function wireHold(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    hold_id: HOLD,
    kind: 'recall_hold',
    tracking_identity_id: IDENTITY,
    product_id: PRODUCT,
    identity_kind: 'batch',
    identity_code: 'LOT-42',
    expiry_date: '2027-05-31',
    reason_code: 'supplier_recall',
    recall_id: '0192f5a2-3b4c-7d8e-9f01-0000000000d1',
    placed_at: '2026-12-01T08:00:00.000Z',
    ...over,
  };
}

function snapshotBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    revision: 7,
    holds: [wireHold()],
    next_page_token: null,
    safety_ttl_seconds: 300,
    tracked_selling_enabled: true,
    served_at: '2026-12-03T06:00:00.000Z',
    ...over,
  };
}

function deltaBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    from_revision: 7,
    revision: 9,
    upserts: [wireHold()],
    removals: [{ hold_id: HOLD, tracking_identity_id: IDENTITY }],
    has_more: false,
    safety_ttl_seconds: 300,
    served_at: '2026-12-03T06:00:00.000Z',
    ...over,
  };
}

const json = (body: unknown, status = 200): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

/** A fetch that answers `body` and records each call's URL and init. */
function recording(body: unknown) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), init });
    return json(body);
  };
  return { fetch, calls };
}

function clientFor(fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  return createSafetyFeedClient({
    baseUrl: 'https://bc.test/',
    fetch,
    readToken: () => Promise.resolve('device-token'),
  });
}

describe('safety feed client — reading pages', () => {
  it('reads a snapshot page into the till model', () => {
    expect(readSnapshotPage(snapshotBody())).toEqual({
      revision: 7,
      safetyTtlSeconds: 300,
      trackedSellingEnabled: true,
      servedAt: '2026-12-03T06:00:00.000Z',
      nextPageToken: null,
      holds: [
        {
          holdId: HOLD,
          kind: 'recall_hold',
          trackingIdentityId: IDENTITY,
          productId: PRODUCT,
          identityKind: 'batch',
          identityCode: 'LOT-42',
          expiryDate: '2027-05-31',
          reasonCode: 'supplier_recall',
          recallId: '0192f5a2-3b4c-7d8e-9f01-0000000000d1',
          placedAt: '2026-12-01T08:00:00.000Z',
        },
      ],
    });
  });

  it('reads a missing tracked_selling_enabled as off (contract 1.1.0)', () => {
    const page = readSnapshotPage(snapshotBody({ tracked_selling_enabled: undefined }));
    expect(page?.trackedSellingEnabled).toBe(false);
  });

  it('reads a delta page with removals by hold id', () => {
    expect(readDeltaPage(deltaBody())).toMatchObject({
      fromRevision: 7,
      revision: 9,
      removals: [HOLD],
      hasMore: false,
      trackedSellingEnabled: false,
    });
  });

  it.each([
    ['a non-object body', 'oops'],
    ['an array body', []],
    ['a negative revision', snapshotBody({ revision: -1 })],
    ['a fractional revision', snapshotBody({ revision: 1.5 })],
    ['a TTL under 60', snapshotBody({ safety_ttl_seconds: 59 })],
    ['a TTL over 900', snapshotBody({ safety_ttl_seconds: 901 })],
    ['a non-boolean tracked_selling_enabled', snapshotBody({ tracked_selling_enabled: 'yes' })],
    ['an empty page token', snapshotBody({ next_page_token: '' })],
    ['an unparseable served_at', snapshotBody({ served_at: 'garbled' })],
    ['holds that are not an array', snapshotBody({ holds: {} })],
    ['a hold of unknown kind', snapshotBody({ holds: [wireHold({ kind: 'sell_hold' })] })],
    [
      'a hold with a bad identity id',
      snapshotBody({ holds: [wireHold({ tracking_identity_id: 'x' })] }),
    ],
    ['a hold with an empty code', snapshotBody({ holds: [wireHold({ identity_code: '' })] })],
    [
      'a hold with a bad expiry',
      snapshotBody({ holds: [wireHold({ expiry_date: '31/05/2027' })] }),
    ],
    [
      'a hold with a bad reason code',
      snapshotBody({ holds: [wireHold({ reason_code: 'Bad Reason' })] }),
    ],
    ['a null hold', snapshotBody({ holds: [null] })],
  ])('rejects a snapshot page with %s', (_name, body) => {
    expect(readSnapshotPage(body)).toBeNull();
  });

  it.each([
    ['a missing from_revision', deltaBody({ from_revision: undefined })],
    ['a non-boolean has_more', deltaBody({ has_more: 'no' })],
    ['removals that are not an array', deltaBody({ removals: null })],
    ['a removal without an identity', deltaBody({ removals: [{ hold_id: HOLD }] })],
    ['a malformed upsert', deltaBody({ upserts: [wireHold({ product_id: 'p' })] })],
  ])('rejects a delta page with %s', (_name, body) => {
    expect(readDeltaPage(body)).toBeNull();
  });

  it('keeps a hold without an expiry or a recall (a quality hold)', () => {
    const page = readSnapshotPage(
      snapshotBody({
        holds: [wireHold({ kind: 'quality_hold', expiry_date: null, recall_id: null })],
      }),
    );
    expect(page?.holds[0]).toMatchObject({
      kind: 'quality_hold',
      expiryDate: null,
      recallId: null,
    });
  });
});

describe('safety feed client — HTTP', () => {
  it('asks for the snapshot with the device bearer, the store and the page token', async () => {
    const { fetch, calls } = recording(snapshotBody());
    await clientFor(fetch).fetchSnapshotPage(STORE, 'tok-2');
    const { url, init } = calls[0] ?? { url: '', init: undefined };
    const parsed = new URL(url);
    expect(parsed.pathname).toBe(SAFETY_SNAPSHOT_PATH);
    expect(parsed.searchParams.get('branch_id')).toBe(STORE);
    expect(parsed.searchParams.get('page_token')).toBe('tok-2');
    expect(parsed.searchParams.get('limit')).toBe('500');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer device-token');
    expect(init?.method).toBe('GET');
  });

  it('asks for deltas since a revision', async () => {
    const { fetch, calls } = recording(deltaBody());
    await clientFor(fetch).fetchDeltas(STORE, 7);
    const parsed = new URL(calls[0]?.url ?? '');
    expect(parsed.pathname).toBe(SAFETY_DELTAS_PATH);
    expect(parsed.searchParams.get('since')).toBe('7');
    expect(parsed.searchParams.get('branch_id')).toBe(STORE);
  });

  it.each([
    [401, 'unauthorized'],
    [404, 'failed'],
    [500, 'failed'],
  ])('maps a snapshot %i to %s', async (status, kind) => {
    const outcome = await clientFor(() => json({ error: {} }, status)).fetchSnapshotPage(
      STORE,
      null,
    );
    expect(outcome).toEqual({ kind });
  });

  it('maps a delta 409 to snapshot_required', async () => {
    const outcome = await clientFor(() => json({ error: {} }, 409)).fetchDeltas(STORE, 99);
    expect(outcome).toEqual({ kind: 'snapshot_required' });
  });

  it('maps an off-contract 200 to failed', async () => {
    const outcome = await clientFor(() => json({ revision: 'x' })).fetchDeltas(STORE, 0);
    expect(outcome).toEqual({ kind: 'failed' });
  });

  it('maps a network fault to unreachable', async () => {
    const outcome = await clientFor(() => Promise.reject(new Error('offline'))).fetchSnapshotPage(
      STORE,
      null,
    );
    expect(outcome).toEqual({ kind: 'unreachable' });
  });

  it('sends nothing without a device token', async () => {
    const fetch = vi.fn(() => json(snapshotBody()));
    const client = createSafetyFeedClient({
      baseUrl: 'https://bc.test',
      fetch,
      readToken: () => Promise.reject(new Error('locked')),
    });
    expect(await client.fetchSnapshotPage(STORE, null)).toEqual({ kind: 'unreachable' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
