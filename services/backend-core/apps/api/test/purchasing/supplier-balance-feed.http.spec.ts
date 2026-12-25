/**
 * RTV-42 — the supplier balance feed end to end over HTTP (`erpnext-connector/supplier-balance-feed.yaml`; migration
 * 0165): the real controller behind the real `ConnectorAuthGuard` and `ConnectorEnvironmentGuard`, against Postgres
 * (Testcontainers, the NOBYPASSRLS `app_test` pool), with two tenants' connectors.
 *
 * What this proves:
 *   - one wanted reading at a time; pulling again gives the same one; asking again opens no second one;
 *   - a completed report replaces the reading whole; a failure keeps it and is named; the same report again changes
 *     nothing (200, replayed) and a different one is 409;
 *   - an expired request does not block the next one, its late report is accepted, and an older reading never replaces a
 *     newer one;
 *   - a 400 records nothing and leaves the request open; unknown documents and suppliers are not an error;
 *   - no or a wrong credential is refused, and another tenant's request is 404.
 * The idempotency interceptor is not booted here; the replay proven is the service's own.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import 'reflect-metadata';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { generateRawToken } from '@data-pulse-2/auth';
import { runWithTenantContext } from '@data-pulse-2/db';
import { newId } from '@data-pulse-2/shared';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthGuard } from '../../src/auth/auth.guard';
import { AuthTokenRepository } from '../../src/auth/auth-token.repository';
import { ConnectorAuthGuard } from '../../src/auth/connector-auth.guard';
import { SessionRepository } from '../../src/auth/session.repository';
import { GlobalExceptionFilter } from '../../src/common/exception.filter';
import { PG_POOL } from '../../src/database';
import { requestSupplierBalanceReading, supplierBalanceReadingState, type SupplierBalanceReadingState } from '../../src/erp-sync';
import { ErpnextSupplierBalanceController } from '../../src/erp-sync/erpnext-supplier-balance/erpnext-supplier-balance.controller';
import { ErpnextSupplierBalanceService } from '../../src/erp-sync/erpnext-supplier-balance/erpnext-supplier-balance.service';
import { startPgEnvOrSkip } from '../_helpers/device-module-app';
import { stopPgEnv, type PgTestEnv } from '../_helpers/postgres-container';
import { TENANT_A, TENANT_B, seedCatalogIsolationFixture } from '../catalog/__support__/isolation-harness';

const FEED = '/api/connector/v1/erpnext/supplier-balance-requests';
const ACTOR = '0a000000-0000-7000-8000-000000004221';
const CONNECTORS = [
  [TENANT_A, '0c200000-0000-7000-8000-00000000421a'],
  [TENANT_B, '0c200000-0000-7000-8000-00000000421b'],
] as const;
const INVOICE = '0190f5a4-3333-7aaa-8bbb-000000000001';
const RETURN = '0190f5a4-3333-7aaa-8bbb-000000000002';
const SUPPLIER = '0190f5a4-2222-7aaa-8bbb-000000000002';

let env: PgTestEnv | null = null;
let app: INestApplication;
let tokenA = '';
let tokenB = '';

const skipped = (): boolean => env === null;
const savedDeploymentEnv = process.env['DEPLOYMENT_ENVIRONMENT'];

beforeAll(async () => {
  process.env['DEPLOYMENT_ENVIRONMENT'] = 'pilot';
  env = await startPgEnvOrSkip('RTV-42 supplier balance feed');
  if (env === null) return;
  await seedCatalogIsolationFixture(env);
  await env.admin.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'rtv42-feed@fixture.invalid', NULL) ON CONFLICT DO NOTHING`, [ACTOR]);
  const tokens = new AuthTokenRepository(env.admin);
  const issued: string[] = [];
  for (const [tenantId, registration] of CONNECTORS) {
    await env.admin.query(
      `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
       VALUES ($1, $2, 'Balances', $3, 'pilot', $4)`,
      [registration, tenantId, `erp-${registration.slice(-4)}.example`, ACTOR],
    );
    const raw = generateRawToken();
    await tokens.issue(raw, {
      id: newId(),
      tenantId,
      userId: ACTOR,
      deviceId: null,
      scope: 'connector',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      connectorRegistrationId: registration,
    } as Parameters<AuthTokenRepository['issue']>[1]);
    issued.push(raw);
  }
  [tokenA, tokenB] = issued as [string, string];
  const moduleRef = await Test.createTestingModule({
    controllers: [ErpnextSupplierBalanceController],
    providers: [
      { provide: PG_POOL, useFactory: (): Pool => env!.app },
      ErpnextSupplierBalanceService,
      { provide: SessionRepository, useValue: new SessionRepository(env.admin) },
      { provide: AuthTokenRepository, useValue: tokens },
      AuthGuard,
      ConnectorAuthGuard,
    ],
  }).compile();
  app = moduleRef.createNestApplication({ bufferLogs: true });
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();
}, 240_000);

afterAll(async () => {
  if (savedDeploymentEnv === undefined) delete process.env['DEPLOYMENT_ENVIRONMENT'];
  else process.env['DEPLOYMENT_ENVIRONMENT'] = savedDeploymentEnv;
  if (app) await app.close();
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (skipped()) return;
  for (const t of ['documents', 'totals', 'requests']) await env!.admin.query(`DELETE FROM erpnext_supplier_balance_${t}`);
});

const inTenant = { tenantId: TENANT_A, isPlatformAdmin: false };
const ask = (): Promise<void> => runWithTenantContext(env!.app, inTenant, (c) => requestSupplierBalanceReading(c, TENANT_A, 'EGP'));
const state = (): Promise<SupplierBalanceReadingState> => runWithTenantContext(env!.app, inTenant, (c) => supplierBalanceReadingState(c));

interface Wanted {
  readonly requestRef: string;
  readonly currencyCode: string;
  readonly maxRows: number;
  readonly requestedAt: string;
  readonly expiresAt: string;
}
const http = () => request(app.getHttpServer());
async function pull(token = tokenA): Promise<Wanted[]> {
  return (await http().get(FEED).set('Authorization', `Bearer ${token}`).expect(200)).body.items as Wanted[];
}
const post = (ref: string, body: object, token = tokenA) =>
  http().post(`${FEED}/${ref}/report`).set('Authorization', `Bearer ${token}`).set('Idempotency-Key', `balance-${ref}`).send(body);

const doc = (kind: 'supplier_invoice' | 'supplier_return', id: string, name: string) => ({
  sourceSystem: 'retail-tower',
  externalId: `${kind}:${id}`,
  documentName: name,
});
const completed = (patch: object = {}) => ({
  outcome: 'completed',
  currencyCode: 'EGP',
  readAt: '2026-12-23T12:00:00.000Z',
  openDocuments: [{ ...doc('supplier_invoice', INVOICE, 'PINV-1'), outstandingAmount: '99.75' }],
  cancelledDocuments: [doc('supplier_return', RETURN, 'PINV-2')],
  suppliers: [{ supplierRef: SUPPLIER, ledgerBalance: '99.75' }],
  ...patch,
});
const failed = (failureCode: string) => ({ outcome: 'failed', failureCode, observedAt: '2026-12-23T12:00:00.000Z' });

const documents = async (): Promise<unknown[]> =>
  (
    await env!.admin.query(
      `SELECT document_name AS name, document_kind || ':' || document_id AS key, cancelled, outstanding_amount::text AS amount
         FROM erpnext_supplier_balance_documents ORDER BY document_name`,
    )
  ).rows;

/** Make every request, and so the reading, older. */
const age = (minutes: number): Promise<unknown> =>
  env!.admin.query(
    `UPDATE erpnext_supplier_balance_requests
        SET requested_at = requested_at - make_interval(mins => $1), expires_at = expires_at - make_interval(mins => $1)`,
    [minutes],
  );

describe('RTV-42 supplier balance feed', () => {
  it('offers one wanted reading until it is reported, and replaces the reading whole', async () => {
    if (skipped()) return;
    expect(await pull()).toEqual([]);
    await ask();
    await ask();
    const [wanted, ...rest] = await pull();
    expect(rest).toEqual([]);
    expect(wanted).toMatchObject({ currencyCode: 'EGP', maxRows: 10_000, includeBooks: true, openingSourceSystem: 'retail-tower' });
    expect(Date.parse(wanted!.expiresAt) - Date.parse(wanted!.requestedAt)).toBe(300_000);
    expect(await pull()).toEqual([wanted]);

    const res = await post(wanted!.requestRef, completed()).expect(201);
    expect(res.body).toEqual({ requestRef: wanted!.requestRef, outcome: 'completed', applied: true, recordedAt: expect.any(String) });
    expect(await pull()).toEqual([]);
    expect(await documents()).toEqual([
      { name: 'PINV-1', key: `supplier_invoice:${INVOICE}`, cancelled: false, amount: '99.750000000' },
      { name: 'PINV-2', key: `supplier_return:${RETURN}`, cancelled: true, amount: null },
    ]);
    expect(await state()).toEqual({ usable: true, readingAt: wanted!.requestedAt, problem: null, requestedAt: null });

    await ask();
    await post((await pull())[0]!.requestRef, completed({ openDocuments: [], cancelledDocuments: [], suppliers: [], readAt: '2026-12-23T12:00:00-23:59' })).expect(201);
    expect(await documents()).toEqual([]);
    expect(await state()).toMatchObject({ usable: true });
  });

  it('the same report again changes nothing; a different one is refused', async () => {
    if (skipped()) return;
    await ask();
    const ref = (await pull())[0]!.requestRef;
    const first = await post(ref, completed()).expect(201);
    const again = await post(ref, completed()).expect(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    const other = await post(ref, completed({ openDocuments: [] })).expect(409);
    expect(other.body.error.code).toBe('request_already_settled');
    await post(ref, failed('read_failed')).expect(409);
    expect(await documents()).toHaveLength(2);
  });

  it('a failure keeps the reading in use and says what went wrong', async () => {
    if (skipped()) return;
    await ask();
    await post((await pull())[0]!.requestRef, completed()).expect(201);
    await age(20);
    await ask();
    const res = await post((await pull())[0]!.requestRef, failed('result_too_large')).expect(201);
    expect(res.body).toMatchObject({ outcome: 'failed', applied: false });
    expect(await documents()).toHaveLength(2);
    expect(await state()).toMatchObject({ usable: false, problem: 'result_too_large', readingAt: expect.any(String) });
  });

  it('an expired request does not block the next; its late report counts only until a newer reading is in use', async () => {
    if (skipped()) return;
    await ask();
    const lost = (await pull())[0]!.requestRef;
    await age(6);
    expect(await pull()).toEqual([]);
    expect(await state()).toMatchObject({ problem: 'connector_offline' });
    await ask();
    const next = (await pull())[0]!.requestRef;
    expect(next).not.toBe(lost);
    // The lost report arrives after all: better than nothing while there is no newer one.
    expect((await post(lost, completed()).expect(201)).body).toMatchObject({ applied: true });
    expect(await state()).toMatchObject({ usable: true });
    await post(next, completed({ openDocuments: [] })).expect(201);

    await ask();
    const late = (await pull())[0]!.requestRef;
    await env!.admin.query(
      `UPDATE erpnext_supplier_balance_requests SET requested_at = requested_at - interval '10 minutes', expires_at = expires_at - interval '10 minutes'
        WHERE id = $1`,
      [late],
    );
    expect((await post(late, completed()).expect(201)).body).toMatchObject({ outcome: 'completed', applied: false });
    expect(await documents()).toHaveLength(1);
  });

  it('two reports at once leave the newest reading in use', async () => {
    if (skipped()) return;
    await ask();
    const older = (await pull())[0]!.requestRef;
    await age(6);
    await ask();
    const newer = (await pull())[0]!.requestRef;
    await Promise.all([post(older, completed()).expect(201), post(newer, completed({ openDocuments: [] })).expect(201)]);
    const current = await env!.admin.query(`SELECT id::text AS id FROM erpnext_supplier_balance_requests WHERE is_current`);
    expect(current.rows).toEqual([{ id: newer }]);
    expect(await documents()).toHaveLength(1);
  });

  it('takes the books with either outcome (RTV-87)', async () => {
    if (skipped()) return;
    const books = { history: 'none', fiscalYears: [{ startDate: '2027-01-01', endDate: '2027-12-31' }] };
    for (const body of [completed({ books }), { ...failed('read_failed'), books }]) {
      await ask();
      await post((await pull())[0]!.requestRef, body).expect(201);
    }
    const kept = await env!.admin.query(`SELECT books_history AS history, books_fiscal_years AS "fiscalYears" FROM erpnext_supplier_balance_requests`);
    expect(kept.rows).toEqual([books, books]);
  });

  it('a malformed report records nothing and leaves the request open', async () => {
    if (skipped()) return;
    await ask();
    const ref = (await pull())[0]!.requestRef;
    const open = { ...doc('supplier_invoice', INVOICE, 'PINV-1'), outstandingAmount: '1' };
    const bad: object[] = [
      completed({ currencyCode: 'USD' }),
      completed({ tenant_id: TENANT_B }),
      completed({ openDocuments: [{ ...open, outstandingAmount: '0.00' }] }),
      completed({ openDocuments: [{ ...open, outstandingAmount: 1 }] }),
      completed({ openDocuments: [open, open] }),
      completed({ openDocuments: [{ ...open, externalId: `goods_receipt:${INVOICE}` }] }),
      completed({ suppliers: [1, 2].map(() => ({ supplierRef: SUPPLIER, ledgerBalance: '1' })) }),
      completed({ readAt: '0000-01-01T00:00:00Z' }),
      completed({ readAt: '9999-12-31T23:00:00-05:00' }),
      completed({ readAt: '2026-12-23T12:00:00+99:99' }),
      completed({ openDocuments: [{ ...open, documentName: 'PINV\u0000' }] }),
      failed('something_else'),
      { ...failed('read_failed'), openDocuments: [] },
      completed({ books: { history: 'none' } }),
      completed({ books: { history: 'unknown', fiscalYears: [] } }),
      completed({ books: { history: 'none', fiscalYears: [{ startDate: '2027-02-30', endDate: '2027-12-31' }] } }),
      { ...failed('read_failed'), books: { history: 'none', fiscalYears: [], company: 'Shop' } },
    ];
    for (const body of bad) {
      const res = await post(ref, body).expect(400);
      expect(res.body.error.code).toBe('validation_error');
    }
    await env!.admin.query(`UPDATE erpnext_supplier_balance_requests SET max_rows = 2`);
    await post(ref, completed()).expect(400);
    expect((await pull()).map((w) => w.requestRef)).toEqual([ref]);
    expect(await documents()).toEqual([]);
  });

  it('is only for a connector, and only for its own tenant', async () => {
    if (skipped()) return;
    await ask();
    const ref = (await pull())[0]!.requestRef;
    await http().get(FEED).expect(401);
    await http().get(FEED).set('Authorization', 'Bearer nonsense').expect(401);
    expect(await pull(tokenB)).toEqual([]);
    expect((await post(ref, completed(), tokenB).expect(404)).body.error.code).toBe('not_found');
    await post('0190f5a4-9999-7aaa-8bbb-000000000009', completed()).expect(404);
    expect((await pull()).map((w) => w.requestRef)).toEqual([ref]);
  });
});
