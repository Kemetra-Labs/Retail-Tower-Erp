/**
 * RTV-81: a tenant that meets every Backend-Core condition of a books start date: one mapped store in the ERPNext site's
 * zone, a Connector that is ready for the opening and the purchases, and a fresh supplier balance reading. What only
 * ERPNext knows comes from the injected reader.
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import type { BooksStartErpFacts, BooksStartErpReader } from "../../../src/books-cutover/books-start.settings";

export const READY_FACTS: BooksStartErpFacts = {
  history: "none",
  fiscalYear: "exists",
  uncoveredDays: [],
  immutableLedger: false,
  emptyBooksCheck: true,
};

const READY_KINDS = [
  "sale_post",
  "reversal",
  "opening_stock",
  "opening_ledger",
  "purchase_receipt",
  "purchase_invoice",
  "supplier_payment",
  "purchase_return",
];

/** A reader whose answer a test can change. */
export function erpReader(facts: BooksStartErpFacts = READY_FACTS): BooksStartErpReader & { facts: BooksStartErpFacts } {
  const reader = { facts, read: () => Promise.resolve(reader.facts) };
  return reader;
}

/** Everything but the tenant, its store and the actor, so an existing fixture tenant can be made ready too. */
export async function makeReady(admin: Pool, tenantId: string, storeIds: readonly string[], actorId: string, zone: string): Promise<void> {
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     SELECT gen_random_uuid(), $1, s, 'stock', 'RTV81 ' || s FROM unnest($2::uuid[]) AS s`,
    [tenantId, storeIds],
  );
  await admin.query(
    `WITH reg AS (
       INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
       VALUES (gen_random_uuid(), $1::uuid, 'RTV-81', 'erp-' || $1::text || '.test', 'pilot', $2) RETURNING id)
     INSERT INTO connector_health (id, tenant_id, connector_registration_id, last_seen_at, accepted_work_item_kinds,
                                   back_dated_role_status, back_dated_role_reported_at,
                                   site_timezone, site_timezone_reported_at, site_timezone_since)
     SELECT gen_random_uuid(), $1::uuid, reg.id, now(), $3::text[], 'verified', now(), $4, now(), now() - interval '1 year' FROM reg`,
    [tenantId, actorId, READY_KINDS, zone],
  );
  await admin.query(
    `INSERT INTO erpnext_supplier_balance_requests
       (id, tenant_id, status, currency_code, max_rows, expires_at, reported_at, observed_at, report_hash, applied, is_current)
     VALUES (gen_random_uuid(), $1, 'completed', 'EGP', 10000, now() + interval '5 minutes', now(), now(), repeat('a', 64), true, true)`,
    [tenantId],
  );
}

export interface ReadyTenant {
  readonly tenantId: string;
  readonly storeId: string;
  readonly actorId: string;
}

export async function seedReadyTenant(admin: Pool): Promise<ReadyTenant> {
  const t: ReadyTenant = { tenantId: randomUUID(), storeId: randomUUID(), actorId: randomUUID() };
  await admin.query(`INSERT INTO users (id, email) VALUES ($1::uuid, $1::text || '@fixture.invalid')`, [t.actorId]);
  await admin.query(`INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1::uuid, $1::text, 'RTV-81', 'EGP')`, [t.tenantId]);
  await admin.query(`INSERT INTO stores (id, tenant_id, code, name, timezone) VALUES ($1, $2, 's1', 'S1', 'Africa/Cairo')`, [
    t.storeId,
    t.tenantId,
  ]);
  await makeReady(admin, t.tenantId, [t.storeId], t.actorId, "Africa/Cairo");
  return t;
}

/** `days` from the last day that has begun anywhere on Earth: 0 is that day (never a future day), 1 the first free one. */
export function startDay(days: number, now = new Date()): string {
  return new Date(now.getTime() + 14 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
}
