/**
 * RTV-154 / RTV-155 — the drawer and the slips around the real shift service (migration stack on
 * sql.js): the drawer opens for recorded facts, a slip's figures are the stored facts, nothing is
 * printable before the count, the difference is printed only on the original of an approved close,
 * and a printer or drawer fault never undoes anything.
 */
import type { Database as SqlJsDatabase } from 'sql.js';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ShiftDrawerRequest } from '../../drawer/shift-drawer.js';
import { readSlipRequest } from '../../ipc/shift-cashup.js';
import type { RenderedReceipt } from '../../receipts/print-pipeline.js';
import {
  freshSalesSyncDb,
  handleFor,
  initSalesSyncSql,
} from '../../sales-sync/__tests__/__helpers__/sales-sync-fixture.js';
import { createShiftCashupBridge } from '../shift-cashup-bridge.js';
import { createShiftSlipService } from '../shift-slip-service.js';
import { renderCloseSlip, renderMovementSlip } from '../shift-slip.js';
import {
  CLOSED_AT,
  MANAGER_PIN,
  MANAGER_REF,
  OPENED_AT,
  serviceHarness,
  type ServiceHarness,
} from './__helpers__/shift-cashup-service-fixture.js';
import { SCOPE, USER } from './__helpers__/shift-sync-fixture.js';

const FLOAT = 50_000;

let db: SqlJsDatabase;
let harness: ServiceHarness;

beforeAll(async () => {
  await initSalesSyncSql();
});

beforeEach(() => {
  db = freshSalesSyncDb();
  harness = serviceHarness(db);
});

afterEach(() => {
  db.close();
});

function till(options: { printOk?: boolean; drawerFails?: boolean; printingAs?: string } = {}) {
  const printed: string[] = [];
  const opened: ShiftDrawerRequest[] = [];
  const slips = createShiftSlipService({
    db: handleFor(db),
    printer: {
      printRendered: (rendered: RenderedReceipt) => {
        printed.push(rendered.html);
        return Promise.resolve(
          options.printOk === false
            ? { ok: false as const, render_path: 'os_print' as const, failure_reason: 'offline' }
            : { ok: true as const, render_path: 'os_print' as const },
        );
      },
    } as unknown as Parameters<typeof createShiftSlipService>[0]['printer'],
    session: () => ({
      tenant_id: SCOPE.tenantId,
      branch_id: SCOPE.branchId,
      terminal_id: SCOPE.terminalId,
      userIds: [options.printingAs ?? USER],
      displayName: 'Sara Cashier',
    }),
    isSessionLocked: () => false,
    now: () => CLOSED_AT,
  });
  const bridge = createShiftCashupBridge({
    service: harness.service,
    enrollment: { enroll: vi.fn(), revoke: vi.fn() },
    logger: { info: vi.fn(), warn: vi.fn() },
    slips,
    drawer: {
      hasDrawer: () => true,
      open: (request) => {
        opened.push(request);
        return Promise.resolve(options.drawerFails === true ? 'failed' : 'opened');
      },
    },
  });
  return { bridge, printed, opened };
}

/** The slip as its lines of text. */
const textOf = (html: string): string =>
  html.replaceAll(/<[^>]+>/g, '\n').replaceAll(/\n\s*\n/g, '\n');

async function open(bridge: ReturnType<typeof till>['bridge']): Promise<string> {
  const answer = await bridge.open({ openingFloatMinor: FLOAT });
  if (answer.kind !== 'opened') throw new Error('fixture: open refused');
  harness.state.clock = CLOSED_AT;
  return answer.shiftId;
}

describe('the drawer around shift work', () => {
  it('opens for the float, cash in, cash out and the count, each with its reason', async () => {
    const { bridge, opened } = till();
    const shiftId = await open(bridge);
    await bridge.payIn({ amountMinor: 500, reasonCode: 'float_top_up' });
    await bridge.payOut({ amountMinor: 200, reasonCode: 'petty_expense' });
    await expect(bridge.openCountDrawer()).resolves.toEqual({ kind: 'drawer', outcome: 'opened' });
    expect(opened.map((o) => [o.purpose, o.shiftId])).toEqual([
      ['opening_float', shiftId],
      ['cash_in', shiftId],
      ['cash_out', shiftId],
      ['closing_count', shiftId],
    ]);
  });

  it('says the drawer did not open, and keeps the recorded fact', async () => {
    const { bridge } = till({ drawerFails: true });
    await expect(bridge.open({ openingFloatMinor: FLOAT })).resolves.toMatchObject({
      kind: 'opened',
      drawerFault: true,
    });
    await expect(bridge.status()).resolves.toMatchObject({
      status: { openShift: { openingFloatMinor: FLOAT }, hasDrawer: true },
    });
  });

  it('has no count opening without an open shift', async () => {
    const { bridge, opened } = till();
    await expect(bridge.openCountDrawer()).resolves.toEqual({
      kind: 'refused',
      reason: 'shift_not_open',
    });
    expect(opened).toEqual([]);
  });
});

describe('the close slip', () => {
  it('has nothing to print before a shift is closed', async () => {
    const { bridge, printed } = till();
    await open(bridge);
    await expect(bridge.printSlip({ kind: 'close', reprint: true })).resolves.toEqual({
      kind: 'nothing_to_print',
    });
    expect(printed).toEqual([]);
  });

  it('prints the stored facts, with no expected cash and no difference', async () => {
    const { bridge, printed } = till();
    const shiftId = await open(bridge);
    await bridge.payIn({ amountMinor: 2_500, reasonCode: 'float_top_up' });
    await bridge.close({ countedCashMinor: 52_500 });
    await expect(bridge.printSlip({ kind: 'close' })).resolves.toEqual({ kind: 'printed' });
    const text = textOf(printed[0] ?? '');
    for (const part of ['SHIFT CLOSE', shiftId.slice(0, 8), 'Sara Cashier', '500.00 EGP']) {
      expect(text).toContain(part);
    }
    expect(text).toContain('25.00 EGP');
    expect(text).toContain('525.00 EGP');
    expect(text).not.toMatch(/Expected|Difference|COPY/);
  });

  it('prints the difference on the original of an approved close only', async () => {
    const { bridge, printed } = till();
    await open(bridge);
    const closed = await bridge.close({
      countedCashMinor: FLOAT - 100,
      approver: { managerRef: MANAGER_REF, managerPin: MANAGER_PIN },
    });
    expect(closed.kind).toBe('closed');
    await bridge.printSlip({ kind: 'close' });
    await bridge.printSlip({ kind: 'close', reprint: true });
    expect(textOf(printed[0] ?? '')).toContain('Difference');
    expect(textOf(printed[1] ?? '')).not.toContain('Difference');
    expect(textOf(printed[1] ?? '')).toContain('COPY');
  });

  it('keeps the difference for the original when a copy is asked for first', async () => {
    const { bridge, printed } = till();
    await open(bridge);
    await bridge.close({
      countedCashMinor: FLOAT - 100,
      approver: { managerRef: MANAGER_REF, managerPin: MANAGER_PIN },
    });
    await bridge.printSlip({ kind: 'close', reprint: true });
    await bridge.printSlip({ kind: 'close' });
    expect(textOf(printed[1] ?? '')).toContain('Difference');
    expect(textOf(printed[1] ?? '')).not.toContain('COPY');
  });

  it('gives the difference to nobody but whoever closed', async () => {
    const { bridge, printed } = till({ printingAs: MANAGER_REF });
    await open(bridge);
    await bridge.close({
      countedCashMinor: FLOAT - 100,
      approver: { managerRef: MANAGER_REF, managerPin: MANAGER_PIN },
    });
    await bridge.printSlip({ kind: 'close' });
    expect(textOf(printed[0] ?? '')).not.toContain('Difference');
  });

  it('marks a second print as a copy, and leaves the shift closed when the printer fails', async () => {
    const failing = till({ printOk: false });
    await open(failing.bridge);
    await failing.bridge.close({ countedCashMinor: FLOAT });
    await expect(failing.bridge.printSlip({ kind: 'close' })).resolves.toEqual({
      kind: 'print_failed',
    });
    await expect(failing.bridge.status()).resolves.toMatchObject({ status: { openShift: null } });

    const working = till();
    await working.bridge.printSlip({ kind: 'close' });
    await working.bridge.printSlip({ kind: 'close' });
    expect(textOf(working.printed[0] ?? '')).not.toContain('COPY');
    expect(textOf(working.printed[1] ?? '')).toContain('COPY');
  });
});

describe('one slip for one request', () => {
  it('prints once for two requests at the same time', async () => {
    const { bridge, printed } = till();
    const shiftId = await open(bridge);
    await bridge.close({ countedCashMinor: FLOAT });
    const request = { kind: 'close', shiftId } as const;
    await Promise.all([bridge.printSlip(request), bridge.printSlip(request)]);
    expect(printed).toHaveLength(1);
  });

  it('prints the named shift, and nothing for a shift that has no close', async () => {
    const { bridge } = till();
    await open(bridge);
    await bridge.close({ countedCashMinor: FLOAT });
    await expect(bridge.printSlip({ kind: 'close', shiftId: MANAGER_REF })).resolves.toEqual({
      kind: 'nothing_to_print',
    });
  });
});

describe('the movement slip', () => {
  it('prints the stored movement of this till only', async () => {
    const { bridge, printed } = till();
    await open(bridge);
    const moved = await bridge.payOut({
      amountMinor: 1_234,
      reasonCode: 'petty_expense',
      note: 'water',
    });
    if (moved.kind !== 'recorded') throw new Error('fixture: pay-out refused');
    await bridge.printSlip({ kind: 'movement', movementId: moved.movementId });
    const text = textOf(printed[0] ?? '');
    for (const part of ['CASH OUT', '12.34 EGP', 'Petty expense', 'water', 'Sara Cashier']) {
      expect(text).toContain(part);
    }
    await expect(bridge.printSlip({ kind: 'movement', movementId: MANAGER_REF })).resolves.toEqual({
      kind: 'nothing_to_print',
    });
  });
});

describe('slip layout and requests', () => {
  const long = 'اسم فرع طويل جدا '.repeat(8);
  const header = { branchName: long, terminalLabel: 'TERM-01', shiftId: 'x'.repeat(36) };

  it('keeps every line inside the 80 mm roll', () => {
    const close = renderCloseSlip(
      {
        ...header,
        currencyCode: 'EGP',
        openedAt: OPENED_AT,
        closedAt: CLOSED_AT,
        openedByName: long,
        closedByName: null,
        approvedByName: long,
        forced: true,
        openingFloatMinor: 999_999_999,
        payInTotalMinor: 0,
        payOutTotalMinor: 0,
        countedCashMinor: 999_999_999,
        varianceMinor: -999_999_999,
      },
      true,
    );
    const movement = renderMovementSlip(
      {
        ...header,
        currencyCode: 'EGP',
        kind: 'pay_in',
        amountMinor: 1,
        reasonCode: 'other',
        note: long,
        byName: long,
        at: OPENED_AT,
      },
      false,
    );
    for (const slip of [close, movement]) {
      for (const line of textOf(slip.html).split('\n')) {
        if (line.includes('{') || line.includes(':')) continue;
        expect(line.trim().length, line).toBeLessThanOrEqual(42);
      }
    }
  });

  it('takes a closed request shape only', () => {
    expect(readSlipRequest({ kind: 'close' })).toEqual({ kind: 'close' });
    expect(readSlipRequest({ kind: 'close', reprint: true })).toEqual({
      kind: 'close',
      reprint: true,
    });
    expect(readSlipRequest({ kind: 'movement', movementId: MANAGER_REF })).not.toBeNull();
    expect(readSlipRequest({ kind: 'close', shiftId: MANAGER_REF })).not.toBeNull();
    const copyOfOne = { kind: 'close', shiftId: MANAGER_REF, reprint: true };
    expect(readSlipRequest(copyOfOne)).toEqual(copyOfOne);
    for (const bad of [
      undefined,
      {},
      { kind: 'close', reprint: 'yes' },
      { kind: 'close', shiftId: 'x' },
      { kind: 'movement', movementId: "1' OR 1=1" },
    ]) {
      expect(readSlipRequest(bad)).toBeNull();
    }
  });
});
