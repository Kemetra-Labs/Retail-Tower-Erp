import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, vi } from 'vitest';

import {
  createCashierAdmissionClient,
  type CashierAdmissionClient,
} from '../../../../src/main/operator/cashier-admission-client.js';

import { cashierAdmissionsContract, contractErrors } from './__helpers__/openapi-schema.js';

/**
 * RT-113 P2 — the device-authenticated cashier-admissions client
 * (Backend-Core contract `pos-cashier-admissions.openapi.yaml`, BC1 #696 /
 * BC2 #697). Every call carries the paired terminal's device token as
 * `Authorization: Bearer <device_token>` and nothing else; request bodies and
 * the fixtures below are validated against the pinned contract.
 */

const BASE = 'https://api.example.test';
const DEVICE_TOKEN = 'device-token-SECRET-abc123';
const USER_ID = '0192f6a0-1b2c-7d3e-8f40-123456789abc';
const ADMISSION_ID = '0192f6a0-aaaa-7bbb-8ccc-000000000001';
const KEY = 'pos-cashier-adm-1f0e3c1e-61a4-4c84-a3b1-9d0b2c7c8e11';
/** RT-219 — an opaque `admission_generation` (contract `AdmissionGeneration`). */
const GENERATION = '1759572000.123456';

const ADMITTED = {
  kind: 'admitted',
  admission_id: ADMISSION_ID,
  offline_grace_seconds: 86_400,
  admission_ttl_seconds: 43_200,
  server_time: '2026-10-04T10:00:00.000Z',
  display_name: 'Mona',
  admission_generation: GENERATION,
} as const;

interface Recorded {
  url: string;
  init: RequestInit;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorBody(code: string): unknown {
  return { error: { code, message: 'generic', request_id: 'req-1' } };
}

/** RT-1622 — the 1.3.0-draft `refused` 403 that names the end of this device's own admission. */
const REVOKED_403 = {
  error: {
    code: 'refused',
    message: 'generic',
    request_id: 'req-1',
    admission_ended: 'authorization_revoked',
  },
};

function makeClient(
  respond: (url: string) => Response | Promise<Response>,
  opts: { token?: string | null; tokenThrows?: boolean } = {},
): { client: CashierAdmissionClient; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    return Promise.resolve(respond(url));
  });
  const client = createCashierAdmissionClient({
    baseUrl: `${BASE}/`,
    fetch: fetchImpl,
    getDeviceToken: () => {
      if (opts.tokenThrows === true) throw new Error('secret store unavailable');
      return Promise.resolve(opts.token === undefined ? DEVICE_TOKEN : opts.token);
    },
  });
  return { client, calls };
}

/** Header names lower-cased (happy-dom's `Headers` keeps the original case). */
function headersOf(rec: Recorded): Record<string, string> {
  return Object.fromEntries(
    Object.entries((rec.init.headers ?? {}) as Record<string, string>).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
}

const ONLINE_REQ = {
  mode: 'online' as const,
  user_id: USER_ID,
  takeover: false,
  idempotency_key: KEY,
};

/** The RT-217 pinned snapshot of the same contract (`npm run contracts:repin`). */
const PINNED_YAML = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/backend-core/openapi/pos-cashier-admissions.openapi.yaml',
);

describe('contract fixtures', () => {
  it('validates against the vendored Backend-Core contract of record (1.3.0-draft, RT-1619)', () => {
    expect(cashierAdmissionsContract.info.version).toBe('1.3.0-draft');
    expect(Object.keys(cashierAdmissionsContract.paths).sort()).toEqual([
      '/api/pos/v1/cashier-admissions',
      '/api/pos/v1/cashier-admissions/roster',
      '/api/pos/v1/cashier-admissions/{admission_id}/end',
    ]);
  });

  it('the fixtures used here are valid against the pinned contract', () => {
    expect(contractErrors('PosCashierAdmissionResponse', ADMITTED)).toEqual([]);
    expect(contractErrors('PosCashierAdmissionResponse', { kind: 'active_elsewhere' })).toEqual([]);
    expect(contractErrors('RefusedError', errorBody('refused'))).toEqual([]);
    expect(contractErrors('RefusedError', REVOKED_403)).toEqual([]);
    expect(contractErrors('PosCashierAdmissionEnded', { kind: 'ended' })).toEqual([]);
    expect(contractErrors('PosCashierAdmissionOnlineRequest', ONLINE_REQ)).toEqual([]);
    expect(
      contractErrors('PosCashierAdmissionEndRequest', { admission_generation: GENERATION }),
    ).toEqual([]);
  });

  it('RT-219: the JSON fixture is the same contract version as the RT-217 pinned YAML', () => {
    const pinned = readFileSync(PINNED_YAML, 'utf8');
    const version = /^\s+version:\s*"([^"]+)"/m.exec(pinned)?.[1];
    expect(version).toBe(cashierAdmissionsContract.info.version);
  });

  it('RT-219: admitted requires admission_generation in the pinned contract', () => {
    const withoutGeneration = { ...ADMITTED, admission_generation: undefined };
    expect(contractErrors('PosCashierAdmissionAdmitted', withoutGeneration)).not.toEqual([]);
  });
});

describe('admit — request', () => {
  it('POSTs the online body to /api/pos/v1/cashier-admissions with the device bearer only', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, ADMITTED));
    await client.admit(ONLINE_REQ);

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${BASE}/api/pos/v1/cashier-admissions`);
    expect(call?.init.method).toBe('POST');
    const headers = headersOf(call ?? { url: '', init: {} });
    expect(headers['authorization']).toBe(`Bearer ${DEVICE_TOKEN}`);
    expect(headers['content-type']).toBe('application/json');
    expect(Object.keys(headers).sort()).toEqual(['authorization', 'content-type']);
    const body = JSON.parse(call?.init.body as string) as unknown;
    expect(body).toEqual(ONLINE_REQ);
    expect(contractErrors('PosCashierAdmissionRequest', body)).toEqual([]);
    // The device token never travels in the body.
    expect(call?.init.body as string).not.toContain(DEVICE_TOKEN);
  });

  it('review F8: sends nothing and answers no_token (not device_unauthorized) when no device token is held', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, ADMITTED), { token: null });
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'no_token' });
    expect(calls).toHaveLength(0);
  });
});

describe('admit — outcome mapping', () => {
  it('200 admitted → admitted, allowlisted fields only', async () => {
    const { client } = makeClient(() => jsonResponse(200, { ...ADMITTED, extra: 'x' }));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual(ADMITTED);
  });

  it('200 active_elsewhere → active_elsewhere', async () => {
    const { client } = makeClient(() => jsonResponse(200, { kind: 'active_elsewhere' }));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'active_elsewhere' });
  });

  it.each([
    [403, errorBody('refused'), 'refused'],
    [401, errorBody('unauthorized'), 'device_unauthorized'],
    [409, errorBody('idempotency_key_conflict'), 'idempotency_conflict'],
    [429, errorBody('rate_limited'), 'rate_limited'],
    [400, errorBody('validation_error'), 'rejected'],
    [404, errorBody('not_found'), 'rejected'],
    [500, errorBody('internal'), 'unavailable'],
    [503, 'not json', 'unavailable'],
  ])('HTTP %i → %s', async (status, body, kind) => {
    const { client } = makeClient(() => jsonResponse(status, body));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind });
  });

  it('a transport failure → no_connection', async () => {
    const { client } = makeClient(() => Promise.reject(new TypeError('fetch failed')));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'no_connection' });
  });

  it.each([
    ['unknown kind', { kind: 'granted' }],
    ['missing ttl', { ...ADMITTED, admission_ttl_seconds: undefined }],
    ['ttl below 1', { ...ADMITTED, admission_ttl_seconds: 0 }],
    ['fractional ttl', { ...ADMITTED, admission_ttl_seconds: 1.5 }],
    ['negative grace', { ...ADMITTED, offline_grace_seconds: -1 }],
    ['empty admission id', { ...ADMITTED, admission_id: '' }],
    ['non-uuid admission id (review F9)', { ...ADMITTED, admission_id: 'not-a-uuid' }],
    ['non-string display name', { ...ADMITTED, display_name: 7 }],
    ['non-string server time', { ...ADMITTED, server_time: null }],
    ['array body', [ADMITTED]],
    // RT-219: `admission_generation` is required (`AdmissionGeneration`: 1–64 of \x21-\x7E).
    ['missing generation', { ...ADMITTED, admission_generation: undefined }],
    ['null generation', { ...ADMITTED, admission_generation: null }],
    ['numeric generation', { ...ADMITTED, admission_generation: 7 }],
    ['empty generation', { ...ADMITTED, admission_generation: '' }],
    ['65-character generation', { ...ADMITTED, admission_generation: 'g'.repeat(65) }],
    ['generation with a space', { ...ADMITTED, admission_generation: 'gen 1' }],
    ['generation with a control character', { ...ADMITTED, admission_generation: 'gen\n1' }],
    ['generation with non-ASCII', { ...ADMITTED, admission_generation: 'génération' }],
  ])('a malformed 200 (%s) → rejected', async (_label, body) => {
    const { client } = makeClient(() => jsonResponse(200, body));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'rejected' });
  });

  it.each([
    ['one character', '!'],
    ['64 characters', `${'~'.repeat(63)}x`],
    ['the replayed pre-deploy value', '0'],
  ])('RT-219: a contract-valid generation (%s) is kept verbatim', async (_label, generation) => {
    const body = { ...ADMITTED, admission_generation: generation };
    expect(contractErrors('PosCashierAdmissionAdmitted', body)).toEqual([]);
    const { client } = makeClient(() => jsonResponse(200, body));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual(body);
  });

  it('RT-219: the parser rejects exactly what the contract rejects', () => {
    for (const generation of ['', ' ', 'a b', 'g'.repeat(65), 'é', '\u007f']) {
      expect(
        contractErrors('PosCashierAdmissionAdmitted', {
          ...ADMITTED,
          admission_generation: generation,
        }),
      ).not.toEqual([]);
    }
  });

  it('a 200 that is not JSON → rejected', async () => {
    const { client } = makeClient(() => new Response('<html>', { status: 200 }));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'rejected' });
  });
});

const OFFLINE_AT = '2026-10-04T09:00:00.000Z';
const RECONCILE_REQ = {
  mode: 'reconcile_offline' as const,
  user_id: USER_ID,
  offline_admitted_at: OFFLINE_AT,
  idempotency_key: KEY,
};

describe('RT-1622: the 403 admission_ended reason (contract 1.3.0-draft)', () => {
  it('the pinned contract rejects an admission_ended outside the closed set', () => {
    const other = { error: { ...REVOKED_403.error, admission_ended: 'suspended' } };
    expect(contractErrors('RefusedError', other)).not.toEqual([]);
  });

  it.each([
    ['admit', (c: CashierAdmissionClient) => c.admit(ONLINE_REQ)],
    ['reconcile', (c: CashierAdmissionClient) => c.reconcile(RECONCILE_REQ)],
  ] as const)(
    '%s: a 403 with authorization_revoked → refused with the reason',
    async (_n, call) => {
      const { client } = makeClient(() => jsonResponse(403, REVOKED_403));
      await expect(call(client)).resolves.toEqual({
        kind: 'refused',
        admissionEnded: 'authorization_revoked',
      });
    },
  );

  it('a 403 without the reason → plain refused (no admissionEnded key)', async () => {
    const { client } = makeClient(() => jsonResponse(403, errorBody('refused')));
    const result = await client.admit(ONLINE_REQ);
    expect(result).toEqual({ kind: 'refused' });
    expect(Object.keys(result)).toEqual(['kind']);
  });

  it.each([
    ['an unknown reason', { error: { ...REVOKED_403.error, admission_ended: 'suspended' } }],
    ['a non-string reason', { error: { ...REVOKED_403.error, admission_ended: true } }],
    [
      'a reason outside error',
      { ...(errorBody('refused') as object), admission_ended: 'authorization_revoked' },
    ],
    ['another error code', { error: { ...REVOKED_403.error, code: 'forbidden' } }],
    ['error that is not an object', { error: 'authorization_revoked' }],
    ['an array body', [REVOKED_403]],
    ['a null body', null],
  ])('fails closed on %s → plain refused', async (_n, body) => {
    const { client } = makeClient(() => jsonResponse(403, body));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'refused' });
  });

  it('a 403 whose body is not JSON → plain refused', async () => {
    const { client } = makeClient(() => new Response('<html>forbidden</html>', { status: 403 }));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'refused' });
  });

  it('the reason is read only on a 403: a 409 carrying it stays idempotency_conflict', async () => {
    const { client } = makeClient(() => jsonResponse(409, REVOKED_403));
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'idempotency_conflict' });
  });
});

describe('reconcile (RT-1312 F17, RT-113 P4)', () => {
  it('POSTs the strict reconcile_offline body (no takeover) to the admissions path with the device bearer only', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, ADMITTED));
    await client.reconcile(RECONCILE_REQ);

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(`${BASE}/api/pos/v1/cashier-admissions`);
    expect(call?.init.method).toBe('POST');
    const headers = headersOf(call ?? { url: '', init: {} });
    expect(Object.keys(headers).sort()).toEqual(['authorization', 'content-type']);
    expect(headers['authorization']).toBe(`Bearer ${DEVICE_TOKEN}`);
    const body = JSON.parse(call?.init.body as string) as Record<string, unknown>;
    expect(body).toEqual(RECONCILE_REQ);
    expect('takeover' in body).toBe(false);
    expect(contractErrors('PosCashierAdmissionReconcileRequest', body)).toEqual([]);
    expect(contractErrors('PosCashierAdmissionRequest', body)).toEqual([]);
  });

  it('a body with a takeover is not the contract (the server would answer 400), so the client never sends one', () => {
    expect(
      contractErrors('PosCashierAdmissionReconcileRequest', { ...RECONCILE_REQ, takeover: false }),
    ).not.toEqual([]);
  });

  it('no token held: sends nothing and answers no_token', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, ADMITTED), { token: null });
    await expect(client.reconcile(RECONCILE_REQ)).resolves.toEqual({ kind: 'no_token' });
    expect(calls).toHaveLength(0);
  });

  it('200 admitted → admitted; 200 active_elsewhere → active_elsewhere', async () => {
    const a = makeClient(() => jsonResponse(200, ADMITTED));
    await expect(a.client.reconcile(RECONCILE_REQ)).resolves.toEqual(ADMITTED);
    const b = makeClient(() => jsonResponse(200, { kind: 'active_elsewhere' }));
    await expect(b.client.reconcile(RECONCILE_REQ)).resolves.toEqual({ kind: 'active_elsewhere' });
  });

  it.each([
    [403, errorBody('refused'), 'refused'],
    [401, errorBody('unauthorized'), 'device_unauthorized'],
    [409, errorBody('idempotency_key_conflict'), 'idempotency_conflict'],
    [400, errorBody('validation_error'), 'rejected'],
    [500, errorBody('internal'), 'unavailable'],
  ])('HTTP %i → %s', async (status, body, kind) => {
    const { client } = makeClient(() => jsonResponse(status, body));
    await expect(client.reconcile(RECONCILE_REQ)).resolves.toEqual({ kind });
  });

  it('a malformed 200 → rejected; a transport failure → no_connection', async () => {
    const a = makeClient(() => jsonResponse(200, { ...ADMITTED, admission_generation: undefined }));
    await expect(a.client.reconcile(RECONCILE_REQ)).resolves.toEqual({ kind: 'rejected' });
    const b = makeClient(() => Promise.reject(new TypeError('fetch failed')));
    await expect(b.client.reconcile(RECONCILE_REQ)).resolves.toEqual({ kind: 'no_connection' });
  });
});

describe('end', () => {
  it('RT-219: POSTs to …/{admission_id}/end with the device bearer and the echoed generation', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, { kind: 'ended' }));
    await expect(client.end(ADMISSION_ID, GENERATION)).resolves.toEqual({ kind: 'ended' });
    expect(calls[0]?.url).toBe(`${BASE}/api/pos/v1/cashier-admissions/${ADMISSION_ID}/end`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(headersOf(calls[0] ?? { url: '', init: {} })).toEqual({
      authorization: `Bearer ${DEVICE_TOKEN}`,
      'content-type': 'application/json',
    });
    const body = JSON.parse(calls[0]?.init.body as string) as unknown;
    expect(body).toEqual({ admission_generation: GENERATION });
    expect(contractErrors('PosCashierAdmissionEndRequest', body)).toEqual([]);
    expect(calls[0]?.init.body as string).not.toContain(DEVICE_TOKEN);
  });

  it('RT-219: echoes exactly the generation it is given, unchanged', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, { kind: 'ended' }));
    await client.end(ADMISSION_ID, 'first');
    await client.end(ADMISSION_ID, 'second~!');
    expect(calls.map((c) => JSON.parse(c.init.body as string) as unknown)).toEqual([
      { admission_generation: 'first' },
      { admission_generation: 'second~!' },
    ]);
  });

  it('encodes the admission id into the path', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, { kind: 'ended' }));
    await client.end('a/b?c', GENERATION);
    expect(calls[0]?.url).toBe(`${BASE}/api/pos/v1/cashier-admissions/a%2Fb%3Fc/end`);
  });

  it.each([
    [401, 'device_unauthorized'],
    // RT-220: any other 4xx is a definite refusal of the request.
    [400, 'rejected'],
    [404, 'rejected'],
    [408, 'rejected'],
    [409, 'rejected'],
    [429, 'rejected'],
    // RT-220: a 5xx says nothing about whether the server applied the `end`.
    [500, 'unavailable'],
    [502, 'unavailable'],
    [503, 'unavailable'],
    [504, 'unavailable'],
  ])('HTTP %i → %s', async (status, kind) => {
    const { client } = makeClient(() => jsonResponse(status, errorBody('x')));
    await expect(client.end(ADMISSION_ID, GENERATION)).resolves.toEqual({ kind });
  });

  it('a transport failure → no_connection; no token → no_token', async () => {
    const down = makeClient(() => Promise.reject(new Error('ECONNREFUSED')));
    await expect(down.client.end(ADMISSION_ID, GENERATION)).resolves.toEqual({
      kind: 'no_connection',
    });
    const noToken = makeClient(() => jsonResponse(200, { kind: 'ended' }), { token: '' });
    await expect(noToken.client.end(ADMISSION_ID, GENERATION)).resolves.toEqual({
      kind: 'no_token',
    });
    expect(noToken.calls).toHaveLength(0);
  });
});

describe('review F8: a missing or unreadable device token', () => {
  it('a token read that throws resolves no_token on every call and never throws', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, ADMITTED), { tokenThrows: true });
    await expect(client.admit(ONLINE_REQ)).resolves.toEqual({ kind: 'no_token' });
    await expect(client.end(ADMISSION_ID, GENERATION)).resolves.toEqual({ kind: 'no_token' });
    await expect(client.listRoster()).resolves.toEqual({ kind: 'no_token' });
    expect(calls).toHaveLength(0);
  });

  it('no token held: the roster resolves no_token without a request', async () => {
    const { client, calls } = makeClient(() => jsonResponse(200, { cashiers: [] }), {
      token: null,
    });
    await expect(client.listRoster()).resolves.toEqual({ kind: 'no_token' });
    expect(calls).toHaveLength(0);
  });
});

describe('listRoster', () => {
  const ROSTER = {
    cashiers: [
      { user_id: USER_ID, operator_id: 'user_clerk_1', display_name: 'Mona' },
      {
        user_id: '0192f6a0-1b2c-7d3e-8f40-123456789abd',
        operator_id: 'user_clerk_2',
        display_name: 'Karim',
      },
    ],
    // RT-1138 (1.2.0-draft): required by the contract; the POS client does not read it yet.
    suspended_cashiers: [] as unknown[],
  };

  it('GETs /api/pos/v1/cashier-admissions/roster with the device bearer and no query', async () => {
    expect(contractErrors('PosCashierRosterResponse', ROSTER)).toEqual([]);
    const { client, calls } = makeClient(() => jsonResponse(200, ROSTER));
    await expect(client.listRoster()).resolves.toEqual({
      kind: 'roster',
      cashiers: ROSTER.cashiers,
    });
    expect(calls[0]?.url).toBe(`${BASE}/api/pos/v1/cashier-admissions/roster`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(headersOf(calls[0] ?? { url: '', init: {} })).toEqual({
      authorization: `Bearer ${DEVICE_TOKEN}`,
    });
  });

  it('strips fields outside the minimum-disclosure allowlist', async () => {
    const { client } = makeClient(() =>
      jsonResponse(200, {
        cashiers: [{ ...ROSTER.cashiers[0], email: 'x@y.z', pin_hash: 'h' }],
      }),
    );
    await expect(client.listRoster()).resolves.toEqual({
      kind: 'roster',
      cashiers: [ROSTER.cashiers[0]],
    });
  });

  it.each([
    ['no cashiers array', {}],
    ['entry missing operator_id', { cashiers: [{ user_id: USER_ID, display_name: 'M' }] }],
    ['entry with empty operator_id', { cashiers: [{ ...ROSTER.cashiers[0], operator_id: '' }] }],
    ['entry missing user_id', { cashiers: [{ operator_id: 'u', display_name: 'M' }] }],
    ['non-object entry', { cashiers: ['x'] }],
  ])('a malformed roster (%s) → rejected', async (_label, body) => {
    const { client } = makeClient(() => jsonResponse(200, body));
    await expect(client.listRoster()).resolves.toEqual({ kind: 'rejected' });
  });

  it.each([
    [401, 'device_unauthorized'],
    [403, 'rejected'],
    [502, 'unavailable'],
  ])('HTTP %i → %s', async (status, kind) => {
    const { client } = makeClient(() => jsonResponse(status, errorBody('x')));
    await expect(client.listRoster()).resolves.toEqual({ kind });
  });

  it('a transport failure → no_connection', async () => {
    const { client } = makeClient(() => Promise.reject(new Error('offline')));
    await expect(client.listRoster()).resolves.toEqual({ kind: 'no_connection' });
  });
});

describe('Clerk-gated operator routes are never requested', () => {
  it('admit, end and listRoster only reach /api/pos/v1/cashier-admissions*', async () => {
    const { client, calls } = makeClient((url) =>
      url.endsWith('/roster')
        ? jsonResponse(200, { cashiers: [] })
        : url.endsWith('/end')
          ? jsonResponse(200, { kind: 'ended' })
          : jsonResponse(200, ADMITTED),
    );
    await client.admit(ONLINE_REQ);
    await client.end(ADMISSION_ID, GENERATION);
    await client.listRoster();
    expect(calls).toHaveLength(3);
    for (const c of calls) {
      expect(c.url.startsWith(`${BASE}/api/pos/v1/cashier-admissions`)).toBe(true);
      expect(c.url).not.toContain('/operators/');
    }
  });
});
