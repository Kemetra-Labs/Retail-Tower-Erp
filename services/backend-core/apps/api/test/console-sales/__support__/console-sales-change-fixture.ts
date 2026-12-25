/**
 * RTV-145 — a made-up shop with a known cause, on top of the RT-562 console sales fixture.
 *
 * STORE_Q (tenant A, granted to nobody specifically) sells around today: its timezone is chosen so its
 * local time is near noon while the suite runs, and every date is relative to its local date.
 *   previous period (today-14 .. today-8): 40 receipts of 100.00 = 4000.00 on today-10:
 *       30 of one Milk (100.00), 10 of one Bread (100.00)
 *   period (today-7 .. today-1): 32 receipts of 80.00 = 2560.00 on today-3: 32 of one Milk (80.00);
 *       Bread is gone. So change -1440.00 = receipts -800.00 + basket -640.00.
 *   beside: one voided sale of 80.00 on today-3, one return of 80.00 on today-2, and one sale on
 *       today (not a full day: left out). An old sale on today-60 makes both lengths comparable.
 * A till of STORE_Q was last heard from two days before today.
 *
 * STORE_R (same timezone) is for the edges: one sale of its own amount on each of today, -1, -7, -8,
 * -14 and -15; a USD sale on -1 and on -8; a legacy refund just after local midnight at the start of
 * the period and one just before it; a till heard yesterday.
 */
import { hashToken } from "@data-pulse-2/auth";
import type { Pool } from "pg";

import type { PgTestEnv } from "../../_helpers/postgres-container";
import { TENANT_A } from "../../catalog/__support__/isolation-harness";
import { seedConsoleSalesFixture } from "./console-sales-fixture";

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;

export const STORE_Q = id("145501");
export const STORE_R = id("145502");
export const MILK = id("145511");
export const BREAD = id("145512");
const CATEGORY = id("145521");
const ZERO_HASH = "0".repeat(64);

/** `Etc/GMT±n` in which the current UTC instant is near 12:00 (the sign of these names is inverted). */
function noonZone(): string {
  const offset = 12 - new Date().getUTCHours();
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
}

interface Batch {
  readonly daysAgo: number;
  readonly count: number;
  readonly price: string;
  readonly product: string;
  readonly name: string;
  readonly store?: string;
  readonly currency?: string;
}

async function seedBatch(admin: Pool, zone: string, b: Batch): Promise<string[]> {
  const store = b.store ?? STORE_Q;
  const currency = b.currency ?? "EGP";
  const sales = await admin.query<{ id: string }>(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
        source_system, external_id, payload_hash, created_by, sync_status, tender_count)
     SELECT gen_random_uuid(), $1, $2, $9, $3::numeric, now() - make_interval(days => $4::int),
            (now() AT TIME ZONE $5)::date - $4::int, 'rtv145-seed', $6 || '-' || g, $7, $1, 'synced', 0
       FROM generate_series(1, $8::int) AS g
     RETURNING id::text AS id`,
    [TENANT_A, store, b.price, b.daysAgo, zone, `${b.name}-${b.daysAgo}`, ZERO_HASH, b.count, currency],
  );
  const ids = sales.rows.map((r) => r.id);
  await admin.query(
    `INSERT INTO sale_lines
       (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit, tenant_product_ref)
     SELECT gen_random_uuid(), s, $2, $3, $4, $5::numeric, $7, 1, $5::numeric, 'unit', $6
       FROM unnest($1::uuid[]) AS s`,
    [ids, TENANT_A, store, b.name, b.price, b.product, currency],
  );
  return ids;
}

export async function seedConsoleSalesChangeFixture(env: PgTestEnv): Promise<void> {
  await seedConsoleSalesFixture(env);
  const admin = env.admin;
  const zone = noonZone();
  await admin.query(`INSERT INTO stores (id, tenant_id, name, code, timezone) VALUES ($1, $2, 'Q', 'RTV145-Q', $3)`, [
    STORE_Q,
    TENANT_A,
    zone,
  ]);
  await admin.query(
    `INSERT INTO tenant_product_categories (id, tenant_id, name, created_by) VALUES ($1, $2, 'Dairy-145', $2)`,
    [CATEGORY, TENANT_A],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, category_id, created_by, updated_by)
     VALUES ($1, $3, 'Milk 1L', 'standard', $4, $3, $3), ($2, $3, 'Bread', 'standard', NULL, $3, $3)`,
    [MILK, BREAD, TENANT_A, CATEGORY],
  );
  await seedBatch(admin, zone, { daysAgo: 60, count: 1, price: "50.00", product: BREAD, name: "old" });
  await seedBatch(admin, zone, { daysAgo: 10, count: 30, price: "100.00", product: MILK, name: "milk" });
  await seedBatch(admin, zone, { daysAgo: 10, count: 10, price: "100.00", product: BREAD, name: "bread" });
  await seedBatch(admin, zone, { daysAgo: 3, count: 32, price: "80.00", product: MILK, name: "milk" });
  const [voided] = await seedBatch(admin, zone, { daysAgo: 3, count: 1, price: "80.00", product: MILK, name: "void" });
  await seedBatch(admin, zone, { daysAgo: 0, count: 1, price: "999.00", product: MILK, name: "today" });
  await admin.query(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
     VALUES (gen_random_uuid(), $1, $2, $3, (now() AT TIME ZONE $4)::date, 'rtv145-seed', 'void-1', $5, $2)`,
    [voided, TENANT_A, STORE_Q, zone, ZERO_HASH],
  );
  await admin.query(
    `INSERT INTO sale_returns
       (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
        source_system, external_id, payload_hash, created_by)
     SELECT gen_random_uuid(), s.id, s.tenant_id, s.store_id, 1, (now() AT TIME ZONE $3)::date - 2, 'EGP', 80.00,
            'rtv145-seed', 'return-1', $4, s.tenant_id
       FROM sales s WHERE s.store_id = $1 AND s.tenant_id = $2 AND s.external_id = 'milk-3-1'`,
    [STORE_Q, TENANT_A, zone, ZERO_HASH],
  );
  await admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash, label, last_seen_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'till-q', now() - interval '2 days')`,
    [TENANT_A, STORE_Q, hashToken("rtv145-till")],
  );
  await seedEdgeStore(admin, zone);
}

async function seedEdgeStore(admin: Pool, zone: string): Promise<void> {
  await admin.query(`INSERT INTO stores (id, tenant_id, name, code, timezone) VALUES ($1, $2, 'R', 'RTV145-R', $3)`, [
    STORE_R,
    TENANT_A,
    zone,
  ]);
  const edge = { count: 1, product: MILK, store: STORE_R } as const;
  const sales: ReadonlyArray<[number, string]> = [
    [0, "64.00"],
    [1, "1.00"],
    [7, "2.00"],
    [8, "4.00"],
    [14, "8.00"],
    [15, "16.00"],
  ];
  const refundable: string[] = [];
  for (const [daysAgo, price] of sales) {
    const [saleId] = await seedBatch(admin, zone, { ...edge, daysAgo, price, name: "edge" });
    refundable.push(saleId!);
  }
  await seedBatch(admin, zone, { ...edge, daysAgo: 1, price: "5.00", name: "usd", currency: "USD" });
  await seedBatch(admin, zone, { ...edge, daysAgo: 8, price: "6.00", name: "usd", currency: "USD" });
  // A USD line on the EGP sale of day 1: capture does not tie a line's currency to its sale's.
  await admin.query(
    `INSERT INTO sale_lines
       (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit, tenant_product_ref)
     VALUES (gen_random_uuid(), $1, $2, $3, 'usd-line', 100, 'USD', 1, 100, 'unit', $4)`,
    [refundable[1]!, TENANT_A, STORE_R, MILK],
  );
  const refunds: ReadonlyArray<[string, number, string, string]> = [
    [refundable[1]!, 7, "00:30", "0.50"],
    [refundable[2]!, 8, "23:30", "0.25"],
  ];
  for (const [saleId, daysAgo, time, amount] of refunds) {
    await admin.query(
      `INSERT INTO sale_refunds
         (id, sale_id, tenant_id, store_id, pos_refund_amount, currency_code, refunded_at,
          source_system, external_id, payload_hash, created_by)
       VALUES (gen_random_uuid(), $1, $2, $3, $4::numeric, 'EGP',
               (((now() AT TIME ZONE $5)::date - $6::int) + $7::time) AT TIME ZONE $5,
               'rtv145-seed', $8, $9, $2)`,
      [saleId, TENANT_A, STORE_R, amount, zone, daysAgo, time, `refund-${daysAgo}`, ZERO_HASH],
    );
  }
  await admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, token_hash, label, last_seen_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'till-r', now() - interval '1 day')`,
    [TENANT_A, STORE_R, hashToken("rtv145-till-r")],
  );
}
