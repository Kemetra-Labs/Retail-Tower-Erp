/**
 * RTV-167 — fixture for the console sales by product spec, on top of the RT-649 summary fixture
 * (tenants, stores, members and sessions). Its own sales are in August 2026, so no other seeded fact
 * reaches the figures. STORE_A_X is `Africa/Cairo` (UTC+3 in August), so 20:30Z is 23:30 on the same
 * day and 21:30Z is 00:30 on the next.
 *
 *   AUG_10      Milk 2 unit @10 + Milk 1 carton @100, cash 120
 *   AUG_10_MIX  Bread 3 unit @5 + "Loose candy" (no product) 1 @2, cash 7 + card 10
 *   AUG_10_LATE Milk 1 unit @10 at 23:30 Cairo, cash
 *   AUG_11_MID  Milk 1 unit @10 at 00:30 Cairo (the 11th), on the payer's account
 *   AUG_10_VOID Bread 100 unit, voided the same day: counted nowhere
 *   AUG_10_LATE_VOID Bread 4 unit @5, voided on the 12th: left out of the 10th
 *   RETURN      on the 12th: 1 Milk unit of AUG_10, cash 10
 *   STORE_A_Y / tenant B: one Milk sale each on the 10th.
 */
import type { PgTestEnv } from "../../_helpers/postgres-container";
import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A, TENANT_B } from "../../catalog/__support__/isolation-harness";
import { CASHIER, DEVICE_X, USER_MANAGER } from "./console-sales-fixture";
import { seedConsoleSalesSummaryFixture } from "./console-sales-summary-fixture";

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;

export const MILK = id("167c01");
export const BREAD = id("167c02");
const PAYER = id("167c03");
export const AUG_10 = id("167a01");
const AUG_10_MIX = id("167a02");
const AUG_10_LATE = id("167a03");
const AUG_11_MID = id("167a04");
const AUG_10_VOID = id("167a05");
const AUG_10_LATE_VOID = id("167a06");
const AUG_10_Y = id("167a07");
const AUG_10_B = "0b000000-0000-7000-8000-000000167d01";
const RETURN = id("167b01");

const HASH = "0".repeat(64);

interface Line {
  readonly name: string;
  readonly product?: string;
  readonly unit: string;
  readonly qty: number;
  readonly price: number;
}

interface Sale {
  readonly id: string;
  readonly at: string;
  readonly lines: readonly Line[];
  readonly tenders?: ReadonlyArray<readonly ["cash" | "card_external", number]>;
  readonly onAccount?: number;
  readonly tenantId?: string;
  readonly storeId?: string;
}

const milk = (qty: number, unit = "unit", price = 10): Line => ({ name: "Milk (printed)", product: MILK, unit, qty, price });
const bread = (qty: number): Line => ({ name: "Bread (printed)", product: BREAD, unit: "unit", qty, price: 5 });

async function seedSale(env: PgTestEnv, s: Sale): Promise<void> {
  const tenantId = s.tenantId ?? TENANT_A;
  const storeId = s.storeId ?? STORE_A_X;
  const total = s.lines.reduce((n, l) => n + l.qty * l.price, 0);
  await env.admin.query(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system,
        external_id, payload_hash, created_by, sync_status, device_id, tender_count, responsibility_count)
     SELECT $1, $2, $3, 'EGP', $4, $5::timestamptz, ($5::timestamptz AT TIME ZONE st.timezone)::date, 'rtv167-seed',
            $6, $7, $8, 'synced', $9, $10, $11
       FROM stores st WHERE st.id = $3`,
    [s.id, tenantId, storeId, total, s.at, `rtv167-${s.id}`, HASH, CASHIER, storeId === STORE_A_X ? DEVICE_X : null,
      s.tenders?.length ?? 0, s.onAccount === undefined ? 0 : 1],
  );
  for (const l of s.lines) {
    await env.admin.query(
      `INSERT INTO sale_lines
         (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit, tenant_product_ref)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'EGP', $6, $7, $8, $9)`,
      [s.id, tenantId, storeId, l.name, l.price, l.qty, l.qty * l.price, l.unit, l.product ?? null],
    );
  }
  let sequence = 0;
  for (const [method, amount] of s.tenders ?? []) {
    sequence += 1;
    await env.admin.query(
      `INSERT INTO sale_tenders (id, sale_id, tenant_id, store_id, method, amount, currency_code, sequence)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'EGP', $6)`,
      [s.id, tenantId, storeId, method, amount, sequence],
    );
  }
  if (s.onAccount !== undefined) {
    await env.admin.query(
      `INSERT INTO sale_responsibilities (id, tenant_id, store_id, sale_id, payer_id, amount, sequence)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 1)`,
      [tenantId, storeId, s.id, PAYER, s.onAccount],
    );
  }
}

async function seedVoid(env: PgTestEnv, saleId: string, businessDate: string): Promise<void> {
  await env.admin.query(
    `INSERT INTO sale_voids
       (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, 'rtv167-seed', $5, $6, $7)`,
    [saleId, TENANT_A, STORE_A_X, businessDate, `void-${saleId}`, HASH, CASHIER],
  );
}

/** One Milk unit of AUG_10 returned on the 12th, paid out in cash. */
async function seedMilkReturn(env: PgTestEnv): Promise<void> {
  await env.admin.query(
    `INSERT INTO sale_returns
       (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
        source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, $4, 1, '2026-08-12', 'EGP', 10, 'rtv167-seed', 'return-1', $5, $6)`,
    [RETURN, AUG_10, TENANT_A, STORE_A_X, HASH, USER_MANAGER],
  );
  await env.admin.query(
    `INSERT INTO sale_return_lines
       (id, return_id, sale_line_id, tenant_id, store_id, quantity, line_amount, returned_quantity_after)
     SELECT gen_random_uuid(), $1, l.id, l.tenant_id, l.store_id, 1, 10, 1
       FROM sale_lines l WHERE l.sale_id = $2 AND l.unit = 'unit'`,
    [RETURN, AUG_10],
  );
  await env.admin.query(
    `INSERT INTO sale_return_tenders (id, return_id, tenant_id, store_id, ordinal, method, amount)
     VALUES (gen_random_uuid(), $1, $2, $3, 0, 'cash', 10)`,
    [RETURN, TENANT_A, STORE_A_X],
  );
}

export async function seedSalesByProductFixture(env: PgTestEnv): Promise<void> {
  await seedConsoleSalesSummaryFixture(env);
  await env.admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
     VALUES ($1, $3, 'Milk 1L', 'standard', $4, $4), ($2, $3, 'Bread', 'standard', $4, $4)`,
    [MILK, BREAD, TENANT_A, CASHIER],
  );
  await env.admin.query(
    `INSERT INTO payer_account (id, tenant_id, store_id, category, display_name, external_ref, status)
     VALUES ($1, $2, $3, 'corporate', 'RTV-167 payer', 'CUST-167', 'active')`,
    [PAYER, TENANT_A, STORE_A_X],
  );
  const sales: readonly Sale[] = [
    { id: AUG_10, at: "2026-08-10T08:00:00Z", lines: [milk(2), milk(1, "carton", 100)], tenders: [["cash", 120]] },
    {
      id: AUG_10_MIX,
      at: "2026-08-10T09:00:00Z",
      lines: [bread(3), { name: "Loose candy", unit: "unit", qty: 1, price: 2 }],
      tenders: [["cash", 7], ["card_external", 10]],
    },
    { id: AUG_10_LATE, at: "2026-08-10T20:30:00Z", lines: [milk(1)], tenders: [["cash", 10]] },
    { id: AUG_11_MID, at: "2026-08-10T21:30:00Z", lines: [milk(1)], onAccount: 10 },
    { id: AUG_10_VOID, at: "2026-08-10T10:00:00Z", lines: [bread(100)], tenders: [["cash", 500]] },
    { id: AUG_10_LATE_VOID, at: "2026-08-10T11:00:00Z", lines: [bread(4)], tenders: [["cash", 20]] },
    { id: AUG_10_Y, at: "2026-08-10T12:00:00Z", storeId: STORE_A_Y, lines: [milk(7)], tenders: [["cash", 70]] },
    { id: AUG_10_B, at: "2026-08-10T12:00:00Z", tenantId: TENANT_B, storeId: STORE_B_X, lines: [{ name: "B thing", unit: "unit", qty: 9, price: 9 }], tenders: [["cash", 81]] },
  ];
  for (const sale of sales) await seedSale(env, sale);
  await seedVoid(env, AUG_10_VOID, "2026-08-10");
  await seedVoid(env, AUG_10_LATE_VOID, "2026-08-12");
  await seedMilkReturn(env);
}
