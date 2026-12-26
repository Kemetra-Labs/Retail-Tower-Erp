/**
 * RTV-20 B4 — a sale under the price list (spec 043 §6.3, §7, §8.2), through the production cart factory on a
 * migrated database. The list, its state and the clock are set by hand, to the millisecond.
 */
import type { Logger } from 'pino';
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CartLinesAddResponse, CartSnapshot } from '../../../shared/cart/bridge-types.js';
import { AuditEmitter } from '../../audit/audit-emitter.js';
import {
  freshCatalogueDb,
  handleFor,
  initCatalogueSql,
  nn,
  seedBarcode,
  seedProduct,
} from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import { createProductRepo } from '../../catalogue/product-repo.js';
import { createCatalogueResolver } from '../../catalogue/resolve-item-ref.js';
import type { OperatorSessionRecord } from '../../operator/session-manager.js';
import { PriceList } from '../../pricing/price-list.js';
import type { ClockSnapshot, ServerReading } from '../../trusted-clock/trusted-clock.js';
import type { CartBridgeHandlers } from '../cart-bridge.js';
import { CartPricing } from '../cart-pricing.js';
import { bindCartStore } from '../cart-store.js';
import { createParkResume, type ParkResume } from '../park/park-resume.js';
import { bindParkStore } from '../park/park-store.js';
import { createCataloguePriceLookup } from '../park/resume-diff.js';
import { createCartBridgeHandlers } from '../wire-cart-handlers.js';

const T = 'tenant-1';
const NOW = Date.parse('2026-12-24T10:00:00.000Z');
const HOUR = 3_600_000;
/** In `products`, whose own price (15.00) is only a compatibility value under `pricing`. */
const A = 'p-a';
/** Only in `products_unpriced`. */
const B = 'p-b';

let db: SqlJsDatabase;
let clock: ClockSnapshot;
let refusedTime: ServerReading | null;
let ready: boolean;
let session: OperatorSessionRecord | null;
let check: () => Promise<void>;
let soon: ReturnType<typeof vi.fn<() => void>>;
let cart: CartBridgeHandlers;
let park: ParkResume;
let cartId: string;
let prices: PriceList;
let keys = 0;
/** Reads of the clock: each one is a write to the till's disk. */
let looks = 0;

const key = (): string => `k-${String((keys += 1))}`;
const at = (ms: number): string => new Date(ms).toISOString();

const anchored = (nowMs: number, wallMs = nowMs): ClockSnapshot => ({
  state: 'anchored',
  lowerMs: nowMs,
  upperMs: wallMs,
  untrustedEpisode: null,
});
const untrusted = (state: 'unverified' | 'suspect', lowerMs: number, upperMs = lowerMs) => ({
  state,
  lowerMs,
  upperMs,
  untrustedEpisode: 7,
});

interface Segment {
  id?: string;
  from?: number;
  to?: number | null;
  amount?: string;
  event?: string;
  currency?: string;
  basis?: string;
  generation?: number;
}

function price(o: Segment = {}): void {
  db.run(
    `INSERT INTO pricing_segments (generation, tenant_id, product_id, sell_unit, from_at, to_at, amount,
       currency_code, tax_price_basis, source_scope, price_event_id, price_kind, pricing_revision)
     VALUES (?, ?, ?, 'each', ?, ?, ?, ?, ?, 'store', ?, 'regular', 3)`,
    [
      o.generation ?? 1,
      T,
      o.id ?? A,
      at(o.from ?? NOW - HOUR),
      o.to === undefined || o.to === null ? null : at(o.to),
      o.amount ?? '20.0000',
      o.currency ?? 'EGP',
      o.basis ?? 'inclusive',
      o.event ?? 'e-1',
    ],
  );
}

/** A new list: the one place where `to` and `amount` of a product change. */
function replaceList(...segments: Segment[]): void {
  db.run('DELETE FROM pricing_segments');
  for (const s of segments) price(s);
}

function setState(values: Record<string, string | number | null>): void {
  const names = Object.keys(values);
  db.run(
    `UPDATE pricing_sync_state SET ${names.map((n) => `${n} = ?`).join(', ')}`,
    Object.values(values),
  );
}

function setAuthority(authority: 'legacy' | 'pricing' | null): void {
  db.run('UPDATE catalogue_sync_state SET pricing_authority = ?', [authority]);
}

function pair(pairedAt: number): void {
  db.run('DELETE FROM terminal_assignment');
  db.run(
    `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label, paired_at)
     VALUES (1, ?, 'branch-1', 'term', 'Till 1', ?)`,
    [T, pairedAt],
  );
}

function open(): void {
  const handle = handleFor(db);
  prices = new PriceList({
    db: handle,
    clock: {
      read: () => ((looks += 1), clock),
      refused: () => refusedTime,
      elapsedSince: () => 90_000,
    },
    get ready() {
      return ready;
    },
    checks: { now: () => check(), soon },
  });
  const auditEmitter = new AuditEmitter({ insertIgnore: () => undefined });
  const repo = createProductRepo(handle, prices);
  cart = createCartBridgeHandlers({
    dbHandle: handle,
    getCurrentSession: () => session,
    getTerminalId: () => 'term',
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger,
    auditEmitter,
    isPackaged: true,
    productionResolver: createCatalogueResolver({ repo, getTenantId: () => T, prices }),
    cartPaymentStatus: () => 'none',
    releaseCheckoutPayment: () => ({ kind: 'blocked' }),
    checkoutReturnAllowed: () => false,
    approvals: { consume: () => ({ kind: 'refused', reason: 'approval_invalid' }) },
    prices,
  });
  park = createParkResume({
    db: handle,
    store: bindParkStore(handle),
    cartStore: bindCartStore(handle),
    getCurrentSession: () => session,
    getTerminalId: () => 'term',
    auditEmitter,
    prices: createCataloguePriceLookup(repo, prices),
    linePricing: new CartPricing(handle, prices),
  });
}

const add = (item_ref = A, quantity = 1): Promise<CartLinesAddResponse> =>
  cart.linesAdd({ cart_id: cartId, item_ref, quantity, idempotency_key: key() });

async function added(item_ref = A): Promise<Extract<CartLinesAddResponse, { kind: 'ok' }>> {
  const res = await add(item_ref);
  if (res.kind !== 'ok') throw new Error(`refused: ${res.reason}`);
  return res;
}

async function snapshot(): Promise<CartSnapshot> {
  const res = await cart.snapshot({ cart_id: cartId });
  if (res.kind !== 'ok') throw new Error(`refused: ${res.reason}`);
  return res.snapshot;
}

const lines = async (): Promise<(readonly [number, number])[]> =>
  (await snapshot()).lines.map((l) => [l.quantity, l.unit_price_minor] as const);

async function raise(line_id: string, version = 1, idempotency_key = key()) {
  return cart.linesUpdate({ cart_id: cartId, line_id, op: 'increment', version, idempotency_key });
}

const handoff = async () =>
  cart.handoff({
    cart_id: cartId,
    per_line_versions: (await snapshot()).lines.map((l) => ({
      line_id: l.line_id,
      version: l.version,
    })),
    idempotency_key: key(),
  });

const refused = (reason: string): unknown => expect.objectContaining({ kind: 'refused', reason });
const records = (): unknown[][] =>
  db.exec(
    `SELECT price_event_id, priced_at_ms, priced_at_upper_ms, stale, clock_state, untrusted_episode
     FROM cart_line_pricing`,
  )[0]?.values ?? [];

beforeAll(initCatalogueSql);

beforeEach(async () => {
  db = freshCatalogueDb();
  clock = anchored(NOW);
  refusedTime = null;
  ready = true;
  check = () => Promise.resolve();
  soon = vi.fn<() => void>();
  session = {
    id: 'sess',
    operator_id: 'cashier',
    display_name: 'Cashier',
    role: 'cashier',
    tenant_id: T,
    branch_id: 'branch-1',
    started_at: at(NOW),
    backend_session_id: 'bs',
    last_activity_at: at(NOW),
    lock_state: 'active',
    locked_at: null,
  };
  seedProduct(db, { product_id: A, sku: 'SKU-A', name_ar: 'صنف أ' });
  db.run(
    `INSERT INTO products_unpriced (product_id, tenant_id, branch_id, sku, sku_norm, name_ar, name_fold,
       tax_category, active, controlled_substance, prescription_required, tracking_mode, expiry_required,
       row_version, created_at, updated_at)
     VALUES (?, ?, 'branch-1', 'SKU-B', 'sku-b', 'صنف ب', 'صنف ب', 'standard', 1, 1, 0, 'batch', 1, 'v', '', '')`,
    [B, T],
  );
  db.run(
    `INSERT INTO catalogue_sync_state (tenant_id, branch_id, pricing_authority) VALUES (?, 'branch-1', 'pricing')`,
    [T],
  );
  pair(100);
  db.run(
    `INSERT INTO pricing_sync_state (id, tenant_id, branch_id, terminal_id, paired_at, active_generation,
       authority, offline_mode, max_staleness_seconds, online_window_seconds, applied_revision,
       applied_epoch, last_check_ms)
     VALUES (1, ?, 'branch-1', 'term', 100, 1, 'pricing', 'allow_cached', 86400, 60, 3, 0, ?)`,
    [T, NOW],
  );
  price();
  open();
  const created = await cart.create({ idempotency_key: key() });
  if (created.kind !== 'ok') throw new Error(created.reason);
  cartId = created.cart_id;
});
afterEach(() => {
  db.close();
});

describe('the price of a scan', () => {
  it('comes from the list, never from the catalogue, and is kept with the line', async () => {
    expect(await added()).toMatchObject({ unit_price_minor: 2000, merged: false });
    expect(records()).toEqual([['e-1', NOW, NOW, 0, 'anchored', null]]);
  });

  it('holds from its first millisecond to the last before its end, with nothing in a gap', async () => {
    replaceList(
      { from: NOW, to: NOW + 10, amount: '1.0000', event: 'e-1' },
      { from: NOW + 20, amount: '2.0000', event: 'e-2' },
    );
    const at = (ms: number): number | null => {
      clock = anchored(ms);
      return prices.reading(T).priceOf(A)?.unitPriceMinor ?? null;
    };
    expect([-1, 0, 9, 10, 19, 20].map((ms) => at(NOW + ms))).toEqual([
      null,
      100,
      100,
      null,
      null,
      200,
    ]);
    clock = anchored(NOW + 15);
    expect(await add()).toEqual(refused('no_price'));
  });

  it('sells a product the catalogue has no price for once the list has one', async () => {
    expect(await add(B)).toEqual(refused('no_price'));
    price({ id: B, amount: '7.5000' });
    expect(await added(B)).toMatchObject({ unit_price_minor: 750 });
    expect((await snapshot()).lines[0]).toMatchObject({ controlled_substance: true });
  });

  it('is absent for another currency, a price without tax, and rows of another generation', async () => {
    for (const bad of [
      { currency: 'USD' },
      { basis: 'exclusive' },
      { amount: '1.0050' },
      { generation: 2 },
    ]) {
      replaceList(bad);
      expect(await add()).toEqual(refused('no_price'));
    }
  });

  it('does not reach an inactive or an unknown product', async () => {
    db.run('UPDATE products SET active = 0');
    expect(await add()).toEqual(refused('wrong_owner'));
    expect(await add('p-x')).toEqual(refused('wrong_owner'));
  });

  it('needs a list of this pairing, a trusted time, and a build that keeps the list current', async () => {
    const stopped: [string, () => void][] = [
      [
        'paired again',
        () => {
          pair(200);
        },
      ],
      [
        'never applied',
        () => {
          setState({ active_generation: 0, applied_revision: null });
        },
      ],
      ['no trusted time', () => (clock = { ...anchored(NOW), lowerMs: null })],
      ['switched off', () => (ready = false)],
    ];
    for (const [name, stop] of stopped) {
      db.run('SAVEPOINT s');
      const before = clock;
      stop();
      expect(await add(), name).toEqual(refused('pricing_out_of_date'));
      expect(createProductRepo(handleFor(db), prices).resolveForSeam(T, A), name).toMatchObject({
        product: { price_minor: null },
      });
      db.run('ROLLBACK TO s');
      db.run('RELEASE s');
      clock = before;
      ready = true;
    }
    expect(soon).toHaveBeenCalledTimes(stopped.length);
    expect(await add()).toMatchObject({ kind: 'ok' });
  });
});

describe('the catalogue under the price list', () => {
  const repo = () => createProductRepo(handleFor(db), prices);

  it('finds, counts and flags products of both tables, with a price or without', () => {
    expect(repo().lookupBySku(T, 'SKU-B')).toMatchObject({
      kind: 'one',
      product: { product_id: B, price_minor: null },
    });
    for (const [product_id, price_minor] of [
      [A, 2000],
      [B, null],
    ] as const) {
      seedBarcode(db, {
        barcode_id: product_id,
        tenant_id: T,
        product_id,
        barcode: `BC-${product_id}`,
      });
      expect(repo().lookupByBarcode(T, `BC-${product_id}`)).toMatchObject({
        kind: 'one',
        product: { product_id, price_minor, selling_barcode: `BC-${product_id}` },
      });
    }
    expect(repo().search(T, 'صنف')).toMatchObject({
      items: [
        { product_id: A, price_minor: 2000 },
        { product_id: B, price_minor: null },
      ],
    });
    expect(repo().countByTenant(T)).toBe(2);
    expect(repo().awarenessFlags(T, B)).toMatchObject({ controlled_substance: true });
  });

  it('is the old catalogue under legacy', () => {
    for (const authority of ['legacy', null] as const) {
      setAuthority(authority);
      expect(repo().lookupBySku(T, 'SKU-B')).toEqual({ kind: 'not_found' });
      expect(repo().lookupBySku(T, 'SKU-A')).toMatchObject({ product: { price_minor: 1500 } });
      expect(repo().countByTenant(T)).toBe(1);
    }
  });
});

describe('the Store offline setting', () => {
  const DAY = 24 * HOUR;

  it('allow_cached sells from an old list, and says it was old', async () => {
    price({ id: B });
    clock = anchored(NOW + DAY);
    await added();
    clock = anchored(NOW + DAY + 1);
    await added(B);
    clock = anchored(NOW + 70 * HOUR);
    await added();
    expect(records().map((r) => r[3])).toEqual([1, 1]);
    expect(await lines()).toEqual([
      [2, 2000],
      [1, 2000],
    ]);
  });

  it('deny_if_stale stops after the limit and asks for a check', async () => {
    setState({ offline_mode: 'deny_if_stale' });
    clock = anchored(NOW + DAY);
    await added();
    expect(soon).not.toHaveBeenCalled();
    clock = anchored(NOW + DAY + 1);
    expect(await add()).toEqual(refused('pricing_out_of_date'));
    expect(soon).toHaveBeenCalledTimes(1);
    expect(await handoff()).toMatchObject({ kind: 'ok' });
  });

  it('does not count a fast wall clock while server time is known', async () => {
    setState({ offline_mode: 'deny_if_stale' });
    clock = anchored(NOW, NOW + 2 * DAY);
    await added();
    expect(records()).toEqual([['e-1', NOW, NOW, 0, 'anchored', null]]);
    clock = untrusted('unverified', NOW, NOW + 2 * DAY);
    expect(await add()).toEqual(refused('pricing_out_of_date'));
  });

  it('counts a suspect clock, no check, and a check from the future as old', async () => {
    setState({ offline_mode: 'deny_if_stale' });
    clock = untrusted('suspect', NOW);
    expect(await add()).toEqual(refused('pricing_out_of_date'));
    clock = untrusted('unverified', NOW);
    await added();
    expect(records()).toEqual([['e-1', NOW, NOW, 0, 'unverified', 7]]);
    for (const last_check_ms of [null, NOW + 1]) {
      setState({ last_check_ms });
      expect(await add()).toEqual(refused('pricing_out_of_date'));
    }
  });

  it('online_only sells within the window, and otherwise waits for one check', async () => {
    setState({ offline_mode: 'online_only' });
    check = vi.fn(() => Promise.resolve());
    clock = anchored(NOW + 60_000);
    await added();
    expect(check).not.toHaveBeenCalled();
    clock = anchored(NOW + 60_001);
    expect(await add()).toEqual(refused('pricing_out_of_date'));
    expect(check).toHaveBeenCalledTimes(1);
    check = () => {
      setState({ last_check_ms: NOW + 60_001 });
      replaceList({ amount: '21.0000', event: 'e-2' });
      return Promise.resolve();
    };
    // The price is read after the check, not before it.
    expect(await added()).toMatchObject({ unit_price_minor: 2100, merged: false });
    clock = untrusted('unverified', NOW + 60_001);
    expect(await add()).toEqual(refused('pricing_out_of_date'));
  });
});

describe('what the cashier is told about the list', () => {
  const DAY = 24 * HOUR;
  const notice = () => prices.status(T)?.notice;

  it('nothing under legacy, without a look at the clock', () => {
    setAuthority('legacy');
    looks = 0;
    expect(prices.status(T)).toBeNull();
    expect(looks).toBe(0);
  });

  it('what it holds, and what it could not take', () => {
    expect(prices.status(T)).toEqual({
      notice: null,
      last_check_at: at(NOW),
      checked: true,
      offline_mode: 'allow_cached',
      clock_state: 'anchored',
      clock_repair: null,
      applied: { revision: 3, epoch: 0 },
      failure: null,
    });
    setState({
      failed_revision: 4,
      failed_epoch: 0,
      failure_code: 'hash_mismatch',
      failed_at_ms: 1,
    });
    expect(prices.status(T)?.failure).toEqual({ revision: 4, code: 'hash_mismatch' });
  });

  it('that it is ageing after 12 hours and old after 24, and that a strict store stops', () => {
    const at = (ms: number): unknown => {
      clock = anchored(NOW + ms);
      return notice();
    };
    expect([12 * HOUR, 12 * HOUR + 1, DAY, DAY + 1].map(at)).toEqual([
      null,
      'ageing',
      'ageing',
      'stale',
    ]);
    setState({ offline_mode: 'deny_if_stale' });
    expect([DAY, DAY + 1].map(at)).toEqual(['ageing', 'blocked']);
    setState({ offline_mode: 'online_only' });
    expect([60_000, 60_001].map(at)).toEqual([null, 'blocked']);
  });

  it('that a manager can repair the clock, while the server time is refused and a stream runs', () => {
    refusedTime = { serverMs: NOW, monoAtStartMs: 0, monoAtReceiptMs: 0, wallAtReceiptMs: NOW };
    expect(prices.status(T)?.clock_repair).toEqual({
      till_at: new Date(clock.lowerMs ?? clock.upperMs).toISOString(),
      // The answer came a minute and a half ago.
      server_at: new Date(NOW + 90_000).toISOString(),
    });
    ready = false;
    expect(prices.status(T)?.clock_repair).toBeNull();
  });

  it('that price changes are paused while the time is not proven, however fresh the list', () => {
    clock = untrusted('unverified', NOW);
    expect(notice()).toBe('paused');
    clock = untrusted('suspect', NOW);
    expect(prices.status(T)).toMatchObject({ notice: 'stale', clock_state: 'suspect' });
    clock = untrusted('unverified', NOW, NOW + DAY + 1);
    expect(notice()).toBe('stale');
  });

  it('that nothing can be sold without a list, a time, or a build that has a stream', () => {
    setState({ last_check_ms: NOW + 1 });
    expect(prices.status(T)).toMatchObject({ notice: 'stale', last_check_at: null, checked: true });
    ready = false;
    expect(prices.status(T)).toMatchObject({ notice: 'blocked', applied: { revision: 3 } });
    ready = true;
    clock = { ...anchored(NOW), lowerMs: null };
    expect(notice()).toBe('blocked');
    pair(200);
    expect(prices.status(T)).toEqual({
      notice: 'blocked',
      last_check_at: null,
      checked: false,
      offline_mode: 'allow_cached',
      clock_state: 'anchored',
      clock_repair: null,
      applied: null,
      failure: null,
    });
  });
});

describe('a price that changes while the sale is open', () => {
  it('leaves the line, puts the next scan on its own line, and joins later scans to that one', async () => {
    await added();
    await added();
    replaceList({ amount: '25.0000', event: 'e-2' });
    expect(await added()).toMatchObject({ unit_price_minor: 2500, merged: false });
    expect(await added()).toMatchObject({ merged: true, quantity: 2 });
    expect(await lines()).toEqual([
      [2, 2000],
      [2, 2500],
    ]);
  });

  it('does not join a line of another price event at the same amount', async () => {
    await added();
    replaceList({ event: 'e-2' });
    expect(await added()).toMatchObject({ merged: false });
  });

  it('refuses more units on the old line, but fewer are fine', async () => {
    const line = await added();
    expect(await raise(line.line_id)).toEqual({ kind: 'ok', version: 2 });
    replaceList({ amount: '25.0000', event: 'e-2' });
    expect(await raise(line.line_id, 2)).toEqual(refused('price_changed'));
    expect(
      await cart.linesUpdate({
        cart_id: cartId,
        line_id: line.line_id,
        op: 'decrement',
        version: 2,
        idempotency_key: key(),
      }),
    ).toEqual({ kind: 'ok', version: 3 });
    replaceList();
    expect(await raise(line.line_id, 3)).toEqual(refused('no_price'));
    expect(await lines()).toEqual([[1, 2000]]);
  });

  it('keeps the least trusted record of the units on a line', async () => {
    const line = await added();
    clock = untrusted('suspect', NOW + 5, NOW + 9);
    expect(await raise(line.line_id)).toMatchObject({ kind: 'ok' });
    expect(records()).toEqual([['e-1', NOW + 5, NOW + 9, 1, 'suspect', 7]]);
    clock = anchored(NOW + 20);
    await added();
    expect(records()).toEqual([['e-1', NOW + 5, NOW + 20, 1, 'suspect', 7]]);
  });

  it('keeps the latest moment any unit could have been sold at', async () => {
    clock = untrusted('unverified', NOW, NOW + HOUR);
    const line = await added();
    clock = untrusted('unverified', NOW + 5, NOW + 9);
    expect(await raise(line.line_id)).toMatchObject({ kind: 'ok' });
    expect(records()).toEqual([['e-1', NOW + 5, NOW + HOUR, expect.any(Number), 'unverified', 7]]);
  });

  it('takes no more units of a product that was stopped', async () => {
    const line = await added();
    db.run('UPDATE products SET active = 0');
    expect(await raise(line.line_id)).toEqual(refused('wrong_owner'));
    expect(await lines()).toEqual([[1, 2000]]);
  });

  it('undoes a removal beside a line at another price, never beside one at the same price', async () => {
    const line = await added();
    replaceList({ amount: '25.0000', event: 'e-2' });
    const second = await added();
    const target = key();
    await cart.linesRemove({
      cart_id: cartId,
      line_id: line.line_id,
      version: 1,
      idempotency_key: target,
    });
    expect(
      await cart.undoLast({ cart_id: cartId, target_action_id: target, idempotency_key: key() }),
    ).toMatchObject({ kind: 'ok', effect: 'restored' });
    expect(records()).toHaveLength(2);
    db.run('UPDATE cart_lines SET unit_price_minor = 2000 WHERE line_id = ?', [second.line_id]);
    const again = key();
    const removed = await cart.linesRemove({
      cart_id: cartId,
      line_id: line.line_id,
      version: 3,
      idempotency_key: again,
    });
    expect(removed).toEqual({ kind: 'ok' });
    expect(
      await cart.undoLast({ cart_id: cartId, target_action_id: again, idempotency_key: key() }),
    ).toEqual(refused('undo_not_available'));
  });
});

describe('the handed-off sale', () => {
  const frozenLines = (): { pricing?: unknown }[] =>
    (
      JSON.parse(String(db.exec('SELECT handoff_envelope_json FROM carts')[0]?.values[0]?.[0])) as {
        lines: { pricing?: unknown }[];
      }
    ).lines;

  it('freezes what each line from the list was priced from (spec 043 §9.1)', async () => {
    await added();
    expect(await handoff()).toMatchObject({ kind: 'ok' });
    expect(frozenLines().map((l) => l.pricing)).toEqual([
      {
        sourceScope: 'store',
        priceEventId: 'e-1',
        priceKind: 'regular',
        pricingRevision: 3,
        timeBasisEpoch: 0,
        pricedAtMs: NOW,
        pricedAtUpperMs: NOW,
        stale: false,
        clockState: 'anchored',
        untrustedEpisode: null,
      },
    ]);
  });

  it('adds nothing to a line priced from the catalogue', async () => {
    setAuthority('legacy');
    await added();
    expect(await handoff()).toMatchObject({ kind: 'ok' });
    expect(frozenLines().map((l) => 'pricing' in l)).toEqual([false]);
  });
});

describe('a price that is withdrawn while the sale is open', () => {
  it('marks the line at the next scan and in the snapshot, and stops the payment until it is removed', async () => {
    const line = await added();
    replaceList({ id: B });
    expect(await added(B)).toMatchObject({ unsellable_line_ids: [line.line_id] });
    expect((await snapshot()).lines.map((l) => l.unsellable)).toEqual([true, undefined]);
    expect(await handoff()).toEqual(refused('line_unsellable'));
    await cart.linesRemove({
      cart_id: cartId,
      line_id: line.line_id,
      version: 1,
      idempotency_key: key(),
    });
    expect(await added(B)).not.toHaveProperty('unsellable_line_ids');
    expect(await handoff()).toMatchObject({ kind: 'ok' });
    // Paid or being paid: the sale keeps its prices whatever the list says now.
    replaceList();
    expect((await snapshot()).lines.map((l) => l.unsellable)).toEqual([undefined]);
  });

  it('stops the payment, and blames no line, while no price can be told', async () => {
    await added();
    ready = false;
    expect((await snapshot()).lines[0]).not.toHaveProperty('unsellable');
    expect(await handoff()).toEqual(refused('pricing_out_of_date'));
  });
});

describe('raising a quantity while it waits for a check', () => {
  let line: string;
  let release: () => void = () => undefined;

  beforeEach(async () => {
    line = (await added()).line_id;
    setState({ offline_mode: 'online_only' });
    clock = anchored(NOW + HOUR);
    check = () =>
      new Promise((resolve) => {
        release = () => {
          setState({ last_check_ms: NOW + HOUR });
          resolve();
        };
      });
  });

  it('applies once the check has passed', async () => {
    const raised = raise(line);
    release();
    expect(await raised).toEqual({ kind: 'ok', version: 2 });
    expect(records()).toEqual([['e-1', NOW + HOUR, NOW + HOUR, 0, 'anchored', null]]);
  });

  it('refuses when the check does not pass', async () => {
    check = () => Promise.resolve();
    expect(await raise(line)).toEqual(refused('pricing_out_of_date'));
  });

  it('refuses when the cashier signed out meanwhile', async () => {
    const raised = raise(line);
    session = null;
    release();
    expect(await raised).toEqual(refused('no_session'));
  });

  it('holds the payment and the park of the sale until the unit is on it', async () => {
    const raised = raise(line);
    expect(await handoff()).toEqual(refused('stale_version'));
    expect(park.park({ cart_id: cartId, idempotency_key: key() })).toEqual(refused('not_parkable'));
    release();
    expect(await raised).toMatchObject({ kind: 'ok' });
    expect(await handoff()).toMatchObject({ kind: 'ok' });
    expect(await lines()).toEqual([[2, 2000]]);
  });

  it('holds the resume of another sale, which would close the cart a scan is waiting to fill', async () => {
    release();
    park.park({ cart_id: cartId, idempotency_key: key() });
    const parked = cartId;
    const created = await cart.create({ idempotency_key: key() });
    if (created.kind !== 'ok') throw new Error(created.reason);
    cartId = created.cart_id;
    setState({ last_check_ms: NOW });
    const waiting = add();
    const preview = park.previewResume({ cart_id: parked });
    if (preview.kind !== 'preview') throw new Error(preview.kind);
    expect(
      park.resume({
        cart_id: parked,
        accept_changes: true,
        diff_token: preview.diff_token,
        current_cart: 'keep',
        idempotency_key: key(),
      }),
    ).toEqual(refused('not_parkable'));
    release();
    expect(await waiting).toMatchObject({ kind: 'ok' });
  });

  it('holds the payment of a sale with a line the cashier has not seen', async () => {
    price({ id: B });
    const seen = (await snapshot()).lines.map((l) => ({ line_id: l.line_id, version: l.version }));
    const waiting = add(B);
    release();
    await waiting;
    expect(
      await cart.handoff({ cart_id: cartId, per_line_versions: seen, idempotency_key: key() }),
    ).toEqual(refused('stale_version'));
    expect(await handoff()).toMatchObject({ kind: 'ok' });
  });

  it('does not hold the payment after a check that failed', async () => {
    check = () => Promise.reject(new Error('offline'));
    await expect(raise(line)).rejects.toThrow('offline');
    expect(await handoff()).toMatchObject({ kind: 'ok' });
  });

  it('refuses when the sale was closed meanwhile', async () => {
    const raised = raise(line);
    db.run("UPDATE carts SET state = 'cancelled'");
    release();
    expect(await raised).toMatchObject({ kind: 'refused' });
  });

  it('applies the same press once when it was sent twice', async () => {
    const same = key();
    const both = [raise(line, 1, same)];
    const first = release;
    both.push(raise(line, 1, same));
    release();
    first();
    for (const res of await Promise.all(both)) expect(res).toMatchObject({ kind: 'ok' });
    expect(await lines()).toEqual([[2, 2000]]);
  });
});

describe('a change of authority while the sale is open', () => {
  it('to pricing: the catalogue line stays, takes no more units, and a scan starts a new line', async () => {
    setAuthority('legacy');
    const line = await added();
    expect(line.unit_price_minor).toBe(1500);
    expect(records()).toEqual([]);
    setAuthority('pricing');
    expect(await raise(line.line_id)).toEqual(refused('price_changed'));
    expect(await added()).toMatchObject({ unit_price_minor: 2000, merged: false });
    expect(await handoff()).toMatchObject({ kind: 'ok' });
  });

  it('back to legacy: the same the other way round, and nothing asks about the list', async () => {
    const line = await added();
    setAuthority('legacy');
    ready = false;
    expect(await raise(line.line_id)).toEqual(refused('price_changed'));
    expect(await added()).toMatchObject({ unit_price_minor: 1500, merged: false });
    expect(await added()).toMatchObject({ merged: true });
    expect(await handoff()).toMatchObject({ kind: 'ok' });
  });

  it('under legacy a scan still joins its line whatever the catalogue price became', async () => {
    setAuthority(null);
    const line = await added();
    db.run('UPDATE products SET price_minor = 1800');
    expect(await added()).toMatchObject({ line_id: line.line_id, merged: true });
    expect(await raise(line.line_id, 2)).toEqual({ kind: 'ok', version: 3 });
    expect(await lines()).toEqual([[3, 1500]]);
  });
});

describe('a sale kept for later', () => {
  it('goes on after a restart without a connection, at the prices it had', async () => {
    const line = await added();
    open();
    clock = untrusted('unverified', NOW, NOW + HOUR);
    expect(await raise(line.line_id)).toMatchObject({ kind: 'ok' });
    expect(await handoff()).toMatchObject({ kind: 'ok' });
  });

  const resume = (accept_changes: boolean) => {
    const preview = park.previewResume({ cart_id: cartId });
    if (preview.kind !== 'preview') return preview;
    const { diff_token } = preview;
    const resumed = park.resume({
      cart_id: cartId,
      accept_changes,
      diff_token,
      current_cart: 'keep',
      idempotency_key: key(),
    });
    return { preview, resumed };
  };

  it('is resumed at the prices in effect, without the items that have none', async () => {
    price({ id: B });
    await added();
    await added(B);
    expect(park.park({ cart_id: cartId, idempotency_key: key() })).toEqual({
      kind: 'parked',
    });
    replaceList({ amount: '25.0000', event: 'e-2' });
    clock = anchored(NOW + HOUR);
    const res = resume(true);
    expect(res).toMatchObject({
      preview: { changes: [{ new_unit_minor: 2500 }], unavailable: [{ display_name: 'صنف ب' }] },
      resumed: { kind: 'resumed' },
    });
    expect(await lines()).toEqual([[1, 2500]]);
    expect(records()).toContainEqual(['e-2', NOW + HOUR, NOW + HOUR, 0, 'anchored', null]);
  });

  it('prices a whole sale with one look at the clock', async () => {
    price({ id: B });
    await added();
    await added(B);
    looks = 0;
    await snapshot();
    expect(looks).toBeLessThanOrEqual(1);
    park.park({ cart_id: cartId, idempotency_key: key() });
    looks = 0;
    expect(park.previewResume({ cart_id: cartId })).toMatchObject({ kind: 'preview' });
    expect(looks).toBe(1);
  });

  it('waits, and loses no item, while no price can be told', async () => {
    await added();
    park.park({ cart_id: cartId, idempotency_key: key() });
    ready = false;
    expect(resume(true)).toEqual(refused('catalogue_unavailable'));
    ready = true;
    expect(resume(false)).toMatchObject({ resumed: { kind: 'resumed' } });
  });

  it('forgets the list when it is resumed under legacy', async () => {
    await added();
    park.park({ cart_id: cartId, idempotency_key: key() });
    setAuthority('legacy');
    expect(resume(true)).toMatchObject({ resumed: { kind: 'resumed' } });
    expect(await lines()).toEqual([[1, 1500]]);
    expect(records()).toEqual([]);
    expect(nn(await added()).merged).toBe(true);
  });
});
