/**
 * RTV-20 B4 — a till through a cutover and back (spec 043 §5.2, spec 044 §7.3): the real pricing stream,
 * catalogue client, driver and writer on one migrated database, against a fake Backend-Core.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleFor } from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import { createCatalogueSyncStateRepo } from '../../catalogue/catalogue-sync-state-repo.js';
import { createProductRepo } from '../../catalogue/product-repo.js';
import { createReadDownClient } from '../../catalogue/read-down/read-down-client.js';
import {
  createReadDownDriver,
  type ReadDownDriver,
  type TickOutcome,
} from '../../catalogue/read-down/read-down-driver.js';
import { createReadDownWriter } from '../../catalogue/read-down/read-down-writer.js';
import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../db/__tests__/__helpers__/migrated-db.js';
import type { ClockMarks } from '../../trusted-clock/marks.js';
import { TrustedClock } from '../../trusted-clock/trusted-clock.js';
import { needsCatalogueRefresh } from '../authority-switch.js';
import { createPricingStreamClient } from '../pricing-stream-client.js';
import { ProjectionStore } from '../projection-store.js';
import { PricingStreamDriver } from '../stream-driver.js';
import { FakePricingServer } from './pricing-server.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const PRICED = 'priced';
const FUTURE = 'future-only';

let db: SqlJsDatabase;
let pricing: FakePricingServer;
let pricingDriver: PricingStreamDriver;
let catalogue: ReadDownDriver;
/** The tenant as the catalogue read-down sees it; `flips` is the `pf` part of the cursor. */
let authority: 'legacy' | 'pricing';
let flips: number;
let manifestDown: boolean;
let catalogueRequests: string[];
let lastCatalogue: Promise<TickOutcome> | null;

function flip(to: 'legacy' | 'pricing'): void {
  authority = to;
  pricing.authority = to;
  flips += 1;
}

const catalogueRow = (id: string, amount: string | null): Record<string, unknown> => ({
  product_id: id,
  sku: `SKU-${id}`,
  name: `Name ${id}`,
  aliases: [`BC-${id}`],
  ...(amount === null ? {} : { price: { amount, currency_code: 'EGP' } }),
  tax_category: 'standard',
  active: true,
  row_cursor: 'rc',
});

function catalogueFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(input as string);
  const route = url.pathname.split('/').at(-1) ?? '';
  catalogueRequests.push(route);
  if (authority === 'pricing' && !new Headers(init?.headers).has('x-pos-pricing-capable')) {
    return Promise.resolve(
      Response.json({ error: { code: 'pos_upgrade_required' } }, { status: 409 }),
    );
  }
  const cursor = `pf${String(flips)}`;
  if (route === 'deltas') {
    return Promise.resolve(
      url.searchParams.get('since') === cursor
        ? Response.json({ ops: [], cursor, next_page_token: null })
        : Response.json(
            { error: { code: 'conflict', message: 'snapshot_required' } },
            { status: 409 },
          ),
    );
  }
  const underPricing = authority === 'pricing';
  return Promise.resolve(
    Response.json({
      items: [catalogueRow(PRICED, underPricing ? '99.00' : '10.00')],
      ...(underPricing ? { unpriced_items: [catalogueRow(FUTURE, null)] } : {}),
      cursor,
      pricingAuthority: authority,
      next_page_token: null,
    }),
  );
}

function pair(branchId = 'b', pairedAt = 100): void {
  db.run('DELETE FROM terminal_assignment');
  db.run(
    `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label, paired_at)
     VALUES (1, 't', ?, 'term', 'Till 1', ?)`,
    [branchId, pairedAt],
  );
}

function start(options: { capable?: boolean; snapshotsOnly?: boolean; branchId?: string } = {}) {
  const handle = handleFor(db);
  const client = createReadDownClient({
    baseUrl: 'https://bc.test',
    fetch: catalogueFetch,
    getDeviceToken: () => Promise.resolve('device-token'),
    pricingCapable: options.capable ?? true,
  });
  catalogue = createReadDownDriver({
    client:
      options.snapshotsOnly === true
        ? { fetchSnapshot: client.fetchSnapshot.bind(client) }
        : client,
    writer: createReadDownWriter({
      db: handle,
      syncStateRepo: createCatalogueSyncStateRepo(handle),
    }),
    tenantId: 't',
    branchId: options.branchId ?? 'b',
    now: () => new Date(T0).toISOString(),
    tickIntervalMs: 3_600_000,
  });
  let marks: ClockMarks | null = null;
  pricingDriver = new PricingStreamDriver({
    client: createPricingStreamClient({
      baseUrl: 'https://bc.test',
      fetch: (input, init) =>
        manifestDown
          ? Promise.resolve(new Response(null, { status: 503 }))
          : pricing.fetch(input, init),
    }),
    currentScope: () => ProjectionStore.currentScope(handle),
    openStore: (scope, pause) => new ProjectionStore({ db: handle, pause }, scope),
    pause: () => Promise.resolve(),
    readDeviceToken: () => Promise.resolve('device-token'),
    clock: new TrustedClock({
      monotonicMs: () => 0,
      wallMs: () => T0,
      store: {
        load: () => marks,
        save: (next) => {
          marks = next;
        },
      },
    }),
    monotonicMs: () => 0,
    onManifestRead: () => {
      if (!needsCatalogueRefresh(handle)) return;
      const admission = catalogue.runTickOnce();
      if (admission.kind === 'started') lastCatalogue = admission.completed;
    },
    logger: { info: vi.fn(), warn: vi.fn() },
  });
}

/** One poll of the pricing stream, with the catalogue sync it asked for. */
async function poll(): Promise<TickOutcome | null> {
  lastCatalogue = null;
  await pricingDriver.requestTick();
  return lastCatalogue;
}

async function syncCatalogue(): Promise<TickOutcome> {
  const admission = catalogue.runTickOnce();
  if (admission.kind !== 'started') throw new Error('already running');
  return admission.completed;
}

function all(sql: string): Record<string, unknown>[] {
  return (handleFor(db).prepare(sql) as { all(): Record<string, unknown>[] }).all();
}
const priceOf = (): unknown => all('SELECT price_minor FROM products')[0]?.['price_minor'];
const unpriced = (): unknown[] =>
  all('SELECT product_id FROM products_unpriced').map((row) => row['product_id']);
const held = (): Record<string, unknown> =>
  all(
    'SELECT pricing_authority, source_snapshot_id, last_success_at, last_outcome FROM catalogue_sync_state',
  )[0] ?? {};
const LEGACY_PRICE = 1000;
const COMPATIBILITY_PRICE = 9900;

beforeAll(initMigratedDbTemplate);
beforeEach(() => {
  db = cloneMigratedDb();
  pricing = new FakePricingServer(() => T0);
  pricing.authority = 'legacy';
  authority = 'legacy';
  flips = 0;
  manifestDown = false;
  catalogueRequests = [];
  pair();
  start();
});
afterEach(() => {
  pricingDriver.stop();
  db.close();
});

describe('a cutover and its rollback', () => {
  it.each([false, true])('switches both ways (snapshots only: %s)', async (snapshotsOnly) => {
    start({ snapshotsOnly });
    await syncCatalogue();
    expect(await poll()).toBeNull();
    expect(held()).toMatchObject({ pricing_authority: 'legacy' });
    expect(priceOf()).toBe(LEGACY_PRICE);

    flip('pricing');
    expect(await poll()).toMatchObject({ outcome: 'succeeded', productsWritten: 2 });
    expect(held()).toMatchObject({ pricing_authority: 'pricing', source_snapshot_id: 'pf1' });
    expect(unpriced()).toEqual([FUTURE]);
    expect(await poll()).toBeNull();

    flip('legacy');
    expect(await poll()).toMatchObject({ outcome: 'succeeded', productsWritten: 1 });
    expect(held()).toMatchObject({ pricing_authority: 'legacy', source_snapshot_id: 'pf2' });
    expect(priceOf()).toBe(LEGACY_PRICE);
    expect(unpriced()).toEqual([]);
  });

  it('keeps the legacy catalogue, its cursor and its age until the price list is there', async () => {
    await syncCatalogue();
    const before = held();
    flip('pricing');
    expect(await syncCatalogue()).toEqual({
      outcome: 'failed',
      productsWritten: 0,
      recordsRejected: 0,
      failureCategory: 'price-list-pending',
    });
    expect(held()).toEqual({ ...before, last_outcome: 'failed' });
    expect(priceOf()).toBe(LEGACY_PRICE);
    expect(unpriced()).toEqual([]);
    expect(all('SELECT 1 FROM products_unpriced_staging')).toEqual([]);

    expect(await poll()).toMatchObject({ outcome: 'succeeded' });
    expect(held()).toMatchObject({ pricing_authority: 'pricing' });
  });

  it('does not ask for a catalogue while its price list cannot be applied', async () => {
    await syncCatalogue();
    flip('pricing');
    pricing.tamper = (path, body) => (path === 'snapshot' ? { ...body, entries: 'x' } : body);
    expect(await poll()).toBeNull();
    expect(held()).toMatchObject({ pricing_authority: 'legacy' });
  });

  it('gives a till without a catalogue the new one at once', async () => {
    flip('pricing');
    expect(await syncCatalogue()).toMatchObject({ outcome: 'succeeded' });
    expect(held()).toMatchObject({ pricing_authority: 'pricing' });
  });

  it('does not take the list of an earlier cutover for the new one', async () => {
    await syncCatalogue();
    flip('pricing');
    await poll();
    manifestDown = true;
    flip('legacy');
    await syncCatalogue();
    flip('pricing');
    expect(await syncCatalogue()).toMatchObject({ failureCategory: 'price-list-pending' });
    expect(priceOf()).toBe(LEGACY_PRICE);

    manifestDown = false;
    expect(await poll()).toMatchObject({ outcome: 'succeeded' });
    expect(priceOf()).toBe(COMPATIBILITY_PRICE);
  });

  it('asks for nothing while the manifest cannot be read', async () => {
    await syncCatalogue();
    flip('pricing');
    await poll();
    manifestDown = true;
    flip('legacy');
    await syncCatalogue();
    catalogueRequests = [];
    expect(await poll()).toBeNull();
    expect(catalogueRequests).toEqual([]);
  });
});

describe('a till paired again', () => {
  it('never keeps the catalogue of another Store, not even after a failed sync', async () => {
    await syncCatalogue();
    flip('pricing');
    pair('b2', 200);
    db.run(`UPDATE catalogue_sync_state SET branch_id = 'b2', last_outcome = 'failed'`);
    start({ branchId: 'b2' });
    expect(await syncCatalogue()).toMatchObject({ outcome: 'succeeded' });
    expect(all('SELECT DISTINCT branch_id FROM products')).toEqual([{ branch_id: 'b2' }]);
  });

  it('does not count the list of its earlier pairing', async () => {
    await syncCatalogue();
    flip('pricing');
    await poll();
    db.run(`UPDATE catalogue_sync_state SET pricing_authority = 'legacy'`);
    pair('b', 200);
    expect(needsCatalogueRefresh(handleFor(db))).toBe(false);
    db.run(`UPDATE catalogue_sync_state SET source_snapshot_id = 'pf0'`);
    expect(await syncCatalogue()).toMatchObject({ failureCategory: 'price-list-pending' });
  });
});

describe('a build that cannot follow a cutover', () => {
  it('keeps its catalogue and does not try a snapshot after the refused delta', async () => {
    start({ capable: false });
    await syncCatalogue();
    flip('pricing');
    catalogueRequests = [];
    expect(await syncCatalogue()).toMatchObject({ failureCategory: 'upgrade-required' });
    expect(catalogueRequests).toEqual(['deltas']);
    expect(held()).toMatchObject({ pricing_authority: 'legacy', source_snapshot_id: 'pf0' });
    expect(priceOf()).toBe(LEGACY_PRICE);
  });

  it('reports the same for a refused snapshot', async () => {
    start({ capable: false, snapshotsOnly: true });
    flip('pricing');
    expect(await syncCatalogue()).toMatchObject({ failureCategory: 'upgrade-required' });
  });
});

describe('products without a price in the catalogue', () => {
  const run = (over: Record<string, unknown> = {}) => {
    const handle = handleFor(db);
    const writer = createReadDownWriter({
      db: handle,
      syncStateRepo: createCatalogueSyncStateRepo(handle),
    });
    writer.run({
      tenantId: 't',
      branchId: 'b',
      sourceSnapshotId: 'snap',
      now: 'now',
      rows: [catalogueRow(PRICED, '10.00') as never],
      unpricedRows: [catalogueRow(FUTURE, null) as never],
      pricingAuthority: 'pricing',
      ...over,
    });
    const apply = (ops: unknown[]) =>
      writer.applyDeltas({
        tenantId: 't',
        branchId: 'b',
        cursor: 'next',
        now: 'later',
        ops: ops as never,
      });
    return { repo: createProductRepo(handle), apply };
  };

  it('are invisible to everything that reads a price', () => {
    const { repo } = run();
    expect(repo.lookupByBarcode('t', `BC-${FUTURE}`)).toEqual({ kind: 'not_found' });
    expect(repo.lookupBySku('t', `SKU-${FUTURE}`)).toEqual({ kind: 'not_found' });
    expect(repo.search('t', FUTURE)).toEqual({ kind: 'not_found' });
    expect(repo.resolveForSeam('t', FUTURE)).toEqual({ kind: 'not_found' });
    expect(repo.lookupByBarcode('t', `BC-${PRICED}`)).toMatchObject({ kind: 'one' });
  });

  it('gain, lose and leave by delta, and a delta keeps the authority', () => {
    const { apply } = run();
    apply([
      { op: 'upsert', productId: FUTURE, row: catalogueRow(FUTURE, '3.00') },
      { op: 'upsert_unpriced', productId: PRICED, row: catalogueRow(PRICED, null) },
    ]);
    expect(all('SELECT product_id, price_minor FROM products')).toEqual([
      { product_id: FUTURE, price_minor: 300 },
    ]);
    expect(unpriced()).toEqual([PRICED]);
    expect(held()).toMatchObject({ pricing_authority: 'pricing', source_snapshot_id: 'next' });

    apply([{ op: 'remove_from_sellable', productId: PRICED }]);
    expect(unpriced()).toEqual([]);
    expect(all('SELECT DISTINCT product_id FROM product_barcodes')).toEqual([
      { product_id: FUTURE },
    ]);
  });

  it('keep the stored authority when a snapshot states none', () => {
    run();
    run({ sourceSnapshotId: 'snap-2', pricingAuthority: undefined, unpricedRows: undefined });
    expect(held()).toMatchObject({ pricing_authority: 'pricing', source_snapshot_id: 'snap-2' });
  });

  it('count towards the refusal of a bad snapshot, which changes nothing', () => {
    run();
    const bad = { ...catalogueRow('x', null), name: ' ' };
    run({ sourceSnapshotId: 'bad', unpricedRows: [bad, { ...bad, product_id: 'y' }] });
    expect(held()).toMatchObject({ source_snapshot_id: 'snap', last_outcome: 'failed' });
    expect(unpriced()).toEqual([FUTURE]);
  });

  it('do not hide that hardly any price could be read', () => {
    run();
    const unreadable = catalogueRow(PRICED, 'ten');
    const more = ['x', 'y', 'z'].map((id) => catalogueRow(id, null));
    run({ sourceSnapshotId: 'bad', rows: [unreadable], unpricedRows: more });
    expect(held()).toMatchObject({ source_snapshot_id: 'snap', last_outcome: 'failed' });
    expect(all('SELECT product_id FROM products')).toEqual([{ product_id: PRICED }]);
  });

  it('roll back with the authority when the promote fails', () => {
    run();
    db.run(`CREATE TRIGGER stop BEFORE UPDATE ON catalogue_sync_state
      WHEN NEW.source_snapshot_id = 'broken' BEGIN SELECT RAISE(ABORT, 'x'); END`);
    run({ sourceSnapshotId: 'broken', pricingAuthority: 'legacy', unpricedRows: [] });
    expect(held()).toMatchObject({ pricing_authority: 'pricing', source_snapshot_id: 'snap' });
    expect(unpriced()).toEqual([FUTURE]);
  });
});
