/**
 * RT-1836 — the `posCaptureLostDemand` client: one POST to `/api/pos/v1/catalog/lost-demand` with the
 * operator envelope, `Idempotency-Key` = `client_event_id`, and the contract body (exactly one subject).
 *
 * Status table: 2xx → accepted; 401 / 403 → unauthorized; 429 `daily_cap_reached` → refused for good,
 * any other 429 → retry; 404 / 408 / 425 / 5xx → retry; any other 4xx → refused; no answer → unreachable.
 */
import { describe, expect, it, vi } from 'vitest';

import { createLostDemandClient, lostDemandBody, lostDemandKindOf } from '../event-client.js';
import type { PendingLostDemand } from '../event-store.js';

const KEY = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const CASHIER = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-0000000000f1';

const EVENT: PendingLostDemand = {
  client_event_id: KEY,
  reason: 'out_of_stock',
  subject: { item_kind: 'product', product_id: PRODUCT },
  quantity: 3,
  business_day: '2026-12-15',
  captured_at: '2026-12-15T10:00:00.000Z',
  attempts: 0,
  cashier_user_id: null,
};

function fetchAnswering(status: number, body: unknown = {}) {
  return vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

function clientWith(fetch: ReturnType<typeof vi.fn>) {
  return createLostDemandClient({ baseUrl: 'https://api.test/', fetch: fetch as never });
}

describe('RT-1836 — lost demand client', () => {
  it('posts the contract request: path, bearer, idempotency key = event id, contract body', async () => {
    const fetch = fetchAnswering(201);
    await clientWith(fetch).send({ event: EVENT, token: 'env-1', path: 'envelope' });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.test/api/pos/v1/catalog/lost-demand');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'Idempotency-Key': KEY,
      Authorization: 'Bearer env-1',
    });
    // No tenant / store / terminal / operator field: the principal supplies them.
    expect(JSON.parse(init.body as string)).toEqual({
      client_event_id: KEY,
      reason: 'out_of_stock',
      item_kind: 'product',
      product_id: PRODUCT,
      quantity_requested: 3,
      business_day: '2026-12-15',
      captured_at: '2026-12-15T10:00:00.000Z',
      source: 'cashier_manual',
    });
  });

  it.each([
    [{ item_kind: 'barcode', barcode: '6221000000099' } as const, 'barcode', '6221000000099'],
    [{ item_kind: 'text', description: 'blue umbrella' } as const, 'description', 'blue umbrella'],
  ])('sends exactly one subject field for %j', (subject, field, value) => {
    const body = lostDemandBody({ ...EVENT, subject });
    expect(body['item_kind']).toBe(subject.item_kind);
    expect(body[field]).toBe(value);
    const subjects = ['product_id', 'barcode', 'description'].filter((k) => k in body);
    expect(subjects).toEqual([field]);
  });

  it('RT-1845: on the device path sends the device token and the recording cashier as operator_user_id', async () => {
    const fetch = fetchAnswering(201);
    const event = { ...EVENT, cashier_user_id: CASHIER };
    await clientWith(fetch).send({ event, token: 'device-1', path: 'device' });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer device-1');
    expect(JSON.parse(init.body as string)).toMatchObject({
      client_event_id: KEY,
      operator_user_id: CASHIER,
    });
    // The envelope path never sends the claim, even for a row that carries a cashier.
    expect(lostDemandBody(event, 'envelope')).not.toHaveProperty('operator_user_id');
    expect(lostDemandBody(EVENT, 'device')).not.toHaveProperty('operator_user_id');
  });

  it.each([
    [403, { error: { code: 'refused', message: 'x' } }, 'refused'],
    [403, { error: { code: 'forbidden', message: 'edge' } }, 'retry'],
    [403, {}, 'retry'],
    [401, {}, 'unauthorized'],
    [201, {}, 'accepted'],
    [503, {}, 'retry'],
  ])('RT-1845: on the device path maps %i %j to %s', async (status, body, kind) => {
    const outcome = await clientWith(fetchAnswering(status, body)).send({
      event: { ...EVENT, cashier_user_id: CASHIER },
      token: 'device-1',
      path: 'device',
    });
    expect(outcome).toEqual({ kind, status });
  });

  it('sends nothing without an envelope', async () => {
    const fetch = fetchAnswering(201);
    expect(await clientWith(fetch).send({ event: EVENT, token: '', path: 'envelope' })).toEqual({
      kind: 'unreachable',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [200, 'accepted'],
    [201, 'accepted'],
    [400, 'refused'],
    [409, 'refused'],
    [422, 'refused'],
    [401, 'unauthorized'],
    [403, 'unauthorized'],
    [404, 'retry'],
    [408, 'retry'],
    [425, 'retry'],
    [500, 'retry'],
    [503, 'retry'],
  ])('maps %i to %s', async (status, kind) => {
    const outcome = await clientWith(fetchAnswering(status)).send({
      event: EVENT,
      token: 'e',
      path: 'envelope',
    });
    expect(outcome).toEqual({ kind, status });
  });

  it('refuses a 429 daily_cap_reached for good, and retries any other 429', async () => {
    const cap = { error: { code: 'daily_cap_reached', message: 'cap' } };
    const limited = { error: { code: 'rate_limited', message: 'slow down' } };
    expect(
      await clientWith(fetchAnswering(429, cap)).send({
        event: EVENT,
        token: 'e',
        path: 'envelope',
      }),
    ).toEqual({ kind: 'refused', status: 429 });
    expect(
      await clientWith(fetchAnswering(429, limited)).send({
        event: EVENT,
        token: 'e',
        path: 'envelope',
      }),
    ).toEqual({ kind: 'retry', status: 429 });
    expect(lostDemandKindOf(429, undefined)).toBe('retry');
    expect(lostDemandKindOf(429, 'daily_cap_reached')).toBe('retry');
  });

  it('reports a network fault as unreachable and never throws', async () => {
    const fetch = vi.fn(() => Promise.reject(new Error('offline')));
    expect(await clientWith(fetch).send({ event: EVENT, token: 'e', path: 'envelope' })).toEqual({
      kind: 'unreachable',
    });
  });

  it('does not read an oversized answer (bounded body); a 429 with it stays a retry', async () => {
    const huge = JSON.stringify({ error: { code: 'daily_cap_reached', pad: 'x'.repeat(70_000) } });
    const fetch = vi.fn(() => Promise.resolve(new Response(huge, { status: 429 })));
    expect(await clientWith(fetch).send({ event: EVENT, token: 'e', path: 'envelope' })).toEqual({
      kind: 'retry',
      status: 429,
    });
  });
});
