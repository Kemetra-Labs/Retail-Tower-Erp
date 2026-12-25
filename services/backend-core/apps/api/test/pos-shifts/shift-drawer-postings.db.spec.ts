/**
 * RTV-111 slice A4: a shift's drawer cash facts to the ERP posting feed, against real Postgres (every migration, the
 * NOBYPASSRLS `app_test` pool, so the FORCE RLS policies decide). The release switch is a code constant that is off; the
 * specs inject `true` to run the finished rules, and one block proves what the released value does.
 *
 *   - which shifts post: only one whose store-local day is on or after the books start date, while the tenant's switch is
 *     on; the answer is stored with the open (an adopted audit row included) and no later change touches it;
 *   - each movement, and a counted difference, writes one posting row in its own transaction; a replay, a drawer that
 *     agrees and a force close write none; a fact whose posting row cannot be written is not recorded either;
 *   - the feed offers each as a valid contract item on the store-local day stored with the fact, holds it until the
 *     tenant's opening balances have posted, and never offers a body that differs from the stored hash;
 *   - a refused fact is sent again with the next version, unless its ERPNext entry or its body has to be looked at; the feed lock comes before the shift row lock; tenants stay apart;
 *   - switching on fails closed, switching off does not.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { createHash, randomUUID } from "node:crypto";

import { HttpException } from "@nestjs/common";
import { lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";
import { Pool, type PoolClient } from "pg";

import { MembershipRepository, type ResolvedContext } from "../../src/context";
import { insertCutoverBatch, insertOpeningPart } from "../../src/erp-sync";
import { DrawerCashActivationService, type DrawerCashCaller } from "../../src/erp-sync/drawer-cash/drawer-cash-activation.service";
import type { DrawerCashWorkItem } from "../../src/erp-sync/drawer-cash/drawer-cash-work-item";
import { DRAWER_CASH_POSTING_DEFAULT } from "../../src/erp-sync/drawer-cash/drawer-cash.settings";
import { ErpShiftDrawerPostings } from "../../src/erp-sync/drawer-cash/shift-drawer-postings";
import { ErpnextPostingService } from "../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import type { FeedWorkItem } from "../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import { ErpnextReconciliationService } from "../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service";
import type { ShiftDrawerPostings } from "../../src/pos-shifts";
import type { CashMovementFact, CloseShiftFact, OpenShiftFact } from "../../src/pos-shifts/shift-cash-up.dto";
import { ShiftCashUpService, type ShiftWriteContext } from "../../src/pos-shifts/shift-cash-up.service";
import { ShiftForceCloseService } from "../../src/pos-shifts/shift-force-close.service";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { expectWaitsForPostingFeedLock } from "../_helpers/posting-feed-lock";
import { workItemValidator } from "../_helpers/posting-feed-validator";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

/** The books start on 10 December. Cairo is UTC+2 in December. */
const START = "2026-12-10";
const CAIRO_BEFORE_START = "2026-12-09T21:59:59Z";
const CAIRO_AT_START = "2026-12-09T22:00:00Z";

let env: PgTestEnv | null = null;
let admin: Pool;
const skipped = (): boolean => env === null;
const validate = workItemValidator();

interface Shop {
  readonly tenantId: string;
  readonly storeId: string;
  readonly userId: string;
}
interface Till extends Shop {
  readonly ctx: ShiftWriteContext;
}

const cashUp = (postings: ShiftDrawerPostings = new ErpShiftDrawerPostings(true)): ShiftCashUpService =>
  new ShiftCashUpService(env!.app, undefined, undefined, undefined, undefined, postings);
const feed = (): ErpnextPostingService => new ErpnextPostingService(env!.app);

const inTenant = <T>(shop: Shop, work: (c: PoolClient) => Promise<T>): Promise<T> =>
  runWithTenantContext(env!.app, { tenantId: shop.tenantId, isPlatformAdmin: false }, work);

/** A tenant of its own, owned by `userId`, so that no test sees another's rows. */
async function newShop(): Promise<Shop> {
  const shop: Shop = { tenantId: randomUUID(), storeId: randomUUID(), userId: randomUUID() };
  const role = randomUUID();
  await admin.query(`INSERT INTO users (id, email) VALUES ($1::uuid, $1::text || '@fixture.invalid')`, [shop.userId]);
  await admin.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1::uuid, $1::text, 'RTV-111', 'EGP')`, [shop.tenantId]);
  await admin.query(`INSERT INTO stores (id, tenant_id, code, name, timezone) VALUES ($1, $2, 's1', 'S1', 'Africa/Cairo')`, [shop.storeId, shop.tenantId]);
  await admin.query(`INSERT INTO roles (id, tenant_id, code, name) VALUES ($1, $2, 'owner', 'Owner')`, [role, shop.tenantId]);
  await admin.query(`INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind) VALUES (gen_random_uuid(), $1, $2, $3, 'all')`, [
    shop.tenantId,
    shop.userId,
    role,
  ]);
  return shop;
}

async function newTill(shop: Shop): Promise<Till> {
  const deviceId = randomUUID();
  await admin.query(`INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES ($1, $2, $3, $4, $5)`, [
    deviceId,
    shop.tenantId,
    shop.storeId,
    `till-${deviceId}`,
    createHash("sha256").update(deviceId).digest(),
  ]);
  return { ...shop, ctx: { scope: { tenantId: shop.tenantId, storeId: shop.storeId, deviceId }, actorUserId: shop.userId, path: "device" } };
}

async function booksStart(shop: Shop, date = START): Promise<void> {
  await admin.query(`INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id) VALUES (gen_random_uuid(), $1, $2, $3)`, [
    shop.tenantId,
    date,
    shop.userId,
  ]);
}

async function switchTo(shop: Shop, on: boolean): Promise<void> {
  await admin.query(
    `INSERT INTO tenant_drawer_cash_settings (tenant_id, posting_enabled, posting_changed_at, posting_changed_by) VALUES ($1, $2, now(), $3)
     ON CONFLICT (tenant_id) DO UPDATE SET posting_enabled = $2`,
    [shop.tenantId, on, shop.userId],
  );
}

type OpeningKind = "opening_stock" | "opening_ledger";

/** The shop's opening balances with these parts, not posted yet: the posting row of each. */
const submitOpening = (shop: Shop, kinds: readonly OpeningKind[]): Promise<string[]> =>
  inTenant(shop, async (c) => {
    const batchId = randomUUID();
    await insertCutoverBatch(c, {
      id: batchId, tenantId: shop.tenantId, cutoverDate: START, currencyCode: "EGP", replacesBatchId: null,
      stockPartCount: kinds.filter((k) => k === "opening_stock").length, receivableCount: 0, payableCount: 0, journalLineCount: 0,
      accountantName: "Accountant", accountantSignedOn: START, accountantFileSha256: "b".repeat(64), submittedByUserId: shop.userId,
    });
    const rows: string[] = [];
    for (const kind of kinds) {
      const id = randomUUID();
      const stock = kind === "opening_stock";
      rows.push(await insertOpeningPart(c, {
        id, tenantId: shop.tenantId, batchId, kind, storeId: stock ? shop.storeId : null, partIndex: stock ? 1 : null,
        externalId: `${kind}:${id}`, sourceSystem: "retail-tower", body: { partRef: id, warehouseRef: "Stores - RT", lines: [] }, payloadHash: "a".repeat(64),
      }));
    }
    return rows;
  });

const postOpening = (shop: Shop, workItemRef: string, doctype: string) =>
  feed().ackOutcome({ tenantId: shop.tenantId, workItemRef, outcome: "posted", documentRef: { doctype, name: "OPEN-1" } });

/** A shop whose new shifts post, whose opening balances are in ERPNext (RTV-92: nothing goes before them), and one till. */
async function postingTill(): Promise<Till> {
  const till = await waitingTill();
  const [ledger] = await submitOpening(till, ["opening_ledger"]);
  await postOpening(till, ledger!, "Journal Entry");
  return till;
}

/** The same shop before its opening balances were submitted. */
async function waitingTill(): Promise<Till> {
  const shop = await newShop();
  await booksStart(shop);
  await switchTo(shop, true);
  return newTill(shop);
}

const openFact = (till: Till, over: Partial<OpenShiftFact> = {}): OpenShiftFact => ({
  shiftId: randomUUID(),
  openedAt: "2026-12-10T08:00:00Z",
  openingUserId: till.userId,
  currencyCode: "EGP",
  openingFloat: "500.00",
  ...over,
});

async function open(till: Till, over: Partial<OpenShiftFact> = {}, service = cashUp()): Promise<string> {
  const fact = openFact(till, over);
  expect((await service.openShift(till.ctx, fact)).created).toBe(true);
  return fact.shiftId;
}

const movement = (over: Partial<CashMovementFact> = {}): CashMovementFact => ({
  movementId: randomUUID(),
  kind: "pay_out",
  amount: "120.50",
  reasonCode: "petty_expense",
  note: "Cleaning supplies for Mrs X",
  occurredAt: "2026-12-10T11:30:00.250Z",
  ...over,
});

/** A close of a shift with a 500.00 float and no cash activity, counted at `counted`. */
const closing = (till: Till, counted: string, over: Partial<CloseShiftFact> = {}): CloseShiftFact => ({
  closedAt: "2026-12-10T16:00:00Z",
  closingUserId: till.userId,
  closeKind: "normal",
  openingFloat: "500.00",
  cashSalesTotal: "0.00",
  cashRefundsTotal: "0.00",
  payInTotal: "0.00",
  payOutTotal: "0.00",
  expectedCash: "500.00",
  countedCash: counted,
  variance: (Number(counted) - 500).toFixed(2),
  saleCount: 0,
  cashRefundReturnRefs: [],
  ...over,
});

async function answerOf(shiftId: string): Promise<boolean | null> {
  const r = await admin.query<{ p: boolean | null }>(`SELECT posts_drawer_cash AS p FROM shifts WHERE shift_id = $1`, [shiftId]);
  return r.rows[0]!.p;
}

async function postingKeys(shop: Shop): Promise<string[]> {
  const r = await admin.query<{ k: string }>(`SELECT external_id AS k FROM erpnext_posting_status WHERE tenant_id = $1 AND kind = 'drawer_cash' ORDER BY sequence`, [shop.tenantId]);
  return r.rows.map((x) => x.k);
}

async function pull(shop: Shop): Promise<DrawerCashWorkItem[]> {
  const page = await feed().pullPostings<FeedWorkItem>({ tenantId: shop.tenantId, since: null, limit: 500 });
  return page.items as DrawerCashWorkItem[];
}

const storedDay = async (movementId: string): Promise<string | null> =>
  (await admin.query<{ d: string | null }>(`SELECT posting_date::text AS d FROM shift_cash_movements WHERE id = $1`, [movementId])).rows[0]!.d;

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-111 drawer cash postings");
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 240_000);

afterAll(async () => {
  if (env === null) return;
  await admin.end();
  await stopPgEnv(env);
}, 60_000);

describe("which shifts post", () => {
  it.each([
    ["the last moment before the start day, store time", CAIRO_BEFORE_START, false],
    ["the first moment of the start day, store time", CAIRO_AT_START, true],
    ["a till whose clock is in the future", "2027-06-01T08:00:00Z", true],
  ])("%s", async (_label, openedAt, posts) => {
    if (skipped()) return;
    expect(await answerOf(await open(await postingTill(), { openedAt }))).toBe(posts);
  });

  it("none without a books start date, and none while the switch is off or was never set", async () => {
    if (skipped()) return;
    const noDate = await newShop();
    await switchTo(noDate, true);
    const noSwitch = await newShop();
    await booksStart(noSwitch);
    const off = await newShop();
    await booksStart(off);
    await switchTo(off, false);
    for (const shop of [noDate, noSwitch, off]) expect(await answerOf(await open(await newTill(shop)))).toBe(false);
  });

  it("the released value sends nothing, even with the switch and the date in place", async () => {
    if (skipped()) return;
    expect(DRAWER_CASH_POSTING_DEFAULT).toBe(false);
    const till = await postingTill();
    const released = cashUp(new ErpShiftDrawerPostings(DRAWER_CASH_POSTING_DEFAULT));
    const shiftId = await open(till, {}, released);
    await released.recordCashMovement(till.ctx, shiftId, movement());
    expect([await answerOf(shiftId), await postingKeys(till)]).toEqual([false, []]);
  });

  it("a till whose clock is ahead does not post before the start day has come", async () => {
    if (skipped()) return;
    const shop = await newShop();
    await booksStart(shop, "2999-01-01");
    await switchTo(shop, true);
    expect(await answerOf(await open(await newTill(shop), { openedAt: "2999-06-01T08:00:00Z" }))).toBe(false);
  });

  it("an adopted audit row gets the answer of its own day", async () => {
    if (skipped()) return;
    for (const [openedAt, posts] of [[CAIRO_BEFORE_START, false], [CAIRO_AT_START, true]] as const) {
      const till = await postingTill();
      const fact = openFact(till, { openedAt });
      await admin.query(
        `INSERT INTO shifts (shift_id, tenant_id, store_id, opening_cashier_user_id, opening_device_id, opened_at) VALUES ($1, $2, $3, $4, $5, $6)`,
        [fact.shiftId, till.tenantId, till.storeId, till.userId, till.ctx.scope.deviceId, openedAt],
      );
      await cashUp().openShift(till.ctx, fact);
      expect(await answerOf(fact.shiftId)).toBe(posts);
    }
  });

  it("switching changes no recorded shift: a no stays silent, a yes finishes posting, a re-sent open keeps its answer", async () => {
    if (skipped()) return;
    const yes = await postingTill();
    const yesShift = await open(yes);
    await switchTo(yes, false);
    const no = await newTill(yes);
    const noFact = openFact(no);
    await cashUp().openShift(no.ctx, noFact);
    await switchTo(yes, true);

    expect((await cashUp().openShift(no.ctx, noFact)).created).toBe(false);
    await cashUp().recordCashMovement(no.ctx, noFact.shiftId, movement());
    await cashUp().closeShift(no.ctx, noFact.shiftId, closing(no, "370.00", { payOutTotal: "120.50", expectedCash: "379.50", variance: "-9.50" }));
    expect(await postingKeys(yes)).toEqual([]);

    await switchTo(yes, false);
    const sent = movement();
    await cashUp().recordCashMovement(yes.ctx, yesShift, sent);
    expect(await postingKeys(yes)).toEqual([`drawer_cash:movement:${sent.movementId}`]);
  });

  it("a shift opened before the start day never posts, though its facts fall after it", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till, { openedAt: CAIRO_BEFORE_START });
    const fact = movement();
    await cashUp().recordCashMovement(till.ctx, shiftId, fact);
    expect([await postingKeys(till), await storedDay(fact.movementId)]).toEqual([[], null]);
  });
});

describe("the posting rows and the feed", () => {
  it("offers a movement each way and a shortage, valid against the contract, with nothing private in them", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    const out = movement();
    const into = movement({ kind: "pay_in", amount: "20", reasonCode: "float_top_up", occurredAt: "2026-12-10T12:00:00Z" });
    await cashUp().recordCashMovement(till.ctx, shiftId, out);
    await cashUp().recordCashMovement(till.ctx, shiftId, into);
    await cashUp().closeShift(
      till.ctx,
      shiftId,
      closing(till, "395.00", { payInTotal: "20.00", payOutTotal: "120.50", expectedCash: "399.50", variance: "-4.50" }),
    );

    const items = await pull(till);
    for (const item of items) expect({ valid: validate(item), errors: validate.errors ?? [] }).toEqual({ valid: true, errors: [] });
    const common = { shiftRef: shiftId, storeId: till.storeId, currencyCode: "EGP" };
    expect(items.map((i) => [i.kind, i.sourceSystem, i.externalId, i.businessDate, i.drawerCash])).toEqual([
      ["drawer_cash", "retail-tower", `drawer_cash:movement:${out.movementId}`, "2026-12-10",
        { ...common, fact: "movement", movementRef: out.movementId, direction: "out", reasonCode: "petty_expense", amount: "120.5000", occurredAt: "2026-12-10T11:30:00.250Z" }],
      ["drawer_cash", "retail-tower", `drawer_cash:movement:${into.movementId}`, "2026-12-10",
        { ...common, fact: "movement", movementRef: into.movementId, direction: "in", reasonCode: "float_top_up", amount: "20.0000", occurredAt: "2026-12-10T12:00:00.000Z" }],
      ["drawer_cash", "retail-tower", `drawer_cash:variance:${shiftId}`, "2026-12-10",
        { ...common, fact: "variance", direction: "out", amount: "4.5000", occurredAt: "2026-12-10T16:00:00.000Z" }],
    ]);
    // The same items on a second pull, and a posted answer closes one.
    expect(await pull(till)).toEqual(items);
    await feed().ackOutcome({ tenantId: till.tenantId, workItemRef: items[0]!.workItemRef, outcome: "posted", documentRef: { doctype: "Journal Entry", name: "JE-1" } });
    expect((await pull(till)).map((i) => i.externalId)).toEqual(items.slice(1).map((i) => i.externalId));
  });

  it("a count that is over is cash in; a drawer that agrees posts nothing", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const over = await open(till);
    await cashUp().closeShift(till.ctx, over, closing(till, "503.25"));
    const agrees = await open(till);
    await cashUp().closeShift(till.ctx, agrees, closing(till, "500.00"));
    expect((await pull(till)).map((i) => [i.externalId, i.drawerCash.direction, i.drawerCash.amount])).toEqual([
      [`drawer_cash:variance:${over}`, "in", "3.2500"],
    ]);
  });

  it("cash of a voided sale named in the close (RTV-101) is not a drawer fact; only the rest of the difference posts", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    const paid = {
      saleExternalId: "S-1", amount: "30.00", paidAt: "2026-12-10T13:00:00Z", reason: "void_unconfirmed" as const,
      approvalId: randomUUID(), approvedByUserId: till.userId, requestedByUserId: till.userId,
    };
    await cashUp().closeShift(
      till.ctx,
      shiftId,
      closing(till, "468.00", { cashRefundsTotal: "30.00", expectedCash: "470.00", variance: "-2.00", cashVoidPayouts: [], cashVoidExceptions: [paid] }),
    );
    expect((await pull(till)).map((i) => [i.externalId, i.drawerCash])).toEqual([
      [`drawer_cash:variance:${shiftId}`, expect.objectContaining({ fact: "variance", direction: "out", amount: "2.0000" })],
    ]);
    const stored = await admin.query(`SELECT void_cash_reported, posting_date::text, posting_date_corrected FROM shift_closes WHERE shift_id = $1`, [shiftId]);
    expect(stored.rows).toEqual([{ void_cash_reported: true, posting_date: "2026-12-10", posting_date_corrected: false }]);
  });

  it("a forced close with a count posts its difference; a manager's force close without one posts nothing", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const counted = await open(till);
    await cashUp().closeShift(till.ctx, counted, closing(till, "490.00", { closeKind: "forced", forcedReason: "Left early" }));
    const uncounted = await open(till);
    await admin.query(`UPDATE devices SET last_seen_at = now() - interval '2 days' WHERE id = $1`, [till.ctx.scope.deviceId]);
    const { deviceId } = (await newTill(till)).ctx.scope;
    const result = await new ShiftForceCloseService(env!.app).forceClose(
      { tenantId: till.tenantId, storeId: till.storeId, actorUserId: till.userId, callerDeviceId: deviceId, callerTokenId: randomUUID() },
      uncounted,
      { forcedReason: "Abandoned" },
    );
    expect(result.created).toBe(true);
    expect(await postingKeys(till)).toEqual([`drawer_cash:variance:${counted}`]);
  });

  it("each fact posts on its own store-local day across midnight, whatever the store's zone becomes later", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till, { openedAt: "2026-12-10T18:00:00Z" });
    const before = movement({ occurredAt: "2026-12-10T21:59:59Z" });
    const after = movement({ occurredAt: "2026-12-10T22:00:00Z", amount: "1.00" });
    await cashUp().recordCashMovement(till.ctx, shiftId, before);
    await cashUp().recordCashMovement(till.ctx, shiftId, after);
    await cashUp().closeShift(till.ctx, shiftId, closing(till, "370.00", { closedAt: "2026-12-10T23:30:00Z", payOutTotal: "121.50", expectedCash: "378.50", variance: "-8.50" }));
    await admin.query(`UPDATE stores SET timezone = 'America/New_York' WHERE id = $1`, [till.storeId]);
    expect((await pull(till)).map((i) => i.businessDate)).toEqual(["2026-12-10", "2026-12-11", "2026-12-11"]);
  });

  it("a fact whose clock says before the books start posts on the shift's day, and keeps the till's time", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till, { openedAt: "2026-12-12T08:00:00Z" });
    await switchTo(till, false); // the rule holds for a shift that finishes posting too
    for (const occurredAt of [CAIRO_BEFORE_START, CAIRO_AT_START]) {
      await cashUp().recordCashMovement(till.ctx, shiftId, movement({ occurredAt, amount: "1.00" }));
    }
    const close = closing(till, "497.00", { closedAt: "2020-01-01T08:00:00Z", payOutTotal: "2.00", expectedCash: "498.00", variance: "-1.00" });
    await cashUp().closeShift(till.ctx, shiftId, close);
    const items = await pull(till);
    expect(items.map((i) => [i.businessDate, i.drawerCash.occurredAt, i.drawerCash.dateCorrected])).toEqual([
      ["2026-12-12", "2026-12-09T21:59:59.000Z", true],
      ["2026-12-10", "2026-12-09T22:00:00.000Z", undefined],
      ["2026-12-12", "2020-01-01T08:00:00.000Z", true],
    ]);
    for (const item of items) expect({ valid: validate(item), errors: validate.errors ?? [] }).toEqual({ valid: true, errors: [] });
  });

  it("a fact before the books start, in a shift opened by a clock that was ahead, posts today", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till, { openedAt: "2999-06-01T08:00:00Z" });
    await cashUp().recordCashMovement(till.ctx, shiftId, movement({ occurredAt: CAIRO_BEFORE_START }));
    const today = (await admin.query<{ d: string }>(`SELECT (received_at AT TIME ZONE 'Africa/Cairo')::date::text AS d FROM shift_cash_movements WHERE shift_id = $1`, [shiftId])).rows[0]!.d;
    expect((await pull(till)).map((i) => i.businessDate)).toEqual([today]);
  });

  it("a stored day that changed is never offered, and the hash of a known fact is fixed", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    const sent = movement();
    await cashUp().recordCashMovement(till.ctx, shiftId, sent);
    const [item] = await pull(till);
    const canonical =
      `{"businessDate":"2026-12-10","drawerCash":{"amount":"120.5000","currencyCode":"EGP","direction":"out","fact":"movement",` +
      `"movementRef":"${sent.movementId}","occurredAt":"2026-12-10T11:30:00.250Z","reasonCode":"petty_expense",` +
      `"shiftRef":"${shiftId}","storeId":"${till.storeId}"}}`;
    expect(item!.payloadHash).toBe(createHash("sha256").update(canonical).digest("hex"));
    const forged = await admin.connect();
    try {
      await forged.query(`SET session_replication_role = replica`);
      await forged.query(`UPDATE shift_cash_movements SET posting_date = '2026-12-11' WHERE id = $1`, [sent.movementId]);
    } finally {
      await forged.query(`RESET session_replication_role`);
      forged.release();
    }
    expect(await pull(till)).toEqual([]);
  });

  it("the database refuses a movement whose day does not follow the shift's answer", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    const silent = await open(await newTill(till), {}, cashUp(new ErpShiftDrawerPostings(false)));
    const insert = (shift: string, day: boolean, flag = day) => admin.query(
      `INSERT INTO shift_cash_movements (id, shift_id, tenant_id, store_id, device_id, currency_code, kind, amount, reason_code, occurred_at,
                                         recorded_by_user_id, received_at, payload_hash, posting_date, posting_date_corrected)
       SELECT gen_random_uuid(), shift_id, tenant_id, store_id, opening_device_id, currency_code, 'pay_in', 1, 'float_top_up', now(), $2, now(),
              payload_hash, CASE WHEN $3::boolean THEN current_date END,
              CASE WHEN $4::boolean THEN false END FROM shifts WHERE shift_id = $1`,
      [shift, till.userId, day, flag],
    );
    await expect(insert(shiftId, false)).rejects.toMatchObject({ code: "55000" }); // an API older than 0186
    await expect(insert(silent, true)).rejects.toMatchObject({ code: "55000" });
    await expect(insert(shiftId, true, false)).rejects.toMatchObject({ code: "55000" });
    await expect(insert(shiftId, true)).resolves.toBeDefined();
    await expect(insert(silent, false)).resolves.toBeDefined();
  });

  it("a re-sent movement or close adds nothing", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    const sent = movement();
    const close = closing(till, "379.00", { payOutTotal: "120.50", expectedCash: "379.50", variance: "-0.50" });
    for (const created of [true, false]) expect((await cashUp().recordCashMovement(till.ctx, shiftId, sent)).created).toBe(created);
    for (const created of [true, false]) expect((await cashUp().closeShift(till.ctx, shiftId, close)).created).toBe(created);
    expect((await cashUp().recordCashMovement(till.ctx, shiftId, sent)).created).toBe(false);
    expect(await postingKeys(till)).toEqual([`drawer_cash:movement:${sent.movementId}`, `drawer_cash:variance:${shiftId}`]);
  });

  it("a fact is not recorded when its posting row cannot be, and a till without the port refuses", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    const broken: ShiftDrawerPostings = { postsFrom: () => Promise.resolve(START), booksStart: () => Promise.resolve(START), record: () => Promise.reject(new Error("no row")) };
    const unwired = new ShiftCashUpService(env!.app);
    for (const service of [cashUp(broken), unwired]) {
      await expect(service.recordCashMovement(till.ctx, shiftId, movement())).rejects.toThrow();
      await expect(service.closeShift(till.ctx, shiftId, closing(till, "1.00"))).rejects.toThrow();
    }
    const n = await admin.query(`SELECT 1 FROM shift_cash_movements WHERE shift_id = $1 UNION ALL SELECT 1 FROM shift_closes WHERE shift_id = $1`, [shiftId]);
    expect([n.rowCount, await postingKeys(till)]).toEqual([0, []]);
  });

  it("waits for the whole opening, its stock and then its ledger, and is offered after it in the order it had (RTV-92)", async () => {
    if (skipped()) return;
    const till = await waitingTill();
    const shiftId = await open(till);
    const [first, second] = [movement(), movement({ kind: "pay_in", reasonCode: "float_top_up" })];
    await cashUp().recordCashMovement(till.ctx, shiftId, first);
    await cashUp().recordCashMovement(till.ctx, shiftId, second);
    const recorded = await postingKeys(till);
    expect(recorded).toHaveLength(2);
    expect(await pull(till)).toEqual([]);
    const [stock, ledger] = await submitOpening(till, ["opening_stock", "opening_ledger"]);
    expect((await pull(till)).map((i) => i.kind)).toEqual(["opening_stock"]);
    await postOpening(till, stock!, "Stock Reconciliation");
    expect((await pull(till)).map((i) => i.kind)).toEqual(["opening_ledger"]);
    await postOpening(till, ledger!, "Journal Entry");
    expect((await pull(till)).map((i) => i.kind)).toEqual(["drawer_cash", "drawer_cash"]);
    expect(await postingKeys(till)).toEqual(recorded);
  });

  it("never offers a body that differs from the stored hash: it is re-offered, then rejected, and a repair leaves it so", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    await cashUp().recordCashMovement(till.ctx, shiftId, movement());
    await admin.query(`UPDATE erpnext_posting_status SET payload_hash = repeat('0', 64) WHERE tenant_id = $1`, [till.tenantId]);
    for (let i = 0; i < 7; i += 1) expect(await pull(till)).toEqual([]);
    const row = async () =>
      (await admin.query<{ id: string; status: string; cat: string }>(`SELECT id, status, rejection_category AS cat FROM erpnext_posting_status WHERE tenant_id = $1`, [till.tenantId])).rows[0]!;
    const rejected = await row();
    expect(rejected).toMatchObject({ status: "permanently_rejected", cat: "retry_budget_exhausted" });

    const repaired = await sendAgain(till, rejected.id);
    expect([repaired.repair.outcome, await row()]).toEqual(["still_failing", rejected]);
  });

  it("a refused fact goes out again with its key and body and the next version, as often as needed, and then posts", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    await cashUp().recordCashMovement(till.ctx, shiftId, movement());
    const [first] = await pull(till);
    expect(first!.resolutionVersion).toBe(1);
    await switchTo(till, false); // a shift that posts finishes posting
    const ack = { tenantId: till.tenantId, workItemRef: first!.workItemRef };
    const refused = { ...ack, outcome: "permanently_rejected", reason: { category: "closed_period", message: "closed" } } as const;
    const entry = { doctype: "Journal Entry", name: "JE-7" };

    await feed().ackOutcome({ ...refused, resolutionVersion: 1 });
    expect(await pull(till)).toEqual([]);
    expect((await sendAgain(till, first!.workItemRef)).repair.outcome).toBe("eligible_again");
    const [second] = await pull(till);
    expect(second).toEqual({ ...first, resolutionVersion: 2, itemCursor: second!.itemCursor });
    expect(BigInt(second!.itemCursor)).toBeGreaterThan(BigInt(first!.itemCursor));
    expect({ valid: validate(second), errors: validate.errors ?? [] }).toEqual({ valid: true, errors: [] });
    expect((await sendAgain(till, first!.workItemRef)).repair.outcome).toBe("no_op_echo");
    expect((await pull(till))[0]!.resolutionVersion).toBe(2);

    // A late refusal of the first offer changes nothing; the second offer's own refusal is recorded.
    expect((await feed().ackOutcome({ ...refused, resolutionVersion: 1 })).replayed).toBe(true);
    expect(await pull(till)).toHaveLength(1);
    await feed().ackOutcome({ ...refused, resolutionVersion: 2 });
    expect(await pull(till)).toEqual([]);

    // The entry an earlier offer made is the right one, however late its answer.
    await sendAgain(till, first!.workItemRef);
    expect((await feed().ackOutcome({ ...ack, outcome: "posted", documentRef: entry, resolutionVersion: 2 })).outcome.outcome).toBe("posted");
    expect((await feed().ackOutcome({ ...ack, outcome: "posted", documentRef: entry, resolutionVersion: 3 })).replayed).toBe(true);
    expect((await sendAgain(till, first!.workItemRef)).repair).toMatchObject({ outcome: "no_op_echo", resolvedDocumentRef: expect.stringContaining("JE-7") });
  });

  it("a late posted answer to an earlier offer is kept, also after the fact was refused again", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    await cashUp().recordCashMovement(till.ctx, shiftId, movement());
    const [item] = await pull(till);
    const ack = { tenantId: till.tenantId, workItemRef: item!.workItemRef };
    const refused = { ...ack, outcome: "permanently_rejected", reason: { category: "closed_period", message: "closed" } } as const;
    await feed().ackOutcome({ ...refused, resolutionVersion: 1 });
    await sendAgain(till, item!.workItemRef);
    await feed().ackOutcome({ ...refused, resolutionVersion: 2 });
    const posted = { ...ack, outcome: "posted", documentRef: { doctype: "Journal Entry", name: "JE-9" }, resolutionVersion: 1 } as const;
    expect(await feed().ackOutcome(posted)).toMatchObject({ replayed: false, outcome: { outcome: "posted", documentRef: { name: "JE-9" } } });
    expect((await feed().ackOutcome(posted)).replayed).toBe(true);
    await expect(feed().ackOutcome({ ...posted, documentRef: { doctype: "Journal Entry", name: "JE-10" } })).rejects.toThrow();
    const row = await admin.query(`SELECT status, document_ref, rejection_message FROM erpnext_posting_status WHERE id = $1`, [item!.workItemRef]);
    expect(row.rows).toEqual([{ status: "posted", document_ref: expect.stringContaining("JE-9"), rejection_message: null }]);
  });

  it("a spent retry budget starts again; a fact whose ERPNext entry must be looked at first is not sent", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    await cashUp().recordCashMovement(till.ctx, shiftId, movement());
    const [item] = await pull(till);
    const ack = { tenantId: till.tenantId, workItemRef: item!.workItemRef };
    for (let i = 0; i < 6; i += 1) await feed().ackOutcome({ ...ack, outcome: "failed_transient", resolutionVersion: 1 });
    expect(await pull(till)).toEqual([]);
    await sendAgain(till, item!.workItemRef);
    await feed().ackOutcome({ ...ack, outcome: "failed_transient", resolutionVersion: 2 });
    expect(await pull(till)).toHaveLength(1);

    const evidence = { outcome: "reconciliation_required", documentRef: { doctype: "Journal Entry", name: "JE-8" }, reason: { category: "other", message: "differs" } } as const;
    await feed().ackOutcome({ ...ack, ...evidence, resolutionVersion: 2 });
    const other = { doctype: "Journal Entry", name: "JE-9" };
    await expect(feed().ackOutcome({ ...ack, outcome: "posted", documentRef: other, resolutionVersion: 1 })).rejects.toThrow();
    expect((await sendAgain(till, item!.workItemRef)).repair.outcome).toBe("still_failing");
    expect(await pull(till)).toEqual([]);
    const audit = await admin.query(`SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'erpnext_reconciliation.posting.repaired' ORDER BY occurred_at`, [till.tenantId]);
    expect(audit.rows.map((r: { metadata: unknown }) => r.metadata)).toEqual([
      { outcome: "eligible_again", repair_kind: "re_post" },
      { outcome: "still_failing", repair_kind: "re_post", reason: "reconciliation_required" },
    ]);
  });

  it("only a caller of the fact's store may send it again", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    await cashUp().recordCashMovement(till.ctx, shiftId, movement());
    const [item] = await pull(till);
    await feed().ackOutcome({ tenantId: till.tenantId, workItemRef: item!.workItemRef, outcome: "permanently_rejected", reason: { category: "other", message: "x" } });
    await expect(sendAgain(await postingTill(), item!.workItemRef)).rejects.toThrow("not found");
    const elsewhere = { ...ownerContext(till), storeAccess: { kind: "specific", storeIds: [randomUUID()] } } as unknown as ResolvedContext;
    await expect(sendAgain(till, item!.workItemRef, elsewhere)).rejects.toThrow("not found");
    expect(await pull(till)).toEqual([]);
  });

  it("another tenant neither sees nor records a shop's facts", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const other = await postingTill();
    const shiftId = await open(till);
    const sent = movement();
    await cashUp().recordCashMovement(till.ctx, shiftId, sent);
    expect(await pull(other)).toEqual([]);
    const ref = { fact: "movement", id: sent.movementId } as const;
    await expect(inTenant(other, (c) => new ErpShiftDrawerPostings(true).record(c, other.tenantId, ref))).rejects.toThrow(/not stored to post/);
    expect(await postingKeys(other)).toEqual([]);
  });
});

describe("locks", () => {
  it("a posting shift waits for the feed lock before it locks its own row; another shift does not wait", async () => {
    if (skipped()) return;
    const till = await postingTill();
    const shiftId = await open(till);
    await expectWaitsForPostingFeedLock(admin, till.tenantId, () => cashUp().recordCashMovement(till.ctx, shiftId, movement({ amount: "1.00" })));

    const holder = await admin.connect();
    try {
      await holder.query("BEGIN");
      await lockPostingFeedSequence(holder, till.tenantId);
      const close = cashUp().closeShift(till.ctx, shiftId, closing(till, "1.00", { payOutTotal: "1.00", expectedCash: "499.00", variance: "-498.00" }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The waiting close holds no row lock, so the feed's holder can take the shift: no deadlock.
      await holder.query(`SELECT 1 FROM shifts WHERE shift_id = $1 FOR UPDATE NOWAIT`, [shiftId]);

      const silent = await newTill(till);
      const quiet = await open(silent, {}, cashUp(new ErpShiftDrawerPostings(false)));
      expect((await cashUp().recordCashMovement(silent.ctx, quiet, movement())).created).toBe(true);
      await holder.query("ROLLBACK");
      expect((await close).created).toBe(true);
    } finally {
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });
});

const ownerContext = (shop: Shop): ResolvedContext =>
  ({ userId: shop.userId, tenantId: shop.tenantId, storeId: null, isPlatformAdmin: false, source: "session", storeAccess: { kind: "all" } }) as unknown as ResolvedContext;
/** What the Console's "send again" does. */
const sendAgain = (shop: Shop, workItemRef: string, context = ownerContext(shop)) =>
  new ErpnextReconciliationService(env!.app, new MembershipRepository(env!.app)).repairPosting({
    tenantId: shop.tenantId,
    context,
    actorUserId: shop.userId,
    workItemRef,
  });
const callerOf = (shop: Shop): DrawerCashCaller => ({ tenantId: shop.tenantId, userId: shop.userId, context: ownerContext(shop), requestId: null });
const activation = (allowed = true): DrawerCashActivationService => new DrawerCashActivationService(env!.app, new MembershipRepository(env!.app), allowed);

async function heartbeat(shop: Shop, kinds: string[], minutesAgo = 0): Promise<void> {
  await admin.query(`DELETE FROM connector_health WHERE tenant_id = $1`, [shop.tenantId]);
  await admin.query(`DELETE FROM connector_registration WHERE tenant_id = $1`, [shop.tenantId]);
  await admin.query(
    `WITH reg AS (
       INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
       VALUES (gen_random_uuid(), $1::uuid, 'T', 'erp-' || $1::text || '.test', 'pilot', $2) RETURNING id)
     INSERT INTO connector_health (id, tenant_id, connector_registration_id, last_seen_at, accepted_work_item_kinds)
     SELECT gen_random_uuid(), $1::uuid, reg.id, now() - make_interval(mins => $4), $3::text[] FROM reg`,
    [shop.tenantId, shop.userId, kinds, minutesAgo],
  );
}

async function refusal(work: Promise<unknown>): Promise<unknown> {
  const err = await work.then(() => null, (e: unknown) => e);
  if (!(err instanceof HttpException)) throw new Error(`expected an HttpException, got ${String(err)}`);
  return [err.getStatus(), (err.getResponse() as { details?: { unmet: string[] } }).details?.unmet];
}

describe("the tenant's switch", () => {
  it("names everything that is missing, and stays off in this release", async () => {
    if (skipped()) return;
    const shop = await newShop();
    expect(await refusal(activation(DRAWER_CASH_POSTING_DEFAULT).setEnabled(callerOf(shop), true))).toEqual([
      409,
      ["not_in_this_release", "books_start_not_recorded", "connector_not_seen", "connector_version_unlisted"],
    ]);
    await booksStart(shop);
    await heartbeat(shop, ["drawer_cash"]);
    expect(await refusal(activation(false).setEnabled(callerOf(shop), true))).toEqual([409, ["not_in_this_release"]]);
    await heartbeat(shop, ["sale_post"]);
    expect(await refusal(activation().setEnabled(callerOf(shop), true))).toEqual([409, ["connector_version_unlisted"]]);
    await heartbeat(shop, ["drawer_cash"], 16);
    expect(await refusal(activation().setEnabled(callerOf(shop), true))).toEqual([409, ["connector_not_seen"]]);
    expect((await admin.query(`SELECT 1 FROM tenant_drawer_cash_settings WHERE tenant_id = $1`, [shop.tenantId])).rowCount).toBe(0);
  });

  it("goes on once ready and off at any time, one audit row for each change", async () => {
    if (skipped()) return;
    const shop = await newShop();
    await booksStart(shop);
    await heartbeat(shop, ["drawer_cash"]);
    expect(await activation().setEnabled(callerOf(shop), true)).toMatchObject({ enabled: true, changedBy: shop.userId, unmet: [] });
    await activation().setEnabled(callerOf(shop), true);
    const till = await newTill(shop);
    await cashUp().recordCashMovement(till.ctx, await open(till), movement());
    await heartbeat(shop, []);
    expect(await activation(false).setEnabled(callerOf(shop), false)).toMatchObject({ enabled: false });
    expect(await activation().getState(callerOf(shop))).toMatchObject({ enabled: false, unmet: ["connector_version_unlisted"] });
    const audit = await admin.query(`SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'drawer_cash.posting.update' ORDER BY id`, [shop.tenantId]);
    expect(audit.rows.map((r: { metadata: unknown }) => r.metadata)).toEqual([{ old: false, new: true }, { old: true, new: false }]);
  });

  it("only an owner or tenant_admin may read or change it", async () => {
    if (skipped()) return;
    const shop = await newShop();
    await admin.query(`UPDATE roles SET code = 'store_manager' WHERE tenant_id = $1`, [shop.tenantId]);
    expect(await refusal(activation().getState(callerOf(shop)))).toEqual([403, undefined]);
    expect(await refusal(activation().setEnabled(callerOf(shop), false))).toEqual([403, undefined]);
  });
});
