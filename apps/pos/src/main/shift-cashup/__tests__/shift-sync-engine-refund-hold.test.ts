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
 *   • the hold is bounded by `CLOSE_HOLD_BOUND_MS` of ONLINE held time, counted
 *     per close in memory from the first held tick while Backend-Core is
 *     reachable; time offline never uses it up, and a gap between two ticks
 *     adds at most `CLOSE_HOLD_MAX_STEP_MS`. Past the bound the close is sent
 *     anyway and the expiry is reported once in the process; a manager's
 *     forced (envelope) close follows the same rule;
 *   • 422 `refund_ref_unsettled` / `cash_refunds_total_mismatch` dead-letter the
 *     close by code (a blocking dead letter, not a manager closure).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
  CLOSE_HOLD_MAX_STEP_MS,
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
    online?: () => boolean;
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
    voidCashAccepted: () => true,
    unacknowledgedRefundExecutions:
      extra.unacknowledged ?? ((shiftId) => executions.countUnacknowledgedForShift(shiftId)),
    ...(extra.online === undefined ? {} : { isBackendOnline: extra.online }),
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

/** A test clock and connection: ticks at `at` ms after `NOW`, reachable when `online`. */
interface World {
  at: number;
  online: boolean;
  expired: CloseHoldExpiredInfo[];
}

function worldEngine(client: ShiftSyncClient, world: World): ShiftSyncEngine {
  return engineWith(client, {
    now: () => nowPlus(world.at),
    online: () => world.online,
    onCloseHoldExpired: (info) => world.expired.push(info),
  });
}

/** `count` ticks, `stepMs` apart (the first after one step), each expected to hold the close. */
async function heldTicks(input: {
  engine: ShiftSyncEngine;
  world: World;
  stepMs: number;
  count: number;
}): Promise<void> {
  for (let n = 0; n < input.count; n += 1) {
    input.world.at += input.stepMs;
    await expect(tick(input.engine)).resolves.toMatchObject({ stop: { kind: 'close_held' } });
  }
}

const newWorld = (): World => ({ at: 0, online: true, expired: [] });

describe('the hold is bounded (CLOSE_HOLD_BOUND_MS of online held time)', () => {
  it('is 15 minutes, and one tick-to-tick step adds at most 1 minute', () => {
    expect(CLOSE_HOLD_BOUND_MS).toBe(15 * 60_000);
    expect(CLOSE_HOLD_MAX_STEP_MS).toBe(60_000);
  });

  it('holds until 15 minutes of online holding, then sends and reports once', async () => {
    const world = newWorld();
    const client = scriptedClient({ close: { kind: 'transient' } });
    const engine = worldEngine(client, world);

    // The first online held tick starts the window; 14 min 59.999 s later it still holds.
    await expect(tick(engine)).resolves.toEqual({ sent: 2, stop: { kind: 'close_held', seq: 3 } });
    await heldTicks({ engine, world, stepMs: 60_000, count: 14 });
    await heldTicks({ engine, world, stepMs: 59_999, count: 1 });
    expect(client.sent).not.toContain(`close:${S1}`);
    expect(world.expired).toEqual([]);

    world.at += 1;
    await expect(tick(engine)).resolves.toMatchObject({ sent: 1, stop: { kind: 'waiting' } });
    expect(client.sent).toEqual([`open:${S1}`, `movement:${S1}`, `close:${S1}`]);
    expect(world.expired).toEqual([{ seq: 3, shiftId: S1, unacknowledged: 1 }]);
    expect(executions.read(first.executionId)).toMatchObject({ state: 'unknown' });

    // Released for good in this process: the retried close is sent, and not reported again.
    world.at += 60 * 60_000;
    await expect(tick(engine)).resolves.toMatchObject({ sent: 1 });
    expect(client.sent.filter((sent) => sent === `close:${S1}`)).toHaveLength(2);
    expect(world.expired).toHaveLength(1);
  });

  it('keeps the expired window when the local transition after the send fails', async () => {
    const world = newWorld();
    const client = scriptedClient();
    const engine = worldEngine(client, world);
    await expect(tick(engine)).resolves.toMatchObject({ stop: { kind: 'close_held' } });
    await heldTicks({ engine, world, stepMs: 60_000, count: 14 });

    // Released and accepted by the server, but the local markSynced throws once.
    const markSynced = vi.spyOn(shifts, 'markSynced').mockImplementationOnce(() => {
      throw new Error('disk I/O error');
    });
    world.at += 60_000;
    await tick(engine).catch(() => undefined);
    expect(client.sent.filter((sent) => sent === `close:${S1}`)).toHaveLength(1);

    // The next tick resends at once: the window is not restarted and expiry is not reported twice.
    world.at += 60_000;
    await tick(engine).catch(() => undefined);
    expect(client.sent.filter((sent) => sent === `close:${S1}`)).toHaveLength(2);
    expect(world.expired).toHaveLength(1);
    markSynced.mockRestore();
  });

  it('offline for over 15 minutes, then reconnected: still held until the executions are recorded', async () => {
    const world = { ...newWorld(), online: false };
    const client = scriptedClient();
    const engine = worldEngine(client, world);

    await expect(tick(engine)).resolves.toMatchObject({ stop: { kind: 'close_held' } });
    await heldTicks({ engine, world, stepMs: 5_000, count: 12 * 30 }); // 30 min offline
    world.online = true;
    await heldTicks({ engine, world, stepMs: 5_000, count: 12 }); // 1 min online
    expect(client.sent).not.toContain(`close:${S1}`);
    expect(world.expired).toEqual([]);

    // The resolver records the execution: the next tick sends the close, nothing expired.
    h.backend.onExecution = (call, backend) => backend.recordExecutionIdempotently(call);
    await h.service.resolve();
    world.at += 5_000;
    await expect(tick(engine)).resolves.toEqual({ sent: 1, stop: { kind: 'idle' } });
    expect(client.sent).toContain(`close:${S1}`);
    expect(world.expired).toEqual([]);
  });

  it('offline for over 15 minutes, then reconnected: released only after 15 minutes online', async () => {
    const world = { ...newWorld(), online: false };
    const client = scriptedClient();
    const engine = worldEngine(client, world);

    await heldTicks({ engine, world, stepMs: 60_000, count: 20 }); // 20 min offline
    world.online = true;
    await heldTicks({ engine, world, stepMs: 60_000, count: 15 }); // starts, then 14 min online
    // A drop mid-way neither advances the window nor restarts it.
    world.online = false;
    await heldTicks({ engine, world, stepMs: 60_000, count: 10 });
    world.online = true;
    await heldTicks({ engine, world, stepMs: 60_000, count: 1 }); // a new online run starts
    await heldTicks({ engine, world, stepMs: 59_999, count: 1 }); // 14 min 59.999 s online
    expect(world.expired).toEqual([]);

    world.at += 1;
    await expect(tick(engine)).resolves.toEqual({ sent: 1, stop: { kind: 'idle' } });
    expect(world.expired).toEqual([{ seq: 3, shiftId: S1, unacknowledged: 1 }]);
  });

  it('does not count a sleep between two online ticks as online holding', async () => {
    const world = newWorld();
    const client = scriptedClient();
    const engine = worldEngine(client, world);

    await expect(tick(engine)).resolves.toMatchObject({ stop: { kind: 'close_held' } });
    await heldTicks({ engine, world, stepMs: 2 * 60 * 60_000, count: 3 }); // 3 × 1 min counted
    expect(world.expired).toEqual([]);
  });

  it('a restart starts the window again (the count is per process)', async () => {
    const world = newWorld();
    const client = scriptedClient();
    const before = worldEngine(client, world);
    await expect(tick(before)).resolves.toMatchObject({ stop: { kind: 'close_held' } });
    await heldTicks({ engine: before, world, stepMs: 60_000, count: 14 }); // 14 min online

    // A fresh engine (a restart): 3 more online minutes still hold (the window restarted).
    const after = worldEngine(client, world);
    await heldTicks({ engine: after, world, stepMs: 60_000, count: 4 });
    expect(client.sent).not.toContain(`close:${S1}`);
    expect(world.expired).toEqual([]);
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
    const world = newWorld();
    const client = scriptedClient();
    const engine = worldEngine(client, world);

    await expect(tick(engine)).resolves.toEqual({ sent: 4, stop: { kind: 'close_held', seq: 5 } });
    await heldTicks({ engine, world, stepMs: 60_000, count: 14 });
    expect(client.sent).not.toContain(`envelope-close:${S2}`);

    world.at += 60_000;
    await expect(tick(engine)).resolves.toEqual({ sent: 1, stop: { kind: 'idle' } });
    expect(client.sent).toContain(`envelope-close:${S2}`);
    expect(world.expired).toEqual([{ seq: 5, shiftId: S2, unacknowledged: 1 }]);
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
