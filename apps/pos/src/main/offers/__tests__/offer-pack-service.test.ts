/**
 * RT-1339 (RT-286 S7, spec 048 §7, OD-8) — the Pack's trusted time and freshness.
 *
 * "Now" is `issuedAt` + the monotonic time since the read began; never the
 * workstation wall clock. A fresh Pack applies offers, a stale one applies none,
 * and after a restart (no anchor) the Pack is unproven and applies none until a
 * read succeeds, whatever the wall clock says.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOfferPack } from '../offer-pack.js';
import { ONLINE_PROOF_MS } from '../offer-pack-service.js';
import {
  ISSUED_AT,
  ISSUED_MS,
  P1,
  TENANT,
  clockedService,
  freshService,
  memoryStore,
  packBody,
  packOffer,
} from './pack-fixture.js';

afterEach(() => {
  vi.useRealTimers();
});

/** An offer whose `parameters` carry these overrides (the evaluator's const semantics). */
function withParameters(over: Record<string, unknown>): Record<string, unknown> {
  const offer = packOffer();
  return { ...offer, parameters: { ...(offer['parameters'] as object), ...over } };
}

describe('offer pack reader — strict', () => {
  it('reads the contract shape', () => {
    const pack = readOfferPack(packBody());
    expect(pack?.packRevision).toBe(118);
    expect(pack?.offers[0]?.parameters).toEqual({
      buyQuantity: 1,
      getQuantity: 1,
      percentOff: '40',
      maxApplicationsPerSale: null,
    });
    expect(pack?.offers[0]?.eligibleProductIds.has(P1)).toBe(true);
  });

  it.each([
    ['a zone-less instant', { issuedAt: '2026-11-12T10:00:00' }],
    ['a window of 0 hours', { freshnessWindowHours: 0 }],
    ['a lower-case currency', { currencyCode: 'egp' }],
    ['more than 200 offers', { offers: Array.from({ length: 201 }, () => packOffer()) }],
  ])('refuses %s', (_name, over) => {
    expect(readOfferPack(packBody(over))).toBeNull();
  });

  it.each([
    ['an unknown offer type', { ...packOffer(), type: 'fixed_price' }],
    ['a percent of 0', packOffer({ percentOff: '0' })],
    ['a percent of 101', packOffer({ percentOff: '101' })],
    ['a fractional percent', packOffer({ percentOff: '12.5' })],
    ['a non-uuid product id', packOffer({ eligibleProductIds: ['dev-p-001'] })],
    ['an empty eligible set', packOffer({ eligibleProductIds: [] })],
    ['an offline policy outside the closed set', { ...packOffer(), offlinePolicy: 'never' }],
    [
      'a reward selection other than cheapest',
      withParameters({ rewardSelection: 'most_expensive' }),
    ],
    ['a price basis other than the resolved store price', withParameters({ priceBasis: 'list' })],
    ['no reward selection', withParameters({ rewardSelection: undefined })],
    ['a buy quantity above 1000', withParameters({ buyQuantity: 1_001 })],
    ['a get quantity above 1000', withParameters({ getQuantity: 1_001 })],
    ['a max applications above 1000', withParameters({ maxApplicationsPerSale: 1_001 })],
  ])('refuses an offer with %s', (_name, offer) => {
    expect(readOfferPack(packBody({ offers: [offer] }))).toBeNull();
  });

  it('makes a product that two offers claim ineligible for both (never discounted twice)', () => {
    const a = packOffer({ eligibleProductIds: [P1, 'cc000000-0000-7000-8000-000000000001'] });
    const b = packOffer({
      offerId: '0a000000-0000-7000-8000-000000000002',
      eligibleProductIds: [P1],
    });
    const pack = readOfferPack(packBody({ offers: [a, b] }));
    expect(pack?.offers[0]?.eligibleProductIds.has(P1)).toBe(false);
    expect(pack?.offers[0]?.eligibleProductIds.size).toBe(1);
    expect(pack?.offers[1]?.eligibleProductIds.size).toBe(0);
  });
});

describe('offer pack service — trusted time (OD-8)', () => {
  it('holds nothing before the first read', () => {
    expect(clockedService().service.view()).toEqual({ kind: 'none' });
  });

  it('is fresh after a 200, with now = issuedAt + monotonic elapsed', () => {
    const c = freshService();
    c.advance(90_000);
    const view = c.service.view();
    expect(view.kind).toBe('fresh');
    if (view.kind === 'fresh') {
      expect(view.nowMs).toBe(ISSUED_MS + 90_000);
      expect(view.onlineProven).toBe(true);
    }
  });

  it('never reads the workstation wall clock', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2031-01-01T00:00:00Z'));
    const c = freshService();
    c.advance(1_000);
    const view = c.service.view();
    expect(view.kind === 'fresh' && view.nowMs).toBe(ISSUED_MS + 1_000);
  });

  it('is stale once the tenant window has elapsed since the last successful read', () => {
    const c = freshService(packBody({ freshnessWindowHours: 24 }));
    c.advance(24 * 3_600_000 - 1);
    expect(c.service.view().kind).toBe('fresh');
    c.advance(1);
    expect(c.service.view().kind).toBe('stale');
  });

  it('honours a tenant window other than the 24 h default', () => {
    const c = freshService(packBody({ freshnessWindowHours: 2 }));
    c.advance(2 * 3_600_000);
    expect(c.service.view().kind).toBe('stale');
  });

  it('a 304 refreshes trusted time and freshness from X-Server-Time, keeping the Pack', () => {
    const c = freshService();
    c.advance(23 * 3_600_000);
    const later = new Date(ISSUED_MS + 23 * 3_600_000).toISOString();
    expect(c.service.applyNotModified({ serverTime: later, monoAtStartMs: c.mono() })).toBe(true);
    c.advance(2 * 3_600_000);
    const view = c.service.view();
    expect(view.kind).toBe('fresh');
    if (view.kind === 'fresh') expect(view.nowMs).toBe(ISSUED_MS + 25 * 3_600_000);
  });

  it('a 304 with no readable X-Server-Time, or with no Pack held, changes nothing', () => {
    const c = freshService();
    c.advance(23 * 3_600_000);
    expect(c.service.applyNotModified({ serverTime: null, monoAtStartMs: c.mono() })).toBe(false);
    expect(c.service.applyNotModified({ serverTime: 'yesterday', monoAtStartMs: c.mono() })).toBe(
      false,
    );
    c.advance(2 * 3_600_000);
    expect(c.service.view().kind).toBe('stale');
    expect(
      clockedService().service.applyNotModified({ serverTime: ISSUED_AT, monoAtStartMs: 0 }),
    ).toBe(false);
  });

  it('takes the monotonic reading at the request start, so latency never extends an offer', () => {
    const c = clockedService();
    const start = c.mono();
    c.advance(4_000); // the request took 4 s
    c.service.applyOk({
      tenantId: TENANT,
      body: packBody(),
      etag: '"abc"',
      serverTime: ISSUED_AT,
      monoAtStartMs: start,
    });
    const view = c.service.view();
    expect(view.kind === 'fresh' && view.nowMs).toBe(ISSUED_MS + 4_000);
  });

  it('refuses a body whose header disagrees, one without an ETag, and one off-contract', () => {
    const c = clockedService();
    const ok = { tenantId: TENANT, body: packBody(), etag: '"abc"', monoAtStartMs: 0 };
    expect(c.service.applyOk({ ...ok, serverTime: '2026-11-12T10:00:01.000Z' })).toBe(false);
    expect(c.service.applyOk({ ...ok, serverTime: ISSUED_AT, etag: null })).toBe(false);
    expect(c.service.applyOk({ ...ok, serverTime: ISSUED_AT, body: { nope: 1 } })).toBe(false);
    expect(c.service.view()).toEqual({ kind: 'none' });
  });

  it('a refused 200 means the held Pack is no longer proven current: unproven, no offer', () => {
    const c = freshService();
    c.advance(5 * 60_000);
    const refused = c.service.applyOk({
      tenantId: TENANT,
      body: { broken: true },
      etag: '"x"',
      serverTime: ISSUED_AT,
      monoAtStartMs: c.mono(),
    });
    expect(refused).toBe(false);
    expect(c.service.view().kind).toBe('unproven');
  });

  it('a transport failure (no answer at all) leaves the Pack and its anchor as they were', () => {
    const c = freshService();
    c.advance(5 * 60_000);
    const view = c.service.view();
    expect(view.kind === 'fresh' && view.nowMs).toBe(ISSUED_MS + 5 * 60_000);
  });

  it('requires X-Server-Time on a 200, equal to issuedAt', () => {
    const c = clockedService();
    const ok = { tenantId: TENANT, body: packBody(), etag: '"abc"', monoAtStartMs: 0 };
    expect(c.service.applyOk({ ...ok, serverTime: null })).toBe(false);
    expect(c.service.applyOk({ ...ok, serverTime: ISSUED_AT })).toBe(true);
  });

  it('refuses a replayed body or 304 whose server time is behind the trusted now', () => {
    const c = freshService();
    c.advance(60 * 60_000);
    const replay = {
      tenantId: TENANT,
      body: packBody(),
      etag: '"abc"',
      serverTime: ISSUED_AT,
      monoAtStartMs: c.mono(),
    };
    expect(c.service.applyOk(replay)).toBe(false);
    expect(c.service.view().kind).toBe('unproven');
    const d = freshService();
    d.advance(60 * 60_000);
    expect(d.service.applyNotModified({ serverTime: ISSUED_AT, monoAtStartMs: d.mono() })).toBe(
      false,
    );
    expect(d.service.view().kind).toBe('unproven');
  });

  it('feeds the shared clock, and shows it a replay too, by 200 and by 304', () => {
    for (const by of ['200', '304']) {
      let mono = 0;
      const c = clockedService(memoryStore(), () => ISSUED_MS + mono);
      const read = {
        tenantId: TENANT,
        body: packBody(),
        etag: '"abc"',
        serverTime: ISSUED_AT,
        monoAtStartMs: c.mono(),
      };
      expect(c.service.applyOk(read)).toBe(true);
      mono = 60 * 60_000;
      c.advance(mono);
      expect(c.clock.read().state).toBe('anchored');
      const replay = { ...read, monoAtStartMs: c.mono() };
      expect(by === '200' ? c.service.applyOk(replay) : c.service.applyNotModified(replay)).toBe(
        false,
      );
      expect(c.clock.read().state).toBe('unverified');
    }
  });

  it('drops its readings when a manager repaired the clock, so the right server time is taken', () => {
    const c = freshService();
    let repairs = 0;
    vi.spyOn(c.clock, 'repairs', 'get').mockImplementation(() => repairs);
    c.advance(60 * 60_000);
    repairs = 1;
    expect(c.service.view().kind).toBe('unproven');
    // Behind the dropped reading, and accepted: that reading came from the wrong time.
    expect(c.service.applyNotModified({ serverTime: ISSUED_AT, monoAtStartMs: c.mono() })).toBe(
      true,
    );
    expect(c.service.view().kind).toBe('fresh');
  });

  it('still refuses a replay once the Pack has gone stale (the trusted time is a floor)', () => {
    const c = freshService();
    c.advance(25 * 3_600_000);
    expect(c.service.view().kind).toBe('stale');
    const replay = {
      tenantId: TENANT,
      body: packBody(),
      etag: '"abc"',
      serverTime: ISSUED_AT,
      monoAtStartMs: c.mono(),
    };
    expect(c.service.applyOk(replay)).toBe(false);
    expect(c.service.applyNotModified({ serverTime: ISSUED_AT, monoAtStartMs: c.mono() })).toBe(
      false,
    );
    expect(c.service.view().kind).not.toBe('fresh');
  });

  it('still refuses a replay after a refused answer dropped the anchor (unproven)', () => {
    const c = freshService();
    c.advance(60 * 60_000);
    const later = new Date(ISSUED_MS + 60 * 60_000).toISOString();
    // A 200 whose header disagrees with its body: refused, the Pack is unproven.
    c.service.applyOk({
      tenantId: TENANT,
      body: packBody(),
      etag: '"abc"',
      serverTime: later,
      monoAtStartMs: c.mono(),
    });
    expect(c.service.view().kind).toBe('unproven');
    expect(c.service.applyNotModified({ serverTime: ISSUED_AT, monoAtStartMs: c.mono() })).toBe(
      false,
    );
    expect(c.service.applyNotModified({ serverTime: later, monoAtStartMs: c.mono() })).toBe(true);
    expect(c.service.view().kind).toBe('fresh');
  });

  it('refuses a 200 whose ETag is not a strong entity-tag', () => {
    for (const etag of ['', 'abc', 'W/"abc"', '"a b"']) {
      const c = clockedService();
      expect(
        c.service.applyOk({
          tenantId: TENANT,
          body: packBody(),
          etag,
          serverTime: ISSUED_AT,
          monoAtStartMs: c.mono(),
        }),
      ).toBe(false);
      expect(c.service.conditionalEtag()).toBeNull();
    }
  });

  it('forget drops the held and the stored Pack: no offer until a new 200', () => {
    const c = freshService();
    c.service.forget();
    expect(c.service.view()).toEqual({ kind: 'none' });
    expect(c.service.conditionalEtag()).toBeNull();
    expect(c.store.saved).toBeNull();
    // The trusted time survives: a replay is still refused.
    c.advance(60 * 60_000);
    expect(
      c.service.applyOk({
        tenantId: TENANT,
        body: packBody(),
        etag: '"abc"',
        serverTime: ISSUED_AT,
        monoAtStartMs: c.mono(),
      }),
    ).toBe(false);
  });

  it('accepts a server time a little behind the trusted now (clock skew, a slow answer)', () => {
    const c = freshService();
    c.advance(60_000);
    const later = new Date(ISSUED_MS + 60_000 - 30_000).toISOString();
    expect(c.service.applyNotModified({ serverTime: later, monoAtStartMs: c.mono() })).toBe(true);
  });

  it('a wall clock that ran far ahead of the monotonic one (a sleep) makes the Pack stale', () => {
    let wall = Date.parse('2026-11-12T10:00:00Z');
    const c = clockedService(memoryStore(), () => wall);
    c.service.applyOk({
      tenantId: TENANT,
      body: packBody(),
      etag: '"abc"',
      serverTime: ISSUED_AT,
      monoAtStartMs: c.mono(),
    });
    c.advance(60_000);
    wall += 60_000;
    expect(c.service.view().kind).toBe('fresh');
    wall += 8 * 3_600_000; // the machine slept eight hours; the monotonic clock did not move
    expect(c.service.view().kind).toBe('stale');
  });

  it('a wall clock moved backwards changes nothing', () => {
    let wall = Date.parse('2026-11-12T10:00:00Z');
    const c = clockedService(memoryStore(), () => wall);
    c.service.applyOk({
      tenantId: TENANT,
      body: packBody(),
      etag: '"abc"',
      serverTime: ISSUED_AT,
      monoAtStartMs: c.mono(),
    });
    wall -= 24 * 3_600_000;
    c.advance(1_000);
    expect(c.service.view().kind).toBe('fresh');
  });
});

describe('offer pack service — restart without a fresh Pack', () => {
  it('restores the stored Pack as unproven: no "now", no freshness, so no offer applies', () => {
    const first = freshService();
    const second = clockedService(memoryStore(first.store.saved));
    second.service.restore(TENANT);
    expect(second.service.view().kind).toBe('unproven');
    // However long the till has been up, an unproven Pack never becomes fresh by itself.
    second.advance(60_000);
    expect(second.service.view().kind).toBe('unproven');
  });

  it('restore starts from nothing: a held Pack of an earlier pairing is dropped (re-pair)', () => {
    const c = freshService();
    c.service.restore('tenant-2');
    expect(c.service.view()).toEqual({ kind: 'none' });
    expect(c.service.conditionalEtag()).toBeNull();
  });

  it('keeps the ETag so the next read is conditional, and a 304 then proves freshness', () => {
    const first = freshService();
    const second = clockedService(memoryStore(first.store.saved));
    second.service.restore(TENANT);
    expect(second.service.conditionalEtag()).toBe('"abc"');
    second.service.applyNotModified({ serverTime: ISSUED_AT, monoAtStartMs: second.mono() });
    expect(second.service.view().kind).toBe('fresh');
  });

  it('sends no If-None-Match while no readable Pack is held', () => {
    expect(clockedService().service.conditionalEtag()).toBeNull();
  });

  it("drops another tenant's stored Pack, one with an unusable ETag, and a corrupt one", () => {
    const first = freshService();
    const other = clockedService(memoryStore(first.store.saved));
    other.service.restore('tenant-2');
    expect(other.service.view()).toEqual({ kind: 'none' });
    expect(other.store.saved).toBeNull();

    const badEtag = clockedService(
      memoryStore({ tenantId: TENANT, etag: '', body: first.store.saved?.body }),
    );
    badEtag.service.restore(TENANT);
    expect(badEtag.service.view()).toEqual({ kind: 'none' });
    expect(badEtag.service.conditionalEtag()).toBeNull();
    expect(badEtag.store.saved).toBeNull();

    const corrupt = clockedService(memoryStore({ tenantId: TENANT, etag: '"x"', body: { a: 1 } }));
    corrupt.service.restore(TENANT);
    expect(corrupt.service.view()).toEqual({ kind: 'none' });
    expect(corrupt.store.saved).toBeNull();
  });

  it('persists only the body and ETag of a 200, never a time anchor', () => {
    const c = freshService();
    expect(Object.keys(c.store.saved ?? {}).sort()).toEqual(['body', 'etag', 'tenantId']);
  });
});

describe('offer pack service — online proof for online_only offers', () => {
  it('is proven within ONLINE_PROOF_MS of the last successful read and not after', () => {
    const c = freshService();
    c.advance(ONLINE_PROOF_MS);
    expect(c.service.view()).toMatchObject({ kind: 'fresh', onlineProven: true });
    c.advance(1);
    expect(c.service.view()).toMatchObject({ kind: 'fresh', onlineProven: false });
  });
});
