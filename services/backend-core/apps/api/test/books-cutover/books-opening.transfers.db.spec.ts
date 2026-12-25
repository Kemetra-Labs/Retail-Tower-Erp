/**
 * RTV-92 (RTV-31 slice 2b-2): goods that were on the way between two stores when the books started, against real Postgres
 * with the real Transfer service. Dispatches and receipts are written now and then dated back.
 *
 *   - which Transfers are on the way at the start, and with how much: received or closed short before and after it, two
 *     Transfers of one product, a dispatch just before midnight in the sending store's zone;
 *   - the owner must name exactly these, and the receiving store's opening must hold at least what was on the way;
 *   - both legs of such a Transfer are closed whenever its goods arrive, and its stock effects settle; one from the start
 *     on posts as before;
 *   - the delayed-transfer health does not count what waits on purpose.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { runWithTenantContext } from "@data-pulse-2/db";
import { Pool } from "pg";

import type { OpeningPreconditionDetails } from "../../src/books-cutover/books-opening.conditions";
import type { SubmitBooksCutoverBody } from "../../src/books-cutover/books-cutover.query";
import { BooksCutoverRefusedError, BooksCutoverService, type BooksCutoverBody } from "../../src/books-cutover/books-cutover.service";
import type { MembershipRepository } from "../../src/context/membership.repository";
import { transferErpAdapter } from "../../src/erp-sync/erpnext-posting/transfer-erp.adapter";
import { readShipmentTransferHealth, transfersOnTheWayAt } from "../../src/inventory";
import type { TransferBody } from "../../src/inventory/shipment-transfers/shipment-transfer.store";
import { ShipmentTransfersService, type TransferCaller } from "../../src/inventory/shipment-transfers/shipment-transfers.service";
import { startPgEnvOrSkip } from "../_helpers/device-module-app";
import { stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";
import { connector, openingBatch, seedOpeningTenant, START, type OpeningTenant } from "./__support__/opening-tenant";
import { erpReader } from "./__support__/ready-tenant";
import { setNoWriteOffLimit } from "../purchasing/__older-return-route";

/** Cairo is at UTC+3 on these days. */
const DAY_BEFORE = "2026-04-30T09:00:00Z";
const ON_START = "2026-05-01T09:00:00Z";

let env: PgTestEnv | null = null;
let admin: Pool;
let t: OpeningTenant;
const skipped = (): boolean => env === null;

beforeAll(async () => {
  env = await startPgEnvOrSkip("RTV-92 goods on the way");
  if (env !== null) admin = new Pool({ connectionString: env.adminUri });
}, 120_000);
afterAll(async () => {
  await admin?.end();
  if (env) await stopPgEnv(env);
});
beforeEach(async () => {
  if (skipped()) return;
  t = await seedOpeningTenant(admin);
  await admin.query(`INSERT INTO tenant_inventory_settings (tenant_id, shipment_transfers_enabled, updated_by) VALUES ($1, true, $2)`, [t.tenantId, t.actorId]);
  // RTV-46: one person closes short only when the tenant's write-off limit lets them.
  await setNoWriteOffLimit(admin, t.tenantId, t.actorId);
});

const owner = (): TransferCaller => ({
  tenantId: t.tenantId,
  userId: t.actorId,
  context: { userId: t.actorId, tenantId: t.tenantId, storeId: null, isPlatformAdmin: false, source: "session", storeAccess: { kind: "all" } },
});
/** The owner, of every store, whenever the service asks. */
const memberships = {
  findRoleCodeForUserInTenant: async () => "owner",
  findActiveMembership: async (userId: string) => ({ membershipId: userId, storeAccessKind: "all" }),
} as unknown as MembershipRepository;
const transfers = (): ShipmentTransfersService => new ShipmentTransfersService(env!.app, memberships, transferErpAdapter);
const submit = (body: SubmitBooksCutoverBody): Promise<BooksCutoverBody> =>
  new BooksCutoverService(env!.app, erpReader()).submit({ tenantId: t.tenantId, actorUserId: t.actorId, requestId: null, body });
const inTenant = <T>(work: Parameters<typeof runWithTenantContext<T>>[2]): Promise<T> =>
  runWithTenantContext(env!.app, { tenantId: t.tenantId, isPlatformAdmin: false }, work);

/** A Transfer from the first store to the second, dispatched at `at`. */
async function sent(at: string, quantities: readonly string[]): Promise<TransferBody> {
  const created = await transfers().create(owner(), {
    sourceStoreId: t.storeId,
    destinationStoreId: t.storeB,
    reason: null,
    lines: quantities.map((quantity, i) => ({ tenantProductRef: t.products[i]!, quantity, stockingUnit: "kg", trackingIdentityId: null })),
  });
  await transfers().approve(owner(), created.id, new Date("2099-01-01T00:00:00Z"));
  const body = await transfers().dispatch(owner(), created.id, null);
  await admin.query(`UPDATE shipment_transfers SET dispatched_at = $2 WHERE id = $1`, [body.id, at]);
  await admin.query(`UPDATE transfer_postings SET business_date = ($2::timestamptz AT TIME ZONE 'Africa/Cairo')::date WHERE transfer_id = $1`, [body.id, at]);
  return body;
}
async function received(transfer: TransferBody, quantity: string, at: string): Promise<string> {
  const { receipt } = await transfers().receive(owner(), transfer.id, {
    lines: [{ transferLineId: transfer.lines[0]!.id, quantity, disposition: "sellable", stockLocationId: null }],
    note: null,
  });
  await admin.query(`UPDATE shipment_transfer_receipts SET received_at = $2 WHERE id = $1`, [receipt.id, at]);
  return receipt.id;
}
async function closedShort(transfer: TransferBody, at: string): Promise<void> {
  await transfers().close(owner(), transfer.id, "lost");
  await admin.query(`UPDATE shipment_transfer_discrepancies SET approved_at = $2 WHERE transfer_id = $1`, [transfer.id, at]);
}

const onTheWay = async () =>
  (await inTenant((c) => transfersOnTheWayAt(c, t.tenantId, START))).map((x) => [x.transferId, x.lines.map((l) => l.quantity)]);
/** Every leg of a Transfer, and the states of its stock effects at the sending and the receiving store. */
const legs = async (transferId: string) =>
  (
    await admin.query<{ kind: string; status: string; closed: string | null }>(
      `SELECT p.kind, p.status, p.closed_reason AS closed FROM transfer_postings l JOIN erpnext_posting_status p ON p.id = l.intent_id
        WHERE l.transfer_id = $1 ORDER BY p.sequence`,
      [transferId],
    )
  ).rows;
const effects = async (transferId: string): Promise<string[]> =>
  (
    await admin.query<{ state: string }>(
      `SELECT i.state FROM inventory_effect_integration i JOIN stock_movements m ON m.id = i.effect_id
        WHERE m.transfer_group_id = $1 ORDER BY m.movement_type DESC, i.state`,
      [transferId],
    )
  ).rows.map((r) => r.state);
const dispatchRow = async (transferId: string): Promise<string> =>
  (await admin.query<{ id: string }>(`SELECT intent_id AS id FROM transfer_postings WHERE transfer_id = $1 AND receipt_id IS NULL`, [transferId])).rows[0]!.id;
const CLOSED_DISPATCH = { kind: "transfer_dispatch", status: "permanently_rejected", closed: "before_books_start" };

describe("what was on the way at the start", () => {
  it("counts what had left and not arrived, by each store's own day", async () => {
    if (skipped()) return;
    const never = await sent("2026-04-28T09:00:00Z", ["5", "2.5"]);
    const partly = await sent("2026-04-29T09:00:00Z", ["5"]);
    await received(partly, "2", DAY_BEFORE);
    await received(partly, "3", ON_START);
    const after = await sent("2026-04-29T10:00:00Z", ["4"]);
    await received(after, "4", ON_START);
    const shortLater = await sent("2026-04-29T11:00:00Z", ["3"]);
    await closedShort(shortLater, ON_START);
    // 23:59 on 30 April and 00:00 on 1 May in Cairo.
    const lastMinute = await sent("2026-04-30T20:59:59Z", ["1"]);
    await sent("2026-04-30T21:00:00Z", ["1"]);
    const arrived = await sent("2026-04-29T12:00:00Z", ["6"]);
    await received(arrived, "6", DAY_BEFORE);
    const shortBefore = await sent("2026-04-29T13:00:00Z", ["6"]);
    await closedShort(shortBefore, DAY_BEFORE);
    expect(await onTheWay()).toEqual([
      [never.id, expect.arrayContaining(["5", "2.5"])],
      [partly.id, ["3"]],
      [after.id, ["4"]],
      [shortLater.id, ["3"]],
      [lastMinute.id, ["1"]],
    ]);
  });

  it("a later change of the sending store's zone does not move the dispatch day", async () => {
    if (skipped()) return;
    const transfer = await sent("2026-04-30T20:59:59Z", ["1"]);
    await admin.query(`UPDATE stores SET timezone = 'Asia/Dubai' WHERE id = $1`, [t.storeId]);
    expect((await onTheWay()).map(([id]) => id)).toEqual([transfer.id]);
  });
});

describe("the submit", () => {
  const refusal = async (body: SubmitBooksCutoverBody): Promise<OpeningPreconditionDetails> => {
    const err: unknown = await submit(body).then(() => null, (e: unknown) => e);
    if (!(err instanceof BooksCutoverRefusedError)) throw err ?? new Error("expected a refusal");
    const details = err.details as OpeningPreconditionDetails;
    expect(details.unmet).toEqual(["transfers_on_the_way"]);
    return details;
  };

  it("wants every Transfer named, no other one, and enough stock for all of them together", async () => {
    if (skipped()) return;
    const [a, b] = [await sent(DAY_BEFORE, ["4"]), await sent(DAY_BEFORE, ["3"])];
    const later = await sent(ON_START, ["1"]);
    const missing = await refusal(openingBatch(t, {}, ["4", "7"]));
    expect(missing.transfersOnTheWay).toMatchObject([
      { transferId: a.id, sourceStoreId: t.storeId, destinationStoreId: t.storeB, lines: [{ productId: t.products[0], unit: "kg", quantity: "4" }] },
      { transferId: b.id },
    ]);
    expect(missing.shortStock).toEqual([]);
    for (const countedTransfers of [[a.id], [a.id, b.id, later.id], [a.id, a.id]]) {
      expect((await refusal(openingBatch(t, { countedTransfers }, ["4", "7"]))).transfersOnTheWay).toHaveLength(2);
    }
    expect(await refusal(openingBatch(t, { countedTransfers: [a.id, b.id] }, ["9", "6"]))).toMatchObject({
      transfersOnTheWay: [],
      shortStock: [{ storeId: t.storeB, productId: t.products[0], onTheWay: "7", opening: "6" }],
    });
    const body = await submit(openingBatch(t, { countedTransfers: [b.id, a.id] }, ["4", "7"]));
    expect(body.wait!.closedCount).toBe(2);
    const audit = await admin.query<{ metadata: object }>(`SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'books_cutover.batch_submitted'`, [t.tenantId]);
    expect(audit.rows[0]!.metadata).toMatchObject({ counted_transfer_ids: [b.id, a.id] });
  });

  it("the read lists them before the submit", async () => {
    if (skipped()) return;
    const transfer = await sent(DAY_BEFORE, ["4"]);
    const { wait } = await new BooksCutoverService(env!.app, erpReader()).read(t.tenantId);
    expect(wait).toMatchObject({ unmet: [], transfersOnTheWay: [{ transferId: transfer.id }] });
  });
});

describe("a Transfer from before the start", () => {
  it("never reaches ERPNext, whether its goods came before, during or after the wait, and its stock effects settle", async () => {
    if (skipped()) return;
    const old = await sent(DAY_BEFORE, ["6"]);
    const fresh = await sent(ON_START, ["1"]);
    await received(old, "1", ON_START);
    expect(await effects(old.id)).toEqual(["pending", "not_posted"]);
    await submit(openingBatch(t, { countedTransfers: [old.id] }));
    expect(await legs(old.id)).toEqual([CLOSED_DISPATCH]);
    expect(await effects(old.id)).toEqual(["erp_neutral", "erp_neutral"]);
    await received(old, "2", ON_START);
    await connector(env!, t.tenantId).postOpening();
    await received(old, "3", ON_START);
    expect(await legs(old.id)).toEqual([CLOSED_DISPATCH]);
    expect(await effects(old.id)).toEqual(["erp_neutral", "erp_neutral", "erp_neutral", "erp_neutral"]);
    expect((await transfers().get(owner(), old.id)).dispatchIntegrationState).toBe("erp_neutral");
    const { items } = await transfers().listReceipts(owner(), old.id, null, 10);
    expect(items.map((r) => r.integrationState)).toEqual(["erp_neutral", "erp_neutral", "erp_neutral"]);
    // The later one is offered, and its receipt follows it as before.
    expect(await connector(env!, t.tenantId).page()).toEqual([await dispatchRow(fresh.id)]);
    await connector(env!, t.tenantId).post(await dispatchRow(fresh.id));
    await received(fresh, "1", ON_START);
    expect(await legs(fresh.id)).toMatchObject([{ status: "posted" }, { kind: "transfer_receive", status: "pending", closed: null }]);
  });

  it("whose dispatch ERPNext had already posted: the receipt after the opening is history too", async () => {
    if (skipped()) return;
    const old = await sent(DAY_BEFORE, ["6"]);
    // Posted before the start date was recorded.
    await connector(env!, t.tenantId).post(await dispatchRow(old.id));
    await submit(openingBatch(t, { countedTransfers: [old.id] }));
    await received(old, "6", ON_START);
    expect(await legs(old.id)).toMatchObject([{ status: "posted", closed: null }, { ...CLOSED_DISPATCH, kind: "transfer_receive" }]);
    expect(await effects(old.id)).toEqual(["confirmed", "erp_neutral"]);
  });

  it("whose dispatch the Connector held at the submit and posts late: the document is kept, nothing else moves", async () => {
    if (skipped()) return;
    const old = await sent(DAY_BEFORE, ["6"]);
    const leg = await dispatchRow(old.id);
    await submit(openingBatch(t, { countedTransfers: [old.id] }));
    await connector(env!, t.tenantId).post(leg, "STE-LATE");
    await received(old, "6", ON_START);
    expect(await legs(old.id)).toEqual([CLOSED_DISPATCH]);
    expect(await effects(old.id)).toEqual(["erp_neutral", "erp_neutral"]);
    const { wait } = await new BooksCutoverService(env!.app, erpReader()).read(t.tenantId);
    expect(wait!.documentsBeforeStart).toMatchObject([{ name: "STE-LATE", kind: "transfer_dispatch", storeId: t.storeId }]);
  });

  it("whose effect names a document (refused, found in ERPNext) is closed without failing the submit", async () => {
    if (skipped()) return;
    const old = await sent(DAY_BEFORE, ["6"]);
    await connector(env!, t.tenantId).feed.ackOutcome({
      tenantId: t.tenantId,
      workItemRef: await dispatchRow(old.id),
      outcome: "reconciliation_required",
      reason: { category: "reconciliation_required", message: "found" },
      documentRef: { doctype: "Stock Entry", name: "STE-1" },
    });
    expect(await effects(old.id)).toEqual(["reconciliation_required"]);
    await submit(openingBatch(t, { countedTransfers: [old.id] }));
    expect(await effects(old.id)).toEqual(["erp_neutral"]);
    expect(await legs(old.id)).toEqual([CLOSED_DISPATCH]);
  });
});

it("the delayed-transfer health leaves out a leg that waits for the opening, and counts it again after", async () => {
  if (skipped()) return;
  const fresh = await sent(ON_START, ["1"]);
  const items = () => inTenant(async (c) => (await readShipmentTransferHealth((sql, params) => c.query(sql, params))).workItems);
  expect(await items()).toEqual([]);
  await submit(openingBatch(t));
  expect(await items()).toEqual([]);
  await admin.query(
    `UPDATE inventory_effect_integration i SET updated_at = now() - interval '3 days'
       FROM stock_movements m WHERE m.id = i.effect_id AND m.transfer_group_id = $1`,
    [fresh.id],
  );
  await connector(env!, t.tenantId).postOpening();
  // It could not post before, so its age counts from the end of the wait.
  const [item, ...others] = await items();
  expect([item!.state, others]).toEqual(["pending", []]);
  expect(item!.ageSeconds).toBeLessThan(600);
  // Offered with the rest, now that the opening is in.
  expect(await connector(env!, t.tenantId).page()).toEqual([await dispatchRow(fresh.id)]);
  expect(await legs(fresh.id)).toMatchObject([{ status: "pending" }]);
});
