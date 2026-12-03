import { describe, expect, it, vi } from 'vitest';

import type {
  DeltaOutcome,
  SafetyDeltaPage,
  SafetyFeedClient,
  SafetyHold,
  SafetySnapshotPage,
  SnapshotOutcome,
} from '../safety-feed-client.js';
import { createSafetyFeedService, type SafetyScope } from '../safety-feed-service.js';

const SCOPE: SafetyScope = { tenantId: 't1', branchId: 'b1', pairedAt: 1 };
const T0 = Date.parse('2026-12-03T06:00:00.000Z');

function hold(id: string, identity = `identity-${id}`): SafetyHold {
  return {
    holdId: id,
    kind: 'recall_hold',
    trackingIdentityId: identity,
    productId: 'p1',
    identityKind: 'batch',
    identityCode: `LOT-${id}`,
    expiryDate: '2027-01-31',
    reasonCode: 'supplier_recall',
    recallId: null,
    placedAt: '2026-12-01T00:00:00.000Z',
  };
}

function snapshot(over: Partial<SafetySnapshotPage> = {}): SnapshotOutcome {
  return {
    kind: 'ok',
    page: {
      revision: 5,
      holds: [],
      nextPageToken: null,
      safetyTtlSeconds: 300,
      trackedSellingEnabled: true,
      servedAt: '2026-12-03T06:00:00.000Z',
      ...over,
    },
  };
}

function delta(over: Partial<SafetyDeltaPage> = {}): DeltaOutcome {
  return {
    kind: 'ok',
    page: {
      fromRevision: 5,
      revision: 5,
      upserts: [],
      removals: [],
      hasMore: false,
      safetyTtlSeconds: 300,
      trackedSellingEnabled: true,
      servedAt: '2026-12-03T06:00:00.000Z',
      ...over,
    },
  };
}

/** A client that answers from two scripted queues; an empty queue is a network fault. */
function scripted(snapshots: SnapshotOutcome[], deltas: DeltaOutcome[]) {
  const fetchSnapshotPage = vi.fn<SafetyFeedClient['fetchSnapshotPage']>(() =>
    Promise.resolve(snapshots.shift() ?? { kind: 'unreachable' }),
  );
  const fetchDeltas = vi.fn<SafetyFeedClient['fetchDeltas']>(() =>
    Promise.resolve(deltas.shift() ?? { kind: 'unreachable' }),
  );
  const client: SafetyFeedClient = { fetchSnapshotPage, fetchDeltas };
  return { client, fetchSnapshotPage, fetchDeltas };
}

function serviceWith(
  fake: { readonly client: SafetyFeedClient },
  scopes: () => SafetyScope | null = () => SCOPE,
) {
  let now = T0;
  const service = createSafetyFeedService({
    client: fake.client,
    readScope: () => Promise.resolve(scopes()),
    now: () => new Date(now),
  });
  return {
    service,
    advance: (ms: number): void => {
      now += ms;
    },
  };
}

describe('safety feed service — fail closed', () => {
  it('reads tracked selling as off before any sync', async () => {
    const { service } = serviceWith(scripted([], []));
    expect(await service.view()).toEqual({
      trackedSellingEnabled: false,
      stale: true,
      revision: null,
      syncedAt: null,
    });
  });

  it('stays off when the first sync fails', async () => {
    const { service } = serviceWith(scripted([{ kind: 'failed' }], []));
    expect(await service.sync()).toBe('failed');
    expect((await service.view()).trackedSellingEnabled).toBe(false);
  });

  it('is unpaired without a pairing, and holds nothing', async () => {
    const { service } = serviceWith(scripted([snapshot()], [delta()]), () => null);
    expect(await service.sync()).toBe('unpaired');
    expect(await service.holdsOn('identity-h1')).toEqual([]);
  });

  it('keeps tracked selling off when the feed says off', async () => {
    const client = scripted(
      [snapshot({ trackedSellingEnabled: false })],
      [delta({ trackedSellingEnabled: false })],
    );
    const { service } = serviceWith(client);
    expect(await service.sync()).toBe('synced');
    expect((await service.view()).trackedSellingEnabled).toBe(false);
  });
});

describe('safety feed service — snapshot then deltas', () => {
  it('builds the hold set from every snapshot page and the deltas after it', async () => {
    const client = scripted(
      [snapshot({ holds: [hold('h1')], nextPageToken: 'p2' }), snapshot({ holds: [hold('h2')] })],
      [delta({ fromRevision: 5, revision: 6, removals: ['h1'], upserts: [hold('h3')] })],
    );
    const { service } = serviceWith(client);
    expect(await service.sync()).toBe('synced');
    expect(client.fetchSnapshotPage).toHaveBeenNthCalledWith(2, 'b1', 'p2');
    expect(client.fetchDeltas).toHaveBeenCalledWith('b1', 5);
    expect(await service.holdsOn('identity-h1')).toEqual([]);
    expect(await service.holdsOn('identity-h2')).toEqual([hold('h2')]);
    expect(await service.holdsOn('identity-h3')).toEqual([hold('h3')]);
    expect(await service.view()).toMatchObject({
      trackedSellingEnabled: true,
      stale: false,
      revision: 6,
      syncedAt: '2026-12-03T06:00:00.000Z',
    });
  });

  it('fails when snapshot pages answer different revisions, keeping nothing', async () => {
    const client = scripted(
      [snapshot({ nextPageToken: 'p2', holds: [hold('h1')] }), snapshot({ revision: 6 })],
      [delta()],
    );
    const { service } = serviceWith(client);
    expect(await service.sync()).toBe('failed');
    expect(await service.holdsOn('identity-h1')).toEqual([]);
  });

  it('follows has_more and the last delta sets the gate', async () => {
    const client = scripted(
      [snapshot()],
      [
        delta({ revision: 6, hasMore: true, upserts: [hold('h1')], trackedSellingEnabled: true }),
        delta({ fromRevision: 6, revision: 8, trackedSellingEnabled: false }),
      ],
    );
    const { service } = serviceWith(client);
    expect(await service.sync()).toBe('synced');
    expect(client.fetchDeltas).toHaveBeenNthCalledWith(2, 'b1', 6);
    expect(await service.view()).toMatchObject({ revision: 8, trackedSellingEnabled: false });
    expect(await service.holdsOn('identity-h1')).toEqual([hold('h1')]);
  });

  it.each([
    ['a delta that does not start at since', delta({ fromRevision: 4, revision: 6 })],
    ['a delta that goes backwards', delta({ fromRevision: 5, revision: 4 })],
  ])('fails on %s', async (_name, bad) => {
    const { service } = serviceWith(scripted([snapshot()], [bad]));
    expect(await service.sync()).toBe('failed');
    expect((await service.view()).trackedSellingEnabled).toBe(false);
  });
});

describe('safety feed service — incremental sync', () => {
  async function synced() {
    const client = scripted([snapshot({ holds: [hold('h1'), hold('h2')] })], [delta()]);
    const harness = serviceWith(client);
    expect(await harness.service.sync()).toBe('synced');
    return { client, ...harness };
  }

  it('applies deltas from the last revision without a new snapshot', async () => {
    const { client, service } = await synced();
    client.fetchDeltas.mockResolvedValueOnce(
      delta({ fromRevision: 5, revision: 7, removals: ['h2'], upserts: [hold('h4')] }),
    );
    expect(await service.sync()).toBe('synced');
    expect(client.fetchSnapshotPage).toHaveBeenCalledTimes(1);
    expect(await service.holdsOn('identity-h2')).toEqual([]);
    expect(await service.holdsOn('identity-h4')).toEqual([hold('h4')]);
    expect((await service.view()).revision).toBe(7);
  });

  it('keeps the old hold set in force while a delta chain fails part-way', async () => {
    const { client, service } = await synced();
    client.fetchDeltas
      .mockResolvedValueOnce(delta({ revision: 6, hasMore: true, removals: ['h1'] }))
      .mockResolvedValueOnce({ kind: 'unreachable' });
    expect(await service.sync()).toBe('unreachable');
    expect(await service.holdsOn('identity-h1')).toEqual([hold('h1')]);
    expect((await service.view()).revision).toBe(5);
  });

  it('re-baselines from a snapshot on 409 snapshot_required, replacing the set', async () => {
    const { client, service } = await synced();
    client.fetchDeltas
      .mockResolvedValueOnce({ kind: 'snapshot_required' })
      .mockResolvedValueOnce(delta({ fromRevision: 2, revision: 2 }));
    client.fetchSnapshotPage.mockResolvedValueOnce(snapshot({ revision: 2, holds: [hold('h9')] }));
    expect(await service.sync()).toBe('synced');
    expect(await service.holdsOn('identity-h1')).toEqual([]);
    expect(await service.holdsOn('identity-h9')).toEqual([hold('h9')]);
    expect((await service.view()).revision).toBe(2);
  });

  it('turns stale after the Safety TTL, and fresh again on the next sync', async () => {
    const { client, service, advance } = await synced();
    advance(300_000);
    expect((await service.view()).stale).toBe(false);
    advance(1);
    expect((await service.view()).stale).toBe(true);
    client.fetchDeltas.mockResolvedValueOnce(delta());
    expect(await service.sync()).toBe('synced');
    expect((await service.view()).stale).toBe(false);
  });
});

describe('safety feed service — pairing scope', () => {
  it('drops the state when the pairing changes', async () => {
    let scope: SafetyScope | null = SCOPE;
    const { service } = serviceWith(
      scripted([snapshot({ holds: [hold('h1')] })], [delta()]),
      () => scope,
    );
    expect(await service.sync()).toBe('synced');
    scope = { ...SCOPE, pairedAt: 2 };
    expect(await service.view()).toMatchObject({ trackedSellingEnabled: false, revision: null });
    expect(await service.holdsOn('identity-h1')).toEqual([]);
  });

  it('writes nothing when the pairing changed while the pages were read', async () => {
    const scopes: (SafetyScope | null)[] = [SCOPE, { ...SCOPE, branchId: 'b2' }];
    const { service } = serviceWith(
      scripted([snapshot({ holds: [hold('h1')] })], [delta()]),
      () => scopes.shift() ?? SCOPE,
    );
    expect(await service.sync()).toBe('scope_changed');
    expect((await service.view()).revision).toBeNull();
  });

  it('shares one run between concurrent syncs', async () => {
    const client = scripted([snapshot()], [delta()]);
    const { service } = serviceWith(client);
    const [a, b] = await Promise.all([service.sync(), service.sync()]);
    expect([a, b]).toEqual(['synced', 'synced']);
    expect(client.fetchSnapshotPage).toHaveBeenCalledTimes(1);
  });

  it('reports a thrown client error as failed', async () => {
    const onError = vi.fn();
    const service = createSafetyFeedService({
      client: {
        fetchSnapshotPage: () => Promise.reject(new Error('boom')),
        fetchDeltas: () => Promise.reject(new Error('boom')),
      },
      readScope: () => Promise.resolve(SCOPE),
      now: () => new Date(T0),
      onError,
    });
    expect(await service.sync()).toBe('failed');
    expect(onError).toHaveBeenCalledOnce();
  });
});

describe('safety feed service — schedule', () => {
  it('syncs at once, then three times per TTL, and stops', async () => {
    vi.useFakeTimers();
    try {
      const client = scripted([snapshot()], [delta(), delta(), delta()]);
      const { service } = serviceWith(client);
      const stop = service.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(client.fetchDeltas).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(99_999);
      expect(client.fetchDeltas).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(client.fetchDeltas).toHaveBeenCalledTimes(2);
      stop();
      await vi.advanceTimersByTimeAsync(500_000);
      expect(client.fetchDeltas).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries a failed sync after 30 seconds', async () => {
    vi.useFakeTimers();
    try {
      const client = scripted([{ kind: 'unreachable' }, snapshot()], [delta()]);
      const { service } = serviceWith(client);
      const stop = service.start();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(client.fetchSnapshotPage).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(client.fetchSnapshotPage).toHaveBeenCalledTimes(2);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
