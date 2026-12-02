/**
 * RT-1623 (RT-1545 F-5) — the shift sync engine holds a shift's `closeShift`
 * until the refund executions recorded with that shift's id are acknowledged
 * (`pos-shifts.openapi.yaml` closeShift, ORDERING), over the real shift
 * repository and the real refund-execution outbox (0068) on one sql.js
 * database with every migration, the executions made by a real payout.
 *
 *   • a `pending` or `unknown` execution of the shift holds the close: the tick
 *     stops `close_held` and the close row is untouched (no attempt, no
 *     retry, no dead letter), tick after tick;
 *   • once the returns resolver records them, the next tick sends the close;
 *   • a `refused` execution (final) and an execution of another shift never hold it;
 *   • the hold is bounded (`CLOSE_HOLD_BOUND_MS` from the close's local
 *     `enqueuedAt`): past it the close is sent anyway and the expiry is
 *     reported once; a manager's forced (envelope) close follows the same rule;
 *   • 422 `refund_ref_unsettled` / `cash_refunds_total_mismatch` dead-letter the
 *     close by code (a blocking dead letter, not a manager closure).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  confirmedReturn,
  errorBody,
  initReturnsSql,
  jsonResponse,
  returnsHarness,
  secondsAfterNow,
  seedSyncedSale,
  type ReturnsHarness,
} from '../../returns/__tests__/__helpers__/returns-fixture.js';
import {
  createReturnExecutionsRepository,
  type ExecutionEntry,
  type ReturnExecutionsRepository,
} from '../../returns/returns-execution-repository.js';
import { createShiftCashupRepo, type ShiftCashupRepo } from '../shift-cashup-repo.js';
import type { ShiftSyncClient, ShiftSyncResult } from '../shift-sync-client.js';
import {
  CLOSE_HOLD_BOUND_MS,
  createShiftSyncEngine,
  type CloseHoldExpiredInfo,
  type ShiftSyncEngine,
} from '../shift-sync-engine.js';
import type { ShiftCloseFact, ShiftFactKind } from '../shift-wire.js';
import {
  CLOSE,
  NOW,
  OPEN,
  S1,
  S2,
  SCOPE,
  recordWholeShift,
  stateRows,
} from './__helpers__/shift-sync-fixture.js';

const OK: ShiftSyncResult = { kind: 'ok' };

/** A client answering by fact kind (default `ok`), recording what it was asked to send. */
function scriptedClient(
  answers: Partial<Record<ShiftFactKind, ShiftSyncResult>> = {},
): ShiftSyncClient & { sent: string[] } {
  const sent: string[] = [];
  const answer = (kind: ShiftFactKind) => (input: { fact: { shiftId: string } }) => {
    sent.push(`${kind}:${input.fact.shiftId}`);
    return Promise.resolve(answers[kind] ?? OK);
  };
  return {
    sent,
    openShift: answer('open'),
    recordCashMovement: answer('movement'),
    closeShift: answer('close'),
    sendEnvelope: (input) => {
      sent.push(`envelope-${input.fact.factKind}:${input.fact.shiftId}`);
      return Promise.resolve(answers[input.fact.factKind] ?? OK);
    },
  };
}

/** `NOW` (when the fixture records the close) plus `ms`. */
const nowPlus = (ms: number): string => new Date(Date.parse(NOW) + ms).toISOString();

let h: ReturnsHarness;
let executions: ReturnExecutionsRepository;
let shifts: ShiftCashupRepo;
/** The execution of the payout, bound to S1 and left `unknown` (its answer never counted). */
let first: ExecutionEntry;

beforeAll(async () => {
  await initReturnsSql();
});

beforeEach(async () => {
  h = returnsHarness();
  seedSyncedSale(h.db);
  h.state.shiftRef = S1;
  executions = createReturnExecutionsRepository(h.handle);
  shifts = createShiftCashupRepo(h.handle);
  h.backend.onExecution = () => Promise.resolve(jsonResponse(503, errorBody('unavailable')));
  const returnId = await confirmedReturn(h.service);
  await h.service.payout({ returnId, action: 'start' });
  await h.resolver.drain(1_000);
  const [row] = executions.listForReturn(returnId);
  if (row === undefined) throw new Error('no execution row');
  first = row;
  // The cashier's whole shift S1 (open, pay-in, close) is recorded locally.
  recordWholeShift({ repo: shifts });
});

afterEach(() => {
  h.close();
});

function engineWith(
  client: ShiftSyncClient,
  extra: {
    unacknowledged?: (shiftId: string) => number;
    now?: () => string;
    onCloseHoldExpired?: (info: CloseHoldExpiredInfo) => void;
  } = {},
): ShiftSyncEngine {
  return createShiftSyncEngine({
    client,
    repo: shifts,
    tenantId: SCOPE.tenantId,
    branchId: SCOPE.branchId,
    resolveTerminalId: () => SCOPE.terminalId,
    now: extra.now ?? (() => NOW),
    unacknowledgedRefundExecutions:
      extra.unacknowledged ?? ((shiftId) => executions.countUnacknowledgedForShift(shiftId)),
    ...(extra.onCloseHoldExpired === undefined
      ? {}
      : { onCloseHoldExpired: extra.onCloseHoldExpired }),
  });
}

async function tick(engine: ShiftSyncEngine) {
  const admission = engine.runTickOnce();
  if (admission.kind !== 'started') throw new Error('tick was not admitted');
  return admission.completed;
}

const closeRow = () => stateRows(h.db)[2];

/** A further pending execution of the same return, its frozen body bound to `shiftRef`. */
function enqueuePending(shiftRef: string): void {
  const executionId = '0190f5a2-7b3c-7d4e-8f90-0000000000d1';
  executions.enqueue([
    {
      ...first,
      executionId,
      allocationRef: '0190f5a2-7b3c-7d4e-8f90-0000000000e1',
      externalId: `pos-pulse-refund-exec:${executionId}`,
      requestBodyJson: first.requestBodyJson.replace(S1, shiftRef),
      now: secondsAfterNow(5),
    },
  ]);
}

describe('the close waits for its shift’s refund executions', () => {
  it('holds while an execution of the shift is unknown: no attempt, no dead letter', async () => {
    expect(first).toMatchObject({ state: 'unknown' });
    const client = scriptedClient();
    const engine = engineWith(client);

    await expect(tick(engine)).resolves.toEqual({ sent: 2, stop: { kind: 'close_held', seq: 3 } });
    expect(client.sent).toEqual([`open:${S1}`, `movement:${S1}`]);
    expect(closeRow()).toMatchObject({
      sync_status: 'pending',
      attempt_count: 0,
      dead_letter_reason: null,
      last_error_category: null,
    });

    await expect(tick(engine)).resolves.toEqual({ sent: 0, stop: { kind: 'close_held', seq: 3 } });
    expect(client.sent).toHaveLength(2);
    expect(closeRow()).toMatchObject({ sync_status: 'pending', attempt_count: 0 });
  });

  it('holds while an execution of the shift is pending (never sent yet)', async () => {
    enqueuePending(S1);
    executions.markRecorded({ executionId: first.executionId, now: secondsAfterNow(6) });
    const client = scriptedClient();

    await expect(tick(engineWith(client))).resolves.toEqual({
      sent: 2,
      stop: { kind: 'close_held', seq: 3 },
    });
    expect(client.sent).not.toContain(`close:${S1}`);
  });

  it('sends the close on the next tick once the resolver has recorded the executions', async () => {
    const client = scriptedClient();
    const engine = engineWith(client);
    await expect(tick(engine)).resolves.toMatchObject({ stop: { kind: 'close_held' } });

    h.backend.onExecution = (call, backend) => backend.recordExecutionIdempotently(call);
    await h.service.resolve();
    expect(executions.read(first.executionId)).toMatchObject({ state: 'recorded' });

    await expect(tick(engine)).resolves.toEqual({ sent: 1, stop: { kind: 'idle' } });
    expect(client.sent).toEqual([`open:${S1}`, `movement:${S1}`, `close:${S1}`]);
    expect(closeRow()).toMatchObject({ sync_status: 'synced', attempt_count: 1 });
  });

  it('is not held by an execution of another shift', async () => {
    executions.markRecorded({ executionId: first.executionId, now: secondsAfterNow(6) });
    enqueuePending(S2);
    expect(executions.countUnacknowledgedForShift(S2)).toBe(1);
    const client = scriptedClient();

    await expect(tick(engineWith(client))).resolves.toEqual({ sent: 3, stop: { kind: 'idle' } });
    expect(client.sent).toContain(`close:${S1}`);
  });

  it('is not held by a refused execution (final; the server decides)', async () => {
    executions.markRefused({
      executionId: first.executionId,
      reason: 'conflict',
      now: secondsAfterNow(6),
    });
    const client = scriptedClient();

    await expect(tick(engineWith(client))).resolves.toEqual({ sent: 3, stop: { kind: 'idle' } });
    expect(client.sent).toContain(`close:${S1}`);
    expect(closeRow()).toMatchObject({ sync_status: 'synced' });
  });

  it('a failing outbox read ends the tick and leaves the close untouched', async () => {
    const client = scriptedClient();
    const engine = engineWith(client, {
      unacknowledged: () => {
        throw new Error('outbox read failed');
      },
    });

    await expect(tick(engine)).resolves.toEqual({
      sent: 2,
      stop: { kind: 'dependency_failure' },
    });
    expect(client.sent).not.toContain(`close:${S1}`);
    expect(closeRow()).toMatchObject({ sync_status: 'pending', attempt_count: 0 });
  });
});

describe('the hold is bounded (CLOSE_HOLD_BOUND_MS)', () => {
  it('is 15 minutes', () => {
    expect(CLOSE_HOLD_BOUND_MS).toBe(15 * 60_000);
  });

  it('still holds 1 ms before the bound, and reports nothing', async () => {
    const expired: CloseHoldExpiredInfo[] = [];
    const client = scriptedClient();
    const engine = engineWith(client, {
      now: () => nowPlus(CLOSE_HOLD_BOUND_MS - 1),
      onCloseHoldExpired: (info) => expired.push(info),
    });

    await expect(tick(engine)).resolves.toEqual({ sent: 2, stop: { kind: 'close_held', seq: 3 } });
    expect(client.sent).not.toContain(`close:${S1}`);
    expect(expired).toEqual([]);
  });

  it('sends the close at the bound and reports the expiry once', async () => {
    let now = nowPlus(CLOSE_HOLD_BOUND_MS);
    const expired: CloseHoldExpiredInfo[] = [];
    const client = scriptedClient({ close: { kind: 'transient' } });
    const engine = engineWith(client, {
      now: () => now,
      onCloseHoldExpired: (info) => expired.push(info),
    });

    await expect(tick(engine)).resolves.toMatchObject({ sent: 3, stop: { kind: 'waiting' } });
    expect(client.sent).toEqual([`open:${S1}`, `movement:${S1}`, `close:${S1}`]);
    expect(expired).toEqual([{ seq: 3, shiftId: S1, unacknowledged: 1 }]);
    expect(executions.read(first.executionId)).toMatchObject({ state: 'unknown' });

    // The close is retried as usual (a transient answer); its expiry is not reported again.
    now = nowPlus(CLOSE_HOLD_BOUND_MS + 60 * 60_000);
    await expect(tick(engine)).resolves.toMatchObject({ sent: 1 });
    expect(client.sent.filter((s) => s === `close:${S1}`)).toHaveLength(2);
    expect(expired).toHaveLength(1);
  });

  it('applies the same rule to a manager’s forced (envelope) close', async () => {
    // S1 goes out (its execution is recorded); S2 is opened, then force-closed by a manager,
    // with an unacknowledged execution bound to S2.
    executions.markRecorded({ executionId: first.executionId, now: secondsAfterNow(6) });
    enqueuePending(S2);
    shifts.recordOpen({
      scope: SCOPE,
      fact: { ...OPEN, shiftId: S2, openedAt: '2026-10-05T16:00:00.500Z' },
      now: NOW,
    });
    const forced: ShiftCloseFact = {
      ...CLOSE,
      shiftId: S2,
      payInTotalMinor: 0,
      expectedCashMinor: 60_000,
      countedCashMinor: 60_000,
    };
    shifts.recordForcedClose({
      scope: SCOPE,
      fact: forced,
      forcedReason: 'cashier_no_show',
      now: NOW,
    });
    let now = NOW;
    const expired: CloseHoldExpiredInfo[] = [];
    const client = scriptedClient();
    const engine = engineWith(client, {
      now: () => now,
      onCloseHoldExpired: (info) => expired.push(info),
    });

    await expect(tick(engine)).resolves.toEqual({ sent: 4, stop: { kind: 'close_held', seq: 5 } });
    expect(client.sent).not.toContain(`envelope-close:${S2}`);

    now = nowPlus(CLOSE_HOLD_BOUND_MS);
    await expect(tick(engine)).resolves.toEqual({ sent: 1, stop: { kind: 'idle' } });
    expect(client.sent).toContain(`envelope-close:${S2}`);
    expect(expired).toEqual([{ seq: 5, shiftId: S2, unacknowledged: 1 }]);
  });
});

describe('the R-9 refusals of the close (RT-490)', () => {
  it.each(['refund_ref_unsettled', 'cash_refunds_total_mismatch'] as const)(
    '422 %s dead-letters the close by its code',
    async (reason) => {
      executions.markRecorded({ executionId: first.executionId, now: secondsAfterNow(6) });
      const client = scriptedClient({ close: { kind: 'rejected', reason } });

      await expect(tick(engineWith(client))).resolves.toEqual({
        sent: 3,
        stop: { kind: 'blocked', seq: 3, reason },
      });
      expect(closeRow()).toMatchObject({ sync_status: 'dead_letter', dead_letter_reason: reason });
      expect(h.db.exec('SELECT COUNT(*) FROM shift_manager_closures')[0]?.values[0]?.[0]).toBe(0);
    },
  );
});
