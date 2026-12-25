/**
 * RTV-101 — void cash on the admin shift-close reads
 * (`shift-closes.openapi.yaml` 1.4.0-draft) over HTTP against real Postgres.
 *
 * Proves: a close with a zero variance and one exception is found by
 * `needs_review` (a variance filter never shows it); `voidCashReported` tells
 * an old till's close from one that said there was none; the detail lists every
 * line, and its findings follow what the server holds at the read, so a sale
 * that arrives after the close corrects them. Every body fits the contract.
 */
import "reflect-metadata";

import { runWithTenantContext } from "@data-pulse-2/db";

import type { VoidCash, VoidPayoutOutcome } from "../../src/pos-shifts/shift-void-cash";
import { claimVoids, insertVoidLines } from "../../src/pos-shifts/shift-void-cash.repository";
import { ShiftClosesModule } from "../../src/shift-closes/shift-closes.module";
import { scopedHttpHarness } from "../_helpers/scoped-http-harness";
import { SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { APPROVER_A, CASHIER_A, SCOPE_AX, SCOPE_AY, USER_MANAGER, seedClose, seedShiftCloseFixture } from "./__support__/shift-close-fixture";

const LIST = "/api/v1/shift-closes";
const id = (n: string): string => `0a000000-0000-7000-8000-00001010${n}`;
const OLD_TILL = id("0aa1");
const NO_VOIDS = id("0aa2");
const CLAIMED = id("0aa3");
const HIDDEN = id("0aa4");
const VARIANCE = id("0aa5");
const NO_TENDERS = id("0aa6");
const HONEST = id("0aa7");
const SALE_PAID = id("0ba1");
const SALE_LATE = id("0ba2");
const VOID_PAID = id("0ca1");
const SALE_NO_TENDERS = id("0ba3");
const SALE_ACCEPTED = id("0ba4");
const SALE_OTHER_STORE = id("0ba5");
const SALE_OTHER_SOURCE = id("0ba6");
const VOID_NO_TENDERS = id("0ca3");
const VOID_ACCEPTED = id("0ca4");
const APPROVAL = id("0da1");
const WINDOW = { closed_from: "2026-12-01T00:00:00Z", page_size: 50 };

const BALANCED = { opening: 50_000, sales: 100_000, refunds: 5_000, payIn: 0, payOut: 0, counted: 145_000 };
const exceptionFor = (saleExternalId: string): VoidCash["exceptions"][number] => ({
  saleExternalId,
  amount: "50.00",
  reason: "void_refused",
  paidAt: "2026-12-01T12:00:00Z",
  approvalId: APPROVAL,
  approvedByUserId: APPROVER_A,
  requestedByUserId: CASHIER_A,
});

const h = scopedHttpHarness({
  label: "RTV-101 shift-closes void cash",
  contractId: "shift-closes.openapi",
  module: ShiftClosesModule,
  seed: async (env) => {
    await seedShiftCloseFixture(env);
    const at = (hour: number): string => `2026-12-01T${String(hour).padStart(2, "0")}:00:00.000Z`;
    await seedClose(env.app, { shiftId: OLD_TILL, scope: SCOPE_AX, closedAt: at(10), amounts: BALANCED });
    await seedClose(env.app, { shiftId: NO_VOIDS, scope: SCOPE_AX, closedAt: at(11), amounts: BALANCED, voidCashReported: true });
    await seedClose(env.app, { shiftId: CLAIMED, scope: SCOPE_AX, closedAt: at(12), amounts: BALANCED, voidCashReported: true });
    await seedClose(env.app, { shiftId: HIDDEN, scope: SCOPE_AX, closedAt: at(13), approverId: USER_MANAGER, amounts: BALANCED, voidCashReported: true });
    await seedClose(env.app, { shiftId: VARIANCE, scope: SCOPE_AX, closedAt: at(14), approverId: USER_MANAGER, amounts: { ...BALANCED, counted: 144_000 } });
    await seedClose(env.app, { shiftId: NO_TENDERS, scope: SCOPE_AX, closedAt: at(15), amounts: BALANCED, voidCashReported: true });
    await seedClose(env.app, { shiftId: HONEST, scope: SCOPE_AX, closedAt: at(16), amounts: BALANCED, voidCashReported: true });
    await seedSale(SALE_PAID, "pos-pulse:paid", VOID_PAID);
    await seedSale(SALE_NO_TENDERS, "pos-pulse:no-tenders", VOID_NO_TENDERS, { tenders: false });
    await seedSale(SALE_ACCEPTED, "pos-pulse:accepted", VOID_ACCEPTED);
    await seedSale(SALE_OTHER_STORE, "pos-pulse:other-store", null, { scope: SCOPE_AY });
    await seedSale(SALE_OTHER_SOURCE, "import:1", null, { source: "import" });
    await lines(NO_TENDERS, { payouts: [{ voidRef: VOID_NO_TENDERS, amount: "50.00" }], exceptions: [] }, ["claimed_tenders_unknown"]);
    const once = (saleExternalId: string, approvalId: string): VoidCash["exceptions"][number] => ({
      ...exceptionFor(saleExternalId),
      approvalId,
      approvedByUserId: USER_MANAGER,
    });
    const honest = [
      once("pos-pulse:accepted", id("0da2")),
      once("pos-pulse:other-store", id("0da3")),
      once("import:1", id("0da4")),
    ];
    await lines(HONEST, { payouts: [], exceptions: honest }, []);
    await lines(CLAIMED, { payouts: [{ voidRef: VOID_PAID, amount: "50.00" }], exceptions: [] }, ["claimed"]);
    await lines(
      HIDDEN,
      { payouts: [{ voidRef: VOID_PAID, amount: "50.00" }], exceptions: [exceptionFor("pos-pulse:late"), exceptionFor("pos-pulse:paid")] },
      ["unresolved"],
    );

    async function lines(shiftId: string, voids: VoidCash, outcomes: VoidPayoutOutcome[]): Promise<void> {
      const close = { shiftId, tenantId: SCOPE_AX.tenantId, storeId: SCOPE_AX.storeId };
      await runWithTenantContext(env.app, { tenantId: SCOPE_AX.tenantId, isPlatformAdmin: false }, async (client) => {
        await claimVoids(client, close, voids.payouts.map((payout) => payout.voidRef));
        await insertVoidLines(client, close, { voids, outcomes });
      });
    }
  },
});
const skip = (): boolean => h.skipped();

interface SaleOver {
  readonly scope?: typeof SCOPE_AX;
  readonly source?: string;
  readonly tenders?: boolean;
}

/** A 50.00 EGP cash sale of the shift's terminal, voided when `voidId` is given. */
async function seedSale(saleId: string, externalId: string, voidId: string | null, over: SaleOver = {}): Promise<void> {
  const db = h.env().admin;
  const at = over.scope ?? SCOPE_AX;
  const scope = [at.tenantId, at.storeId];
  await db.query(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
        source_system, external_id, payload_hash, created_by, device_id, tender_count)
     VALUES ($1, $2, $3, 'EGP', 50, now(), current_date, $8, $4, $5, $6, $7, $9)`,
    [saleId, ...scope, externalId, "b".repeat(64), CASHIER_A, at.deviceId, over.source ?? "pos-pulse", over.tenders === false ? 0 : 1],
  );
  if (over.tenders !== false) {
    await db.query(
      `INSERT INTO sale_tenders (id, sale_id, tenant_id, store_id, method, amount, currency_code)
       VALUES (gen_random_uuid(), $1, $2, $3, 'cash', 50, 'EGP')`,
      [saleId, ...scope],
    );
  }
  if (voidId === null) return;
  await db.query(
    `INSERT INTO sale_voids
       (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, $4, current_date, 'pos-pulse', $5, $6, $7)`,
    [voidId, saleId, ...scope, `void-${voidId}`, "c".repeat(64), CASHIER_A],
  );
}

interface Item {
  readonly shiftId: string;
  readonly voidCashReported: boolean;
  readonly voidCashToCheck: boolean;
}

async function list(query: Record<string, string>): Promise<Item[]> {
  const res = await h.get(LIST, SES_OWNER_ALL, { ...WINDOW, ...query }).expect(200);
  h.conforms("ShiftClosePage", res.body);
  return res.body.items as Item[];
}

async function detail(shiftId: string): Promise<{ voidCashLines: Array<Record<string, unknown>> }> {
  const res = await h.get(`${LIST}/${shiftId}`, SES_OWNER_ALL).expect(200);
  h.conforms("ShiftCloseDetail", res.body);
  return res.body;
}

describe("RTV-101 shift-closes — the list", () => {
  it("needs_review finds the balanced close with void cash to check, and the one with a variance", async () => {
    if (skip()) return;
    expect((await list({ needs_review: "true" })).map((item) => item.shiftId)).toEqual([HONEST, NO_TENDERS, VARIANCE, HIDDEN]);
    // What the Console sends today hides it.
    expect((await list({ min_abs_variance: "0.01" })).map((item) => item.shiftId)).toEqual([VARIANCE]);
  });

  it("an approver of the variance does not clear the void cash: needs_review keeps the close under not_approved", async () => {
    if (skip()) return;
    // HIDDEN and VARIANCE both recorded an approver.
    const ids = async (query: Record<string, string>): Promise<string[]> => (await list(query)).map((item) => item.shiftId);
    expect(await ids({ needs_review: "true", approval: "not_approved" })).toEqual([HONEST, NO_TENDERS, HIDDEN]);
    // Without needs_review the filter means what it always did.
    expect(await ids({ approval: "not_approved" })).not.toContain(HIDDEN);
    expect(await ids({ needs_review: "true", approval: "approved" })).toEqual([VARIANCE, HIDDEN]);
  });

  it("without the filter (or with false) every close is listed, each saying what it reported", async () => {
    if (skip()) return;
    for (const query of [{}, { needs_review: "false" }]) {
      const items = await list(query);
      expect(items.map((item) => [item.shiftId, item.voidCashReported, item.voidCashToCheck])).toEqual([
        [HONEST, true, true],
        [NO_TENDERS, true, true],
        [VARIANCE, false, false],
        [HIDDEN, true, true],
        [CLAIMED, true, false],
        [NO_VOIDS, true, false],
        [OLD_TILL, false, false],
      ]);
    }
  });

  it("refuses another value with 400", async () => {
    if (skip()) return;
    const res = await h.get(LIST, SES_OWNER_ALL, { needs_review: "yes" });
    expect(res.status).toBe(400);
    h.conforms("Error", res.body);
  });
});

describe("RTV-101 shift-closes — the detail", () => {
  it("a claimed payout has nothing found against it", async () => {
    if (skip()) return;
    expect((await detail(CLAIMED)).voidCashLines).toEqual([
      expect.objectContaining({ kind: "payout", voidRef: VOID_PAID, saleId: SALE_PAID, amount: "50.00", outcome: "claimed", findings: [] }),
    ]);
    expect((await detail(OLD_TILL)).voidCashLines).toEqual([]);
  });

  it("a payout of a sale sent without its tenders says so", async () => {
    if (skip()) return;
    expect((await detail(NO_TENDERS)).voidCashLines).toEqual([
      expect.objectContaining({ saleId: SALE_NO_TENDERS, outcome: "claimed_tenders_unknown", findings: ["tenders_unknown"] }),
    ]);
  });

  it("an exception a manager approved once, for a void accepted since, has no finding; another store's or source's sale is unknown", async () => {
    if (skip()) return;
    const found = (await detail(HONEST)).voidCashLines.map((line) => [line["saleId"], line["findings"]]);
    expect(found).toEqual([
      [SALE_ACCEPTED, []],
      [null, ["sale_unknown"]],
      [null, ["sale_unknown"]],
    ]);
  });

  it("lists every line with what the server finds, and a sale that arrives later corrects it", async () => {
    if (skip()) return;
    const [payout, late, paid] = (await detail(HIDDEN)).voidCashLines;
    expect(payout).toMatchObject({ outcome: "unresolved", findings: ["void_already_paid"] });
    expect(late).toEqual({
      kind: "exception",
      amount: "50.00",
      saleId: null,
      voidRef: null,
      outcome: null,
      saleExternalId: "pos-pulse:late",
      reason: "void_refused",
      paidAt: "2026-12-01T12:00:00.000Z",
      approvalId: APPROVAL,
      approvedByUserId: APPROVER_A,
      requestedByUserId: CASHIER_A,
      findings: ["sale_unknown", "approver_unverified", "approval_reused"],
    });
    expect(paid).toMatchObject({ saleId: SALE_PAID, findings: ["void_already_paid", "approver_unverified", "approval_reused"] });

    await seedSale(SALE_LATE, "pos-pulse:late", null);
    expect((await detail(HIDDEN)).voidCashLines[1]).toMatchObject({
      saleId: SALE_LATE,
      findings: ["void_missing", "approver_unverified", "approval_reused"],
    });
  });
});
