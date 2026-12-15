/**
 * RT-1837 — hand-checkable synthetic fixture for the per-cashier exception summary spec.
 *
 * Builds on the RT-562 console sales fixture (`console-sales-fixture.ts`: STORE_A_X in `Africa/Cairo`, STORE_A_Y in
 * UTC, S_DELETED, tenant B, every member and session; its own sales are in 2026) and adds facts in March 2027 only, so
 * every figure below is exact for the range 2027-03-01..2027-03-31. Cairo is UTC+2 in March 2027.
 *
 * STORE_A_X (sales on business date 2027-03-10 unless noted):
 *   OP_A  43 sales created: 2 voided by OP_A (approved voids, 2027-03-11), 1 voided by OP_D → receivedSales 40,
 *         voids 2 (+1 OP_A void on 2027-02-28, outside the range). Manual discounts: 4 received sales carry a
 *         discounted line, one of them two → discountedSales 4, manualDiscountLines 5 (a voided sale's discounted
 *         line is not counted). Returns processed: 2. Manager approvals granted: 3 counted (2027-03-05, 2027-03-06 and
 *         2027-02-28T22:30Z = Cairo 03-01); NOT counted: 2027-03-31T22:30Z (Cairo 04-01), a `recovery.*` approval and
 *         a `manager_approval.refused`. Shifts opened: SHIFT_A1 (normal close by OP_A, variance +12.50 EGP) and
 *         SHIFT_A2 (a manager's force close, `shift_forced_closes`) → forcedCloses 1 / shiftsClosed 2, closesWithVariance
 *         1 / countedCloses 1, absVariance EGP 12.5000.
 *   OP_B  33 sales: 2 voided by OP_B (approved) and 1 legacy void (no requester: its recording user OP_B) →
 *         receivedSales 30 (exactly the floor), voids 3. Opened SHIFT_B1, which OP_C closed as a counted FORCED close
 *         with variance -5.00 → OP_B forcedCloses 1 / shiftsClosed 1; countedCloses 0 (rate null: no denominator).
 *   OP_C  30 sales, 1 voided by OP_C → receivedSales 29 (below the floor), voids 1 → every rate null. Closed SHIFT_B1: countedCloses 1, closesWithVariance 1,
 *         absVariance EGP 5.0000.
 *   OP_D  no sale; 1 void (of an OP_A sale) → present, every rate null.
 *   Store X medians (eligible: OP_A, OP_B): voids 0.0750, returnsProcessed 0.0250, discountedSales 0.0500,
 *   managerApprovals 0.0375, forcedCloses 0.7500, closesWithVariance 1.0000 (OP_A only; OP_C is below the floor).
 *
 * STORE_A_Y (UTC, business date 2027-03-15): OP_A 33 sales / 3 voided, OP_B 36 / 6 voided, OP_E 30 / 0 → void rates
 * 0.1000, 0.2000, 0.0000; median 0.1000 (odd count).
 *
 * Tenant B: OP_BT 40 sales at STORE_B_X (never visible to tenant A).
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it. IDs use the `1837` mnemonic (hex only).
 */
import { createHash } from "node:crypto";

import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { ShiftCashUpRepository } from "../../../src/pos-shifts/shift-cash-up.repository";
import type { PgTestEnv } from "../../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A, TENANT_B } from "../../catalog/__support__/isolation-harness";
import { DEVICE_X, seedConsoleSalesFixture, USER_MANAGER } from "./console-sales-fixture";

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;

export const OP_A = id("1837a1");
export const OP_B = id("1837a2");
export const OP_C = id("1837a3");
export const OP_D = id("1837a4");
export const OP_E = id("1837a5");
export const OP_BT = "0b000000-0000-7000-8000-0000001837b1";
const DEVICE_X2 = id("1837d1");
const SHIFT_A1 = id("1837c1");
const SHIFT_A2 = id("1837c2");
const SHIFT_B1 = id("1837c3");

export const MARCH = { from: "2027-03-01", to: "2027-03-31" } as const;
const ZERO_HASH = "0".repeat(64);
const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

interface SalesBatch {
  readonly tenantId?: string;
  readonly storeId: string;
  readonly operator: string;
  readonly count: number;
  readonly businessDate: string;
  readonly tag: string;
}

/** `count` plain sales (one undiscounted line each); returns their ids in creation order. */
async function seedSales(admin: Pool, b: SalesBatch): Promise<string[]> {
  const tenantId = b.tenantId ?? TENANT_A;
  const r = await admin.query<{ id: string }>(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
        source_system, external_id, payload_hash, created_by, sync_status, tender_count)
     SELECT gen_random_uuid(), $1, $2, 'EGP', 10.00, ($5::date + time '10:00') AT TIME ZONE 'UTC', $5::date,
            'rt1837-seed', $6 || '-' || g, $3, $4, 'synced', 0
       FROM generate_series(1, $7::int) AS g
     RETURNING id::text AS id`,
    [tenantId, b.storeId, ZERO_HASH, b.operator, b.businessDate, b.tag, b.count],
  );
  const ids = r.rows.map((row) => row.id);
  await admin.query(
    `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit)
     SELECT gen_random_uuid(), s, $2, $3, 'Widget', 10.00, 'EGP', 1, 10.00, 'unit' FROM unnest($1::uuid[]) AS s`,
    [ids, tenantId, b.storeId],
  );
  return ids;
}

/** A manual 10% discount line on each sale (`discount_*` all set, as `pos-sales/sales.yaml` 1.30.0-draft records it). */
async function seedDiscountLines(admin: Pool, saleIds: readonly string[], storeId: string): Promise<void> {
  await admin.query(
    `INSERT INTO sale_lines
       (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit,
        discount_kind, discount_value, discount_amount, discount_reason_code, discount_authority_source,
        discount_approver_role)
     SELECT gen_random_uuid(), s, $2, $3, 'Discounted', 10.00, 'EGP', 1, 9.00, 'unit',
            'percent', 10, 1.00, 'near_expiry_or_damaged', 'manager_session', 'manager'
       FROM unnest($1::uuid[]) AS s`,
    [saleIds, TENANT_A, storeId],
  );
}

interface SeedVoid {
  readonly saleId: string;
  readonly storeId: string;
  readonly businessDate: string;
  /** null: a pre-approval void (no requester recorded). */
  readonly requester: string | null;
  readonly createdBy: string;
}

async function seedVoid(admin: Pool, v: SeedVoid): Promise<void> {
  const approved = v.requester !== null;
  await admin.query(
    `INSERT INTO sale_voids
       (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by,
        approval_id, approved_by_user_id, requested_by_user_id, approval_policy_version, approved_at, void_business_date)
     VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4::date, 'rt1837-seed', 'void-' || $1::text, $5, $6,
             CASE WHEN $8 THEN gen_random_uuid() END, CASE WHEN $8 THEN $9::uuid END, $7::uuid,
             CASE WHEN $8 THEN 'rt530-v1' END, CASE WHEN $8 THEN $4::date + time '12:00' END, CASE WHEN $8 THEN $4::date END)`,
    [v.saleId, TENANT_A, v.storeId, v.businessDate, ZERO_HASH, v.createdBy, v.requester, approved, USER_MANAGER],
  );
}

async function seedReturn(admin: Pool, saleId: string, operator: string, seq: number): Promise<void> {
  await admin.query(
    `INSERT INTO sale_returns
       (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
        source_system, external_id, payload_hash, created_by)
     VALUES (gen_random_uuid(), $1::uuid, $2, $3, $4, '2027-03-12', 'EGP', 10.00, 'rt1837-seed', 'ret-' || $1::text, $5, $6)`,
    [saleId, TENANT_A, STORE_A_X, seq, ZERO_HASH, operator],
  );
}

async function seedAudit(admin: Pool, actor: string, action: string, occurredAt: string, actionKind: string): Promise<void> {
  await admin.query(
    `INSERT INTO audit_events (id, occurred_at, actor_user_id, tenant_id, store_id, action, metadata)
     VALUES (gen_random_uuid(), $1::timestamptz, $2, $3, $4, $5, $6::jsonb)`,
    [occurredAt, actor, TENANT_A, STORE_A_X, action, JSON.stringify({ action_kind: actionKind, subject_ref: "s-1", approval_id: "a-1", reason_code: "price_check" })],
  );
}

const repo = new ShiftCashUpRepository();
const SCOPE_X = { tenantId: TENANT_A, storeId: STORE_A_X, deviceId: DEVICE_X };

/** A cash-up shift opened by `opener` and closed (counted) by `closer`; opening 500.00, cash sales 100.00. */
async function seedCountedClose(app: Pool, s: { shiftId: string; opener: string; closer: string; closedAt: string; counted: string; variance: string; kind: "normal" | "forced" }): Promise<void> {
  await runWithTenantContext(app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (c) => {
    const opened = await repo.insertShift(c, SCOPE_X, {
      shiftId: s.shiftId,
      openedAt: new Date(Date.parse(s.closedAt) - 8 * 3_600_000).toISOString(),
      openingUserId: s.opener,
      currencyCode: "EGP",
      openingFloat: "500.00",
      recordedByUserId: s.opener,
      payloadHash: digest(`open:${s.shiftId}`),
    });
    if (opened.kind !== "inserted") throw new Error(`open ${s.shiftId}: ${opened.kind}`);
    await repo.insertClose(c, opened.shift, {
      closedAt: s.closedAt,
      closingUserId: s.closer,
      closeKind: s.kind,
      forcedReason: s.kind === "forced" ? "Drawer stuck" : null,
      openingFloat: "500.00",
      cashSalesTotal: "100.00",
      cashRefundsTotal: "0.00",
      payInTotal: "0.00",
      payOutTotal: "0.00",
      expectedCash: "600.00",
      countedCash: s.counted,
      variance: s.variance,
      saleCount: 7,
      cashRefundReturnRefs: [],
      varianceApprovedByUserId: null,
      recordedByUserId: s.closer,
      payloadHash: digest(`close:${s.shiftId}`),
    });
  });
}

/** A legacy shift opened by `opener`, force-closed by a manager (not counted, `shift_forced_closes`). */
async function seedManagerForceClose(admin: Pool, shiftId: string, opener: string, closedAt: string): Promise<void> {
  await admin.query(
    `INSERT INTO shifts (shift_id, tenant_id, store_id, opening_cashier_user_id, opening_device_id, opened_at)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz - interval '8 hours')`,
    [shiftId, TENANT_A, STORE_A_X, opener, DEVICE_X, closedAt],
  );
  await admin.query(
    `INSERT INTO shift_forced_closes
       (shift_id, tenant_id, store_id, opening_device_id, closed_from_device_id, closed_by_user_id, closed_at,
        forced_reason, payload_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, 'Cashier left without closing', decode(repeat('ab', 32), 'hex'))`,
    [shiftId, TENANT_A, STORE_A_X, DEVICE_X, DEVICE_X2, USER_MANAGER, closedAt],
  );
  await admin.query(`UPDATE shifts SET lifecycle_state = 'closed_forced' WHERE shift_id = $1`, [shiftId]);
}

export async function seedCashierExceptionsFixture(env: PgTestEnv): Promise<void> {
  await seedConsoleSalesFixture(env);
  const admin = env.admin;
  await admin.query(
    `INSERT INTO users (id, email) VALUES ($1, 'rt1837-a@example.test'), ($2, 'rt1837-b@example.test'),
       ($3, 'rt1837-c@example.test'), ($4, 'rt1837-d@example.test'), ($5, 'rt1837-e@example.test'),
       ($6, 'rt1837-bt@example.test')`,
    [OP_A, OP_B, OP_C, OP_D, OP_E, OP_BT],
  );
  await admin.query(`INSERT INTO devices (id, tenant_id, store_id, token_hash, label) VALUES ($1, $2, $3, $4, 'till-x2')`, [
    DEVICE_X2,
    TENANT_A,
    STORE_A_X,
    "2".repeat(64),
  ]);

  // ---- STORE_A_X --------------------------------------------------------------------------------------------
  const a = await seedSales(admin, { storeId: STORE_A_X, operator: OP_A, count: 43, businessDate: "2027-03-10", tag: "xa" });
  await seedVoid(admin, { saleId: a[0]!, storeId: STORE_A_X, businessDate: "2027-03-11", requester: OP_A, createdBy: OP_A });
  await seedVoid(admin, { saleId: a[1]!, storeId: STORE_A_X, businessDate: "2027-03-11", requester: OP_A, createdBy: OP_A });
  await seedVoid(admin, { saleId: a[2]!, storeId: STORE_A_X, businessDate: "2027-03-20", requester: OP_D, createdBy: OP_D });
  await seedDiscountLines(admin, [a[0]!, a[3]!, a[4]!, a[5]!, a[6]!, a[6]!], STORE_A_X);
  await seedReturn(admin, a[10]!, OP_A, 1);
  await seedReturn(admin, a[11]!, OP_A, 1);
  for (const [at, action, kind] of [
    ["2027-03-05T09:00:00Z", "manager_approval.granted", "cart.discount"],
    ["2027-03-06T09:00:00Z", "manager_approval.granted", "sale.void"],
    ["2027-02-28T22:30:00Z", "manager_approval.granted", "sale.void"],
    ["2027-03-31T22:30:00Z", "manager_approval.granted", "sale.void"],
    ["2027-03-07T09:00:00Z", "manager_approval.granted", "recovery.cancel_attempt"],
    ["2027-03-08T09:00:00Z", "manager_approval.refused", "sale.void"],
  ] as const) {
    await seedAudit(admin, OP_A, action, at, kind);
  }
  // An OP_A sale of February voided on 2027-02-28: outside the range on both sides.
  const feb = await seedSales(admin, { storeId: STORE_A_X, operator: OP_A, count: 1, businessDate: "2027-02-27", tag: "xa-feb" });
  await seedVoid(admin, { saleId: feb[0]!, storeId: STORE_A_X, businessDate: "2027-02-28", requester: OP_A, createdBy: OP_A });

  const b = await seedSales(admin, { storeId: STORE_A_X, operator: OP_B, count: 33, businessDate: "2027-03-10", tag: "xb" });
  await seedVoid(admin, { saleId: b[0]!, storeId: STORE_A_X, businessDate: "2027-03-10", requester: OP_B, createdBy: OP_B });
  await seedVoid(admin, { saleId: b[1]!, storeId: STORE_A_X, businessDate: "2027-03-10", requester: OP_B, createdBy: OP_B });
  await seedVoid(admin, { saleId: b[2]!, storeId: STORE_A_X, businessDate: "2027-03-10", requester: null, createdBy: OP_B });

  const c = await seedSales(admin, { storeId: STORE_A_X, operator: OP_C, count: 30, businessDate: "2027-03-10", tag: "xc" });
  await seedVoid(admin, { saleId: c[0]!, storeId: STORE_A_X, businessDate: "2027-03-10", requester: OP_C, createdBy: OP_C });

  await seedCountedClose(env.app, { shiftId: SHIFT_A1, opener: OP_A, closer: OP_A, closedAt: "2027-03-10T18:00:00Z", counted: "612.50", variance: "12.50", kind: "normal" });
  await seedCountedClose(env.app, { shiftId: SHIFT_B1, opener: OP_B, closer: OP_C, closedAt: "2027-03-11T18:00:00Z", counted: "595.00", variance: "-5.00", kind: "forced" });
  await seedManagerForceClose(admin, SHIFT_A2, OP_A, "2027-03-12T18:00:00Z");

  // ---- STORE_A_Y --------------------------------------------------------------------------------------------
  for (const [operator, count, voided, tag] of [
    [OP_A, 33, 3, "ya"],
    [OP_B, 36, 6, "yb"],
    [OP_E, 30, 0, "ye"],
  ] as const) {
    const ids = await seedSales(admin, { storeId: STORE_A_Y, operator, count, businessDate: "2027-03-15", tag });
    for (const saleId of ids.slice(0, voided)) {
      await seedVoid(admin, { saleId, storeId: STORE_A_Y, businessDate: "2027-03-15", requester: operator, createdBy: operator });
    }
  }

  // ---- Tenant B ---------------------------------------------------------------------------------------------
  await seedSales(admin, { tenantId: TENANT_B, storeId: STORE_B_X, operator: OP_BT, count: 40, businessDate: "2027-03-10", tag: "bt" });
  await admin.query(`ANALYZE sales`);
}
