/**
 * RT-1836 — the `lost_demand_events` store on the real migrated schema:
 *   • enqueue writes one pending row per action, each subject kind in its own column (no client cap);
 *   • the table refuses a row with more than one subject (the CHECK holds under the store too);
 *   • the queue survives a restart (a new binding over the same database sees the rows);
 *   • listDue returns only the current pairing's pending rows that are due, oldest first;
 *   • settling: sent and refused rows leave the queue; a retry bumps attempts and moves the next attempt.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Database as SqlJsDatabase } from 'sql.js';

import {
  freshCatalogueDb,
  handleFor,
  initCatalogueSql,
} from '../../catalogue/__tests__/__helpers__/catalogue-fixture.js';
import { bindLostDemandStore, type LostDemandScope } from '../event-store.js';
import type { LostDemandSubject } from '../../../shared/lost-demand/types.js';

const SCOPE: LostDemandScope = {
  tenantId: 'tenant-1',
  branchId: 'branch-1',
  terminalId: 'terminal-1',
};
const ID_1 = '0192f5a2-3b4c-7d8e-9f01-000000000001';
const ID_2 = '0192f5a2-3b4c-7d8e-9f01-000000000002';
const ID_3 = '0192f5a2-3b4c-7d8e-9f01-000000000003';
const PRODUCT = '0192f5a2-3b4c-7d8e-9f01-0000000000f1';
const CASHIER = '0192f5a2-3b4c-7d8e-9f01-0000000000c1';
const T0 = '2026-12-15T10:00:00.000Z';
const T1 = '2026-12-15T10:05:00.000Z';

let db: SqlJsDatabase;

beforeAll(async () => {
  await initCatalogueSql();
});

beforeEach(() => {
  db = freshCatalogueDb();
});

afterEach(() => {
  db.close();
});

function store() {
  return bindLostDemandStore(handleFor(db));
}

function enqueue(
  s: ReturnType<typeof store>,
  id: string,
  subject: LostDemandSubject = { item_kind: 'barcode', barcode: '6221000000099' },
  o: { scope?: LostDemandScope; at?: string; cashier?: string | null } = {},
) {
  s.enqueue({
    clientEventId: id,
    scope: o.scope ?? SCOPE,
    subject,
    reason: 'not_carried',
    quantity: 2,
    businessDay: '2026-12-15',
    at: o.at ?? T0,
    cashierUserId: o.cashier ?? null,
  });
}

function stateRows(): unknown[][] {
  return (
    db.exec(
      'SELECT client_event_id, item_kind, product_id, barcode, description, state, attempts, last_status FROM lost_demand_events ORDER BY client_event_id',
    )[0]?.values ?? []
  );
}

describe('RT-1836 — lost demand store', () => {
  it('writes one pending row per action, each subject in its own column', () => {
    const s = store();
    enqueue(s, ID_1);
    enqueue(s, ID_2); // the same barcode again is its own event
    enqueue(s, ID_3, { item_kind: 'product', product_id: PRODUCT });
    enqueue(s, '0192f5a2-3b4c-7d8e-9f01-000000000004', {
      item_kind: 'text',
      description: 'blue umbrella',
    });
    expect(stateRows()).toEqual([
      [ID_1, 'barcode', null, '6221000000099', null, 'pending', 0, null],
      [ID_2, 'barcode', null, '6221000000099', null, 'pending', 0, null],
      [ID_3, 'product', PRODUCT, null, null, 'pending', 0, null],
      [
        '0192f5a2-3b4c-7d8e-9f01-000000000004',
        'text',
        null,
        null,
        'blue umbrella',
        'pending',
        0,
        null,
      ],
    ]);
  });

  it('cannot write a row with two subjects (the table CHECK)', () => {
    expect(() =>
      db.run(
        `INSERT INTO lost_demand_events (client_event_id, tenant_id, branch_id, terminal_id, reason,
           item_kind, product_id, barcode, quantity, business_day, captured_at, next_attempt_at, enqueued_at)
         VALUES (?, 't', 'b', 'x', 'out_of_stock', 'product', ?, '123', 1, '2026-12-15', ?, ?, ?)`,
        [ID_1, PRODUCT, T0, T0, T0],
      ),
    ).toThrow(/CHECK/);
  });

  it('lists due rows of the current pairing only, oldest first, and survives a restart', () => {
    const s = store();
    enqueue(s, ID_2, undefined, { at: T1 });
    enqueue(s, ID_1, { item_kind: 'product', product_id: PRODUCT });
    enqueue(s, ID_3, undefined, { scope: { ...SCOPE, terminalId: 'terminal-old' } });

    const restarted = store();
    const due = restarted.listDue(SCOPE, T1, 10, 'envelope');
    expect(due.map((r) => r.client_event_id)).toEqual([ID_1, ID_2]);
    expect(due[0]).toEqual({
      client_event_id: ID_1,
      reason: 'not_carried',
      subject: { item_kind: 'product', product_id: PRODUCT },
      quantity: 2,
      business_day: '2026-12-15',
      captured_at: T0,
      attempts: 0,
      cashier_user_id: null,
    });
    // Not due yet before its instant; another tenant or branch sees nothing.
    expect(restarted.listDue(SCOPE, T0, 10, 'envelope').map((r) => r.client_event_id)).toEqual([
      ID_1,
    ]);
    expect(restarted.listDue({ ...SCOPE, tenantId: 'tenant-2' }, T1, 10, 'envelope')).toEqual([]);
    expect(restarted.listDue({ ...SCOPE, branchId: 'branch-2' }, T1, 10, 'envelope')).toEqual([]);
  });

  it('RT-1845: splits the queue by delivery path on the cashier column', () => {
    const s = store();
    enqueue(s, ID_1, undefined, { cashier: CASHIER });
    enqueue(s, ID_2);
    const device = s.listDue(SCOPE, T1, 10, 'device');
    expect(device.map((r) => [r.client_event_id, r.cashier_user_id])).toEqual([[ID_1, CASHIER]]);
    expect(s.listDue(SCOPE, T1, 10, 'envelope').map((r) => r.client_event_id)).toEqual([ID_2]);
  });

  it('RT-1845: fallBackToEnvelope moves a pending row to the envelope path, and never a settled one', () => {
    const s = store();
    enqueue(s, ID_1, undefined, { cashier: CASHIER });
    enqueue(s, ID_2, undefined, { cashier: CASHIER });
    s.markSent(ID_2, 201, T1);
    s.fallBackToEnvelope(ID_1, 403);
    s.fallBackToEnvelope(ID_2, 403);
    expect(s.listDue(SCOPE, T1, 10, 'device')).toEqual([]);
    expect(
      s.listDue(SCOPE, T1, 10, 'envelope').map((r) => [r.client_event_id, r.cashier_user_id]),
    ).toEqual([[ID_1, null]]);
    expect(
      db.exec(
        `SELECT cashier_user_id, state FROM lost_demand_events WHERE client_event_id = '${ID_2}'`,
      )[0]?.values,
    ).toEqual([[CASHIER, 'sent']]);
  });

  it('RT-1845: the table refuses a cashier id that is not 36 characters', () => {
    const s = store();
    expect(() => {
      enqueue(s, ID_1, undefined, { cashier: 'cashier-7' });
    }).toThrow(/CHECK/);
  });

  it('settles sent and refused rows out of the queue; a retry moves the next attempt', () => {
    const s = store();
    enqueue(s, ID_1);
    enqueue(s, ID_2);
    enqueue(s, ID_3);
    s.markSent(ID_1, 201, T1);
    s.markRefused(ID_2, 429, T1);
    s.markRetry(ID_3, 503, '2026-12-15T10:00:05.000Z');
    expect(s.listDue(SCOPE, T0, 10, 'envelope')).toEqual([]);
    expect(
      s.listDue(SCOPE, T1, 10, 'envelope').map((r) => [r.client_event_id, r.attempts]),
    ).toEqual([[ID_3, 1]]);
    expect(stateRows().map((r) => [r[0], r[5], r[7]])).toEqual([
      [ID_1, 'sent', 201],
      [ID_2, 'refused', 429],
      [ID_3, 'pending', 503],
    ]);
    // A settled row is never reopened.
    s.markRetry(ID_1, 500, T0);
    expect(stateRows()[0]?.[5]).toBe('sent');
  });
});
