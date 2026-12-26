/**
 * RTV-166 — the till's copy of its store's receipt details: the wire rules, the
 * client, the cache (migration 0088) and the refresh rules. Real client on a
 * scripted fetch, real cache on sql.js with every migration.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';

import {
  cloneMigratedDb,
  initMigratedDbTemplate,
} from '../../../../src/main/db/__tests__/__helpers__/migrated-db.js';
import { makeSqlJsHandle } from '../cart/__helpers__/sql-js-handle.js';
import { seedSale } from '../../../../src/main/sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { deriveReceiptPayload } from '../../../../src/main/receipts/receipts-payload.js';
import type { SaleRow } from '../../../../src/main/sales/repositories/sales.repository.js';
import { createDetailsCache } from '../../../../src/main/receipt-details/details-cache.js';
import type { StoreScope } from '../../../../src/main/store-read/store-scope.js';
import {
  createDetailsClient,
  RECEIPT_DETAILS_PATH,
} from '../../../../src/main/receipt-details/details-client.js';
import { printedBranchName } from '../../../../src/main/receipt-details/printed-branch-name.js';
import { createDetailsService } from '../../../../src/main/receipt-details/details-service.js';
import { readDetailsBody } from '../../../../src/main/receipt-details/details-wire.js';

beforeAll(async () => {
  await initMigratedDbTemplate();
});

const SCOPE: StoreScope = { tenantId: 'tenant-1', branchId: 'branch-1' };
const DETAILS = {
  revisionId: '0190f5a2-7b3c-7d4e-8f90-a1b2c3d4e5f6',
  branchName: 'صيدلية النور',
  branchAddress: '14 Road 9, Maadi',
  taxRegistrationId: '999-888-777',
};
const ETAG = `"${'a'.repeat(64)}"`;

const answer = (body: unknown, status = 200): Response =>
  new Response(status === 304 ? null : JSON.stringify(body), { status, headers: { etag: ETAG } });

/** A till over `db`: a new service and cache each time, as after a restart. */
function till(db: SqlJsDatabase, answers: (Response | Error)[], scope = () => SCOPE) {
  const sent: { url: string; headers: Headers }[] = [];
  const cache = createDetailsCache(makeSqlJsHandle(db));
  const service = createDetailsService({
    client: createDetailsClient({
      baseUrl: 'https://bc.test',
      fetch: (input, init) => {
        sent.push({
          url: input instanceof Request ? input.url : input.toString(),
          headers: new Headers(init?.headers),
        });
        const next = answers.shift() ?? new Error('offline');
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      },
    }),
    cache,
    readDeviceToken: () => Promise.resolve('device-token'),
    getScope: () => Promise.resolve(scope()),
    now: () => '2026-12-26T10:00:00.000Z',
  });
  return { service, cache, sent, kept: () => cache.read(SCOPE)?.details };
}

describe('readDetailsBody', () => {
  it('reads full details and a store with none', () => {
    expect(readDetailsBody({ details: DETAILS })).toEqual({ details: DETAILS });
    expect(readDetailsBody({ details: null })).toEqual({ details: null });
  });

  it.each([
    ['an empty name', { ...DETAILS, branchName: '' }],
    ['a blank address', { ...DETAILS, branchAddress: '   ' }],
    ['a missing tax number', { ...DETAILS, taxRegistrationId: undefined }],
    ['a name over the bound', { ...DETAILS, branchName: 'x'.repeat(257) }],
    ['a malformed revision id', { ...DETAILS, revisionId: '1' }],
    ['an unknown key', { ...DETAILS, extra: true }],
    ['not an object', 'details'],
  ])('refuses %s', (_label, details) => {
    expect(readDetailsBody({ details })).toBeNull();
  });

  it('refuses a body that is not the contract', () => {
    expect(readDetailsBody(null)).toBeNull();
    expect(readDetailsBody({})).toBeNull();
  });
});

describe('refresh', () => {
  it('reads with the device token and keeps the answer across a restart', async () => {
    const db = cloneMigratedDb();
    const first = till(db, [answer({ details: DETAILS })]);
    await expect(first.service.refresh()).resolves.toBe('updated');
    expect(first.sent[0]?.url).toBe(`https://bc.test${RECEIPT_DETAILS_PATH}`);
    expect(first.sent[0]?.headers.get('authorization')).toBe('Bearer device-token');

    const restarted = till(db, [answer(null, 304)]);
    expect(restarted.kept()).toEqual(DETAILS);
    await expect(restarted.service.refresh()).resolves.toBe('unchanged');
    expect(restarted.sent[0]?.headers.get('if-none-match')).toBe(ETAG);
    expect(restarted.kept()).toEqual(DETAILS);
  });

  it.each([
    ['offline', new Error('offline'), 'failed'],
    ['a server without the route', answer({}, 404), 'failed'],
    ['a refused token', answer({}, 401), 'failed'],
    ['an empty name', answer({ details: { ...DETAILS, branchName: '' } }), 'failed'],
    ['a store with none saved', answer({ details: null }), 'none'],
  ])('keeps what it has on %s', async (_label, reply, result) => {
    const db = cloneMigratedDb();
    await till(db, [answer({ details: DETAILS })]).service.refresh();
    const next = till(db, [reply]);
    await expect(next.service.refresh()).resolves.toBe(result);
    expect(next.kept()).toEqual(DETAILS);
  });

  it('never answers another store the copy', async () => {
    const db = cloneMigratedDb();
    const { service, cache } = till(db, [answer({ details: DETAILS })]);
    await service.refresh();
    expect(cache.read({ ...SCOPE, branchId: 'branch-2' })).toBeNull();
    expect(cache.read({ ...SCOPE, tenantId: 'tenant-2' })).toBeNull();
  });

  it('treats a damaged row as no copy', async () => {
    const db = cloneMigratedDb();
    const { service, kept } = till(db, [answer({ details: DETAILS })]);
    await service.refresh();
    db.run("UPDATE store_receipt_details_cache SET branch_name = '   '");
    expect(kept()).toBeUndefined();
  });

  it('drops an answer that arrives after the pairing changed or after stop', async () => {
    const db = cloneMigratedDb();
    const scopes = [SCOPE, { ...SCOPE, branchId: 'branch-2' }];
    const moved = till(db, [answer({ details: DETAILS })], () => scopes.shift() ?? SCOPE);
    await expect(moved.service.refresh()).resolves.toBe('skipped');
    expect(moved.kept()).toBeUndefined();

    const stopped = till(db, [answer({ details: DETAILS })]);
    const pending = stopped.service.refresh();
    stopped.service.stop();
    await expect(pending).resolves.toBe('skipped');
    expect(stopped.kept()).toBeUndefined();
  });
});

describe('the name on other slips', () => {
  it('is the saved one, else the one typed at pairing, and null when unpaired', async () => {
    const db = cloneMigratedDb();
    const name = () => printedBranchName(makeSqlJsHandle(db));
    expect(name()).toBeNull();
    db.run(
      `INSERT INTO terminal_assignment (id, tenant_id, branch_id, terminal_id, terminal_label,
         paired_at, branch_name) VALUES (1, 'tenant-1', 'branch-1', 'term-1', 'T1', 1, 'Typed')`,
    );
    expect(name()).toBe('Typed');
    await till(db, [answer({ details: DETAILS })]).service.refresh();
    expect(name()).toBe(DETAILS.branchName);
  });
});

describe('a finished sale', () => {
  it('reprints with the details it was sold with after they change', async () => {
    const db = cloneMigratedDb();
    seedSale(db, { sale_id: 'sale-1' });
    const reprint = () => {
      const statement = makeSqlJsHandle(db).prepare('SELECT * FROM sales WHERE sale_id = ?') as {
        get(saleId: string): SaleRow;
      };
      const row = statement.get('sale-1');
      const payload = deriveReceiptPayload(row, { variant: 'reprint_duplicate' });
      return [payload.branch_name, payload.branch_address, payload.tenant_tax_registration_id];
    };
    const sold = reprint();
    await till(db, [answer({ details: DETAILS })]).service.refresh();
    expect(reprint()).toEqual(sold);
  });
});
