/** RTV-20 B4 — the strict reading of the pricing stream, and the pinned content hash. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_FRESHNESS,
  ProjectionCheck,
  parseManifest,
  parsePage,
  serverMsOf,
  type PricingSegment,
} from '../wire.js';
import { PRODUCT_A, wireSegment, type WireEntry } from './pricing-server.js';

/** A byte-identical copy of Backend-Core's vectors (`contracts/check` compares them). */
const VECTORS = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'content-hash-vectors.json',
);
const { vectors } = JSON.parse(readFileSync(VECTORS, 'utf8')) as {
  vectors: {
    name: string;
    entries: WireEntry[];
    expected: { entryCount: number; contentHash: string };
  }[];
};

const HASH = `sha256:${'0'.repeat(64)}`;
const page = (entries: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> => ({
  storeRevision: 1,
  timeBasisEpoch: 0,
  serverTime: '2026-12-23T20:00:00.000Z',
  entries,
  nextPageToken: null,
  entryCount: 1,
  contentHash: HASH,
  ...over,
});
const entry = (...segments: Record<string, unknown>[]): Record<string, unknown> => ({
  productId: PRODUCT_A,
  sellUnit: 'each',
  segments,
});
const provenance = (over: Record<string, unknown>): Record<string, unknown> => ({
  provenance: { ...(wireSegment()['provenance'] as object), ...over },
});

function segmentsOf(entries: unknown[]): PricingSegment[] {
  const read = parsePage(page(entries));
  if (read === null) throw new Error('unreadable page');
  return [...read.segments];
}

describe('the content hash', () => {
  it.each(vectors)('matches the golden vector $name', ({ entries, expected }) => {
    const first = entries[0]?.segments[0]?.['provenance'] as
      | { pricingRevision: number }
      | undefined;
    const revision = first?.pricingRevision ?? 1;
    const check = new ProjectionCheck(revision);
    const sorted = segmentsOf(entries).sort((a, b) =>
      `${a.productId}${a.from}` < `${b.productId}${b.from}` ? -1 : 1,
    );
    for (const segment of sorted) expect(check.add(segment)).toBe(true);
    expect(check.total()).toEqual({
      contentHash: expected.contentHash,
      entryCount: expected.entryCount,
    });
  });
});

describe('the rules of a whole list', () => {
  const accepts = (...segments: Record<string, unknown>[]): boolean => {
    const check = new ProjectionCheck(1);
    return segmentsOf([entry(...segments)]).every((s) => check.add(s));
  };
  const JAN = '2027-01-01T00:00:00.000Z';
  const FEB = '2027-02-01T00:00:00.000Z';

  it('accept a gap and two prices that meet', () => {
    expect(accepts(wireSegment({ to: JAN }), wireSegment({ from: JAN, to: FEB }))).toBe(true);
    expect(accepts(wireSegment({ to: JAN }), wireSegment({ from: FEB }))).toBe(true);
  });

  it.each<[string, Record<string, unknown>[]]>([
    ['an overlap', [wireSegment({ to: FEB }), wireSegment({ from: JAN })]],
    ['a price after an open-ended one', [wireSegment(), wireSegment({ from: JAN })]],
    ['two currencies', [wireSegment({ to: JAN }), wireSegment({ from: JAN, currencyCode: 'USD' })]],
    ['a price in fractions of a piastre', [wireSegment({ amount: '12.5050' })]],
    ['a price of another revision', [wireSegment(provenance({ pricingRevision: 2 }))]],
  ])('refuse %s', (_label, segments) => {
    expect(accepts(...segments)).toBe(false);
  });

  it.each(['12', '12.5', '12.5000', '100.00', '0.0000'])('accept the amount %s', (amount) => {
    expect(accepts(wireSegment({ amount }))).toBe(true);
  });
});

describe('parsePage', () => {
  it('reads a page and ignores fields it does not know', () => {
    const read = parsePage(page([{ ...entry(wireSegment({ later: 1 })), later: 1 }], { later: 1 }));
    expect(read).toMatchObject({
      pair: { revision: 1, epoch: 0 },
      entryCount: 1,
      nextPageToken: null,
      total: { contentHash: HASH, entryCount: 1 },
    });
    expect(read?.segments).toHaveLength(1);
    expect(parsePage(page([], { nextPageToken: 'n' }))).toMatchObject({ total: null });
  });

  it.each<[string, unknown]>([
    ['no object', null],
    ['no pair', page([], { storeRevision: 0 })],
    ['no entries', page([], { entries: {} })],
    ['no totals on the last page', page([], { contentHash: undefined })],
    ['no page token', page([], { nextPageToken: undefined })],
    ['an entry that is no object', page(['x'])],
    ['an unknown sell unit', page([{ ...entry(wireSegment()), sellUnit: 'case' }])],
    ['a product id that is no uuid', page([{ ...entry(wireSegment()), productId: 'x' }])],
    ['an entry with no segment', page([entry()])],
    ['a segment with no provenance', page([entry(wireSegment({ provenance: null }))])],
    ['a time with no milliseconds', page([entry(wireSegment({ from: '2026-12-01T00:00:00Z' }))])],
    ['a day that does not exist', page([entry(wireSegment({ from: '2026-02-30T00:00:00.000Z' }))])],
    [
      'an hour that does not exist',
      page([entry(wireSegment({ from: '2026-02-01T25:00:00.000Z' }))]),
    ],
    ['no end', page([entry(wireSegment({ to: undefined }))])],
    ['a number for a price', page([entry(wireSegment({ amount: 12.5 }))])],
    ['a negative price', page([entry(wireSegment({ amount: '-1' }))])],
    ['a currency name', page([entry(wireSegment({ currencyCode: 'pound' }))])],
    ['an unknown tax basis', page([entry(wireSegment({ taxPriceBasis: 'none' }))])],
    ['an unknown price kind', page([entry(wireSegment(provenance({ priceKind: 'open' })))])],
    ['another origin', page([entry(wireSegment(provenance({ origin: 'legacy' })))])],
    ['an unknown scope', page([entry(wireSegment(provenance({ sourceScope: 'till' })))])],
    ['no price event', page([entry(wireSegment(provenance({ priceEventId: null })))])],
    ['no revision', page([entry(wireSegment(provenance({ pricingRevision: '1' })))])],
  ])('refuses %s', (_label, body) => {
    expect(parsePage(body)).toBeNull();
  });
});

describe('parseManifest', () => {
  const manifest = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    authority: 'pricing',
    storeRevision: 3,
    timeBasisEpoch: 0,
    serverTime: '2026-12-23T20:00:00Z',
    contentHash: HASH,
    entryCount: 2,
    urgent: false,
    ...over,
  });
  const settings = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    offlineMode: 'deny_if_stale',
    maxStalenessSeconds: 3_600,
    warnAfterSeconds: 1_800,
    onlineWindowSeconds: 400,
    pollIntervalSeconds: 120,
    policySource: 'tenant',
    policyRevisionId: 'p1',
    ...over,
  });

  it('reads the pair, and the default settings when none are served', () => {
    expect(parseManifest(manifest())).toEqual({
      authority: 'pricing',
      serverMs: Date.parse('2026-12-23T20:00:00Z'),
      freshness: DEFAULT_FRESHNESS,
      target: { pair: { revision: 3, epoch: 0 }, contentHash: HASH, entryCount: 2 },
    });
  });

  it('reads a Store that has no revision', () => {
    const body = manifest({ storeRevision: null, contentHash: null, entryCount: 0 });
    expect(parseManifest(body)?.target).toBeNull();
  });

  it.each([
    [{}, { maxStalenessSeconds: 3_600, onlineWindowSeconds: 400, pollIntervalSeconds: 120 }],
    [{ maxStalenessSeconds: 604_800 }, { maxStalenessSeconds: 259_200 }],
    [{ pollIntervalSeconds: 1 }, { pollIntervalSeconds: 60, onlineWindowSeconds: 400 }],
    [{ pollIntervalSeconds: 9_999 }, { pollIntervalSeconds: 3_600, onlineWindowSeconds: 3_660 }],
    [{ policyRevisionId: null }, { policyRevisionId: null }],
  ])('clamps the settings %j', (served, kept) => {
    expect(parseManifest(manifest({ freshness: settings(served) }))?.freshness).toMatchObject(kept);
  });

  it.each<[string, unknown]>([
    ['no object', 'x'],
    ['no server time', manifest({ serverTime: 'now' })],
    ['an unknown authority', manifest({ authority: 'cutover_in_progress' })],
    ['a pair with no epoch', manifest({ timeBasisEpoch: null })],
    ['a pair with no hash', manifest({ contentHash: null })],
    ['settings that are no object', manifest({ freshness: null })],
    ['an unknown offline mode', manifest({ freshness: settings({ offlineMode: 'x' }) })],
    ['a setting of zero', manifest({ freshness: settings({ warnAfterSeconds: 0 }) })],
    ['a settings id that is a number', manifest({ freshness: settings({ policyRevisionId: 1 }) })],
  ])('refuses %s', (_label, body) => {
    expect(parseManifest(body)).toBeNull();
  });
});

describe('serverMsOf', () => {
  it('reads RFC 3339 only', () => {
    expect(serverMsOf('2026-12-23T22:00:00.5+02:00')).toBe(Date.parse('2026-12-23T20:00:00.500Z'));
    for (const value of [null, '', '2026-12-23', 'Wed, 23 Dec 2026 20:00:00 GMT']) {
      expect(serverMsOf(value)).toBeNull();
    }
    expect(serverMsOf('2026-13-23T20:00:00Z')).toBeNull();
  });
});
