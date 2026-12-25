/**
 * RTV-101 — the cash of voided sales in closeShift, over HTTP against real
 * Postgres and the production guard chain (`shift-http-harness.ts`).
 *
 * With the refund cross-check on: an honest shift with a cash void closes;
 * a payout that does not hold is 422 `void_payout_invalid`, recording
 * nothing. With it off: nothing is refused, a failing line is kept as
 * `unresolved` and claims nothing. Two closes racing for one void are never a
 * 500. Exceptions are recorded whatever they say.
 */
import { randomUUID } from "node:crypto";

import type request from "supertest";

import {
  CASHIER,
  CASHIER_B,
  DEV_A1,
  DEV_A1_SECOND,
  DEV_A2,
  DEV_B1,
  MANAGER,
  TENANT_B,
  admin,
  closeBody,
  closePath,
  expectError,
  expectReplay,
  minutesAgo,
  openOn,
  post,
  resetState,
  seedReturn,
  seedVoidedSale,
  settleReturn,
  skipped,
  startHarness,
  stopHarness,
  waitForLockWaiters,
  type FixtureDevice,
} from "./__support__/shift-http-harness";

const FLAG = "POS_SHIFT_REFUND_CROSSCHECK_ENABLED";

beforeAll(() => startHarness("RTV-101 void cash"), 240_000);
afterAll(stopHarness, 60_000);
beforeEach(async () => {
  delete process.env[FLAG];
  await resetState();
});
afterAll(() => {
  delete process.env[FLAG];
});

const checkOn = (): void => {
  process.env[FLAG] = "true";
};

interface Payout {
  readonly voidRef: string;
  readonly amount: string;
}

/** A consistent close with this cash refunds total and these lists. */
function voidClose(total: string, payouts: ReadonlyArray<Payout>, exceptions: ReadonlyArray<object> = [], over: Record<string, unknown> = {}) {
  const expected = (500 + 2450 - 120 - Number(total)).toFixed(2);
  return closeBody({
    cashRefundsTotal: total,
    expectedCash: expected,
    countedCash: expected,
    variance: "0.00",
    cashVoidPayouts: payouts,
    cashVoidExceptions: exceptions,
    ...over,
  });
}

const exception = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  saleExternalId: `pos-pulse:${randomUUID()}`,
  amount: "50.00",
  reason: "void_refused",
  paidAt: minutesAgo(20),
  approvalId: randomUUID(),
  approvedByUserId: MANAGER.id,
  requestedByUserId: CASHIER.id,
  ...over,
});

function close(d: FixtureDevice, shiftId: string, body: Record<string, unknown>): request.Test {
  const user = d.tenant === TENANT_B ? CASHIER_B.id : CASHIER.id;
  return post({ path: closePath(shiftId), bearer: d.token, body: { ...body, closingUserId: user, operatorUserId: user } });
}

async function recorded(shiftId: string) {
  const state = await admin().query(`SELECT lifecycle_state FROM shifts WHERE shift_id = $1`, [shiftId]);
  const closed = await admin().query(`SELECT void_cash_reported FROM shift_closes WHERE shift_id = $1`, [shiftId]);
  const lines = await admin().query(
    `SELECT position, kind, amount::text AS amount, outcome FROM shift_void_lines WHERE shift_id = $1 ORDER BY position`,
    [shiftId],
  );
  const claims = await admin().query(`SELECT void_id FROM shift_void_claims WHERE shift_id = $1`, [shiftId]);
  return {
    state: state.rows[0]?.lifecycle_state as string,
    reported: closed.rows[0]?.void_cash_reported as boolean | undefined,
    outcomes: lines.rows.map((row) => row.outcome as string | null),
    lines: lines.rows,
    claims: claims.rows.map((row) => row.void_id as string),
  };
}

const NOTHING = { state: "open", reported: undefined, outcomes: [], lines: [], claims: [] };

describe("closeShift, void cash with the cross-check on: an honest shift closes", () => {
  beforeEach(checkOn);

  it("one cash void", async () => {
    if (skipped()) return;
    const sale = await seedVoidedSale({ at: DEV_A1 });
    const shiftId = await openOn(DEV_A1);
    expect((await close(DEV_A1, shiftId, voidClose("50.00", [{ voidRef: sale.voidId.toUpperCase(), amount: "50.00" }]))).status).toBe(201);
    expect(await recorded(shiftId)).toMatchObject({ state: "closed", reported: true, outcomes: ["claimed"], claims: [sale.voidId] });
  });

  it("a sale paid partly by card: its cash part only", async () => {
    if (skipped()) return;
    const sale = await seedVoidedSale({ at: DEV_A1, cash: "30", card: "20" });
    const shiftId = await openOn(DEV_A1);
    const whole = await close(DEV_A1, shiftId, voidClose("50.00", [{ voidRef: sale.voidId, amount: "50.00" }]));
    expectError(whole, { status: 422, code: "void_payout_invalid" });
    expect((await close(DEV_A1, shiftId, voidClose("30.00", [{ voidRef: sale.voidId, amount: "30.00" }]))).status).toBe(201);
    expect(await recorded(shiftId)).toMatchObject({ outcomes: ["claimed"], claims: [sale.voidId] });
  });

  it("a void beside a return", async () => {
    if (skipped()) return;
    const ref = await seedReturn({ at: DEV_A1 });
    const sale = await seedVoidedSale({ at: DEV_A1 });
    const shiftId = await openOn(DEV_A1);
    await settleReturn(ref, shiftId, "25");
    const body = voidClose("75.00", [{ voidRef: sale.voidId, amount: "50.00" }], [], { cashRefundReturnRefs: [ref] });
    expect((await close(DEV_A1, shiftId, body)).status).toBe(201);
  });

  it("an exception for a refused void and one for a sale the server never saw", async () => {
    if (skipped()) return;
    const sale = await seedVoidedSale({ at: DEV_A1, voided: false });
    const shiftId = await openOn(DEV_A1);
    const lines = [exception({ saleExternalId: sale.externalId }), exception({ amount: "10.00", reason: "none" })];
    expect((await close(DEV_A1, shiftId, voidClose("60.00", [], lines))).status).toBe(201);
    expect(await recorded(shiftId)).toMatchObject({ outcomes: [null, null], claims: [] });
  });

  it("a sale sent without its tenders, up to its total: accepted and marked", async () => {
    if (skipped()) return;
    const sale = await seedVoidedSale({ at: DEV_A1, cash: null });
    const shiftId = await openOn(DEV_A1);
    expect((await close(DEV_A1, shiftId, voidClose("30.00", [{ voidRef: sale.voidId, amount: "30.00" }]))).status).toBe(201);
    expect(await recorded(shiftId)).toMatchObject({ outcomes: ["claimed_tenders_unknown"], claims: [sale.voidId] });
  });

  it("no void cash, said: both lists empty", async () => {
    if (skipped()) return;
    const shiftId = await openOn(DEV_A1);
    expect((await close(DEV_A1, shiftId, voidClose("0.00", []))).status).toBe(201);
    expect(await recorded(shiftId)).toMatchObject({ reported: true, lines: [] });
  });

  it("an exception naming another till's sale does not block that till's payout", async () => {
    if (skipped()) return;
    const sale = await seedVoidedSale({ at: DEV_A1 });
    const other = await openOn(DEV_A1_SECOND);
    expect((await close(DEV_A1_SECOND, other, voidClose("50.00", [], [exception({ saleExternalId: sale.externalId })]))).status).toBe(201);
    const shiftId = await openOn(DEV_A1);
    expect((await close(DEV_A1, shiftId, voidClose("50.00", [{ voidRef: sale.voidId, amount: "50.00" }]))).status).toBe(201);
  });
});

describe("closeShift, void cash with the cross-check on: what an honest till never sends", () => {
  beforeEach(checkOn);

  it("a total one minor unit off is 422 cash_refunds_total_mismatch, recording nothing", async () => {
    if (skipped()) return;
    const sale = await seedVoidedSale({ at: DEV_A1 });
    const shiftId = await openOn(DEV_A1);
    const res = await close(DEV_A1, shiftId, voidClose("50.01", [{ voidRef: sale.voidId, amount: "50.00" }]));
    expectError(res, { status: 422, code: "cash_refunds_total_mismatch" });
    expect(await recorded(shiftId)).toEqual(NOTHING);
  });

  it.each<[string, () => Promise<Payout>]>([
    ["another amount than its cash", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_A1 })).voidId, amount: "49.99" })],
    ["more than the total of a sale without tenders", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_A1, cash: null })).voidId, amount: "50.01" })],
    ["a card sale", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_A1, cash: "0" })).voidId, amount: "50.00" })],
    ["another till's void", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_A1_SECOND })).voidId, amount: "50.00" })],
    ["another store's void", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_A2 })).voidId, amount: "50.00" })],
    ["another tenant's void", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_B1 })).voidId, amount: "50.00" })],
    ["another currency", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_A1, currency: "USD" })).voidId, amount: "50.00" })],
    ["a sale that is not voided", async () => ({ voidRef: (await seedVoidedSale({ at: DEV_A1, voided: false })).voidId, amount: "50.00" })],
    ["an unknown void", async () => ({ voidRef: randomUUID(), amount: "50.00" })],
  ])("%s is the same 422 void_payout_invalid, recording nothing", async (_label, payout) => {
    if (skipped()) return;
    const line = await payout();
    const shiftId = await openOn(DEV_A1);
    expectError(await close(DEV_A1, shiftId, voidClose(line.amount, [line])), { status: 422, code: "void_payout_invalid" });
    expect(await recorded(shiftId)).toEqual(NOTHING);
  });

  it("the same void in a second shift is 422", async () => {
    if (skipped()) return;
    const line = { voidRef: (await seedVoidedSale({ at: DEV_A1 })).voidId, amount: "50.00" };
    expect((await close(DEV_A1, await openOn(DEV_A1), voidClose("50.00", [line]))).status).toBe(201);
    const second = await openOn(DEV_A1);
    expectError(await close(DEV_A1, second, voidClose("50.00", [line])), { status: 422, code: "void_payout_invalid" });
  });

  it("an invalid return ref outranks an invalid payout", async () => {
    if (skipped()) return;
    const shiftId = await openOn(DEV_A1);
    const body = voidClose("50.00", [{ voidRef: randomUUID(), amount: "50.00" }], [], { cashRefundReturnRefs: [randomUUID()] });
    expectError(await close(DEV_A1, shiftId, body), { status: 422, code: "refund_ref_invalid" });
  });

  it("an old till's close with a cash void is refused as before", async () => {
    if (skipped()) return;
    const shiftId = await openOn(DEV_A1);
    const body = voidClose("50.00", [], [], { cashVoidPayouts: undefined, cashVoidExceptions: undefined });
    expectError(await close(DEV_A1, shiftId, body), { status: 422, code: "cash_refunds_total_mismatch" });
  });
});

describe("closeShift, void cash with the cross-check off: nothing is refused, nothing is dropped", () => {
  it("keeps the lines that fail a rule as unresolved, claiming only the one that holds", async () => {
    if (skipped()) return;
    const mine = await seedVoidedSale({ at: DEV_A1 });
    const theirs = await seedVoidedSale({ at: DEV_A1_SECOND });
    const shiftId = await openOn(DEV_A1);
    const payouts = [
      { voidRef: theirs.voidId, amount: "50.00" },
      { voidRef: mine.voidId, amount: "50.00" },
      { voidRef: randomUUID(), amount: "1.00" },
    ];
    expect((await close(DEV_A1, shiftId, voidClose("999.00", payouts, [exception()]))).status).toBe(201);
    const after = await recorded(shiftId);
    expect(after.outcomes).toEqual(["unresolved", "claimed", "unresolved", null]);
    expect(after.claims).toEqual([mine.voidId]);
    // The till whose void it is can still be paid once the check is on.
    checkOn();
    const honest = await openOn(DEV_A1_SECOND);
    expect((await close(DEV_A1_SECOND, honest, voidClose("50.00", [{ voidRef: theirs.voidId, amount: "50.00" }]))).status).toBe(201);
  });

  it("an old till's close says nothing: recorded as not reported", async () => {
    if (skipped()) return;
    const shiftId = await openOn(DEV_A1);
    expect((await close(DEV_A1, shiftId, closeBody())).status).toBe(201);
    expect(await recorded(shiftId)).toMatchObject({ reported: false, lines: [] });
  });
});

describe("closeShift, void cash: shape and replay", () => {
  it.each([
    ["a payout", (voidRef: string) => voidClose("50.00", [{ voidRef, amount: "50.001" }])],
    ["an exception", () => voidClose("50.00", [], [exception({ amount: "50.001" })])],
  ])("%s with more digits than the currency has is 400, never a 500", async (_label, body) => {
    if (skipped()) return;
    const shiftId = await openOn(DEV_A1);
    expectError(await close(DEV_A1, shiftId, body(randomUUID())), { status: 400, code: "validation_error" });
    expect(await recorded(shiftId)).toEqual(NOTHING);
  });

  it("the same close again is a replay however it is spelled; another list is a conflict", async () => {
    if (skipped()) return;
    const sale = await seedVoidedSale({ at: DEV_A1 });
    const shiftId = await openOn(DEV_A1);
    const line = { voidRef: sale.voidId, amount: "50.00" };
    const flagged = exception({ paidAt: "2026-10-05T15:00:00Z" });
    const body = voidClose("100.00", [line], [flagged]);
    expect((await close(DEV_A1, shiftId, body)).status).toBe(201);
    checkOn();
    const respelled = { ...flagged, amount: "50", paidAt: "2026-10-05T17:00:00.000+02:00" };
    expectReplay(await close(DEV_A1, shiftId, { ...body, cashVoidPayouts: [{ ...line, amount: "50" }], cashVoidExceptions: [respelled] }));
    expectError(await close(DEV_A1, shiftId, { ...body, cashVoidExceptions: [] }), { status: 409, code: "shift_payload_conflict" });
  });

  it("a full-size close fits the request limit", async () => {
    if (skipped()) return;
    const shiftId = await openOn(DEV_A1);
    const body = voidClose(
      "2700.00",
      Array.from({ length: 500 }, () => ({ voidRef: randomUUID(), amount: "12345.67" })),
      Array.from({ length: 50 }, () => exception({ amount: "12345.67", reason: "payout_window_closed" })),
      { cashRefundReturnRefs: Array.from({ length: 1000 }, () => randomUUID()) },
    );
    // Past the parser and the shape: the made-up returns are what refuses it.
    expectError(await close(DEV_A1, shiftId, body), { status: 422, code: "refund_ref_invalid" });
    const accepted = await close(DEV_A1, shiftId, { ...body, cashRefundReturnRefs: [] });
    expect(accepted.status).toBe(201);
    expect((await recorded(shiftId)).lines).toHaveLength(550);
  });
});

describe("closeShift, void cash: two closes racing for the same voids", () => {
  /** Closes a shift naming two voids that a rival close has claimed but not yet committed. */
  async function loseTheRace(): Promise<{ res: request.Response; shiftId: string }> {
    const rival = await openOn(DEV_A1_SECOND);
    expect((await close(DEV_A1_SECOND, rival, voidClose("0.00", []))).status).toBe(201);
    const voids = [await seedVoidedSale({ at: DEV_A1 }), await seedVoidedSale({ at: DEV_A1 })].map((sale) => sale.voidId);
    const shiftId = await openOn(DEV_A1);
    const client = await admin().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO shift_void_claims (void_id, shift_id, tenant_id, store_id)
         SELECT v, $2, $3, $4 FROM unnest($1::uuid[]) AS v`,
        [voids, rival, DEV_A1.tenant, DEV_A1.store],
      );
      const lines = voids.map((voidRef) => ({ voidRef, amount: "50.00" }));
      const pending = close(DEV_A1, shiftId, voidClose("100.00", lines)).then((res) => res);
      await waitForLockWaiters();
      await client.query("COMMIT");
      return { res: await pending, shiftId };
    } finally {
      client.release();
    }
  }

  it("check off: the loser closes with its lines unresolved", async () => {
    if (skipped()) return;
    const { res, shiftId } = await loseTheRace();
    expect(res.status).toBe(201);
    expect(await recorded(shiftId)).toMatchObject({ outcomes: ["unresolved", "unresolved"], claims: [] });
  });

  it("check on: the loser is 422 void_payout_invalid, recording nothing", async () => {
    if (skipped()) return;
    checkOn();
    const { res, shiftId } = await loseTheRace();
    expectError(res, { status: 422, code: "void_payout_invalid" });
    expect(await recorded(shiftId)).toEqual(NOTHING);
  });
});
