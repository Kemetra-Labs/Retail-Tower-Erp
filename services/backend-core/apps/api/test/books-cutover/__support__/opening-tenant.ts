/**
 * RTV-92: a tenant that can open its books on `START`: the ready tenant of RTV-81 with a second store, three mapped
 * products, a transit warehouse and the recorded date. With helpers that write one posting row of a kind, dated as asked.
 *
 * `.ts` (not `.spec.ts`) so Jest does not collect it.
 */
import { randomUUID } from "node:crypto";

import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import type { SubmitBooksCutoverBody } from "../../../src/books-cutover/books-cutover.query";
import { ErpnextPostingService, POSTING_FEED_PAGE_SQL } from "../../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import type { FeedWorkItem } from "../../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import type { PgTestEnv } from "../../_helpers/postgres-container";
import { seedReadyTenant, type ReadyTenant } from "./ready-tenant";

export const START = "2026-05-01";
export const BEFORE = "2026-04-30";

export interface OpeningTenant extends ReadyTenant {
  readonly storeB: string;
  readonly products: readonly [string, string, string];
  readonly supplierId: string;
}

export async function seedOpeningTenant(admin: Pool, startDate: string | null = START): Promise<OpeningTenant> {
  const ready = await seedReadyTenant(admin);
  const t: OpeningTenant = { ...ready, storeB: randomUUID(), products: [randomUUID(), randomUUID(), randomUUID()], supplierId: randomUUID() };
  await admin.query(`INSERT INTO stores (id, tenant_id, code, name, timezone) VALUES ($1, $2, 's2', 'S2', 'Africa/Cairo')`, [t.storeB, t.tenantId]);
  await admin.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'W-B'), (gen_random_uuid(), $1, NULL, 'transit', 'Transit')`,
    [t.tenantId, t.storeB],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
     SELECT p, $1, 'P ' || p, 'standard', $2, $2 FROM unnest($3::uuid[]) p`,
    [t.tenantId, t.actorId, t.products],
  );
  await admin.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     SELECT gen_random_uuid(), $1, p, 'ITEM ' || p, 'confirmed', 'manual', $2, now() FROM unnest($3::uuid[]) p`,
    [t.tenantId, t.actorId, t.products],
  );
  await admin.query(`INSERT INTO suppliers (id, tenant_id, name, created_by) VALUES ($1, $2, 'S', $3)`, [t.supplierId, t.tenantId, t.actorId]);
  if (startDate !== null) await recordStart(admin, t, startDate);
  return t;
}

/** Written directly: the service never accepts a day that has begun, and recording is switched off. */
async function recordStart(admin: Pool, t: ReadyTenant, startDate: string): Promise<void> {
  await admin.query(`INSERT INTO books_start_dates (id, tenant_id, start_date, recorded_by_user_id) VALUES (gen_random_uuid(), $1, $2, $3)`, [
    t.tenantId,
    startDate,
    t.actorId,
  ]);
}

/** The state a posting row starts in: waiting, retried, or refused with ERPNext's words. */
export type Seeded = "pending" | "failed_transient" | "unmapped_item" | "reconciliation_required" | "posted";

export interface RowSpec {
  readonly kind: "sale" | "return" | "void" | "refund" | "count" | "purchase_receipt" | "purchase_invoice" | "purchase_return" | "supplier_payment";
  readonly day: string;
  /** For a return, void or refund: the day of its sale. */
  readonly saleDay?: string;
  readonly state?: Seeded;
  readonly storeId?: string;
}

const STATES: Record<Seeded, readonly [status: string, category: string | null, message: string | null, reconcile: string | null]> = {
  pending: ["pending", null, null, null],
  failed_transient: ["failed_transient", null, null, null],
  unmapped_item: ["permanently_rejected", "unmapped_item", "no Item", null],
  reconciliation_required: [
    "permanently_rejected",
    "reconciliation_required",
    "found a document",
    JSON.stringify({ doctype: "Sales Invoice", name: "SINV-9" }),
  ],
  posted: ["posted", null, null, null],
};

/** One posting row with the Retail Tower document behind it. Returns the row's id. */
export async function seedRow(admin: Pool, t: OpeningTenant, spec: RowSpec): Promise<string> {
  const store = spec.storeId ?? t.storeId;
  const [row, source] = [randomUUID(), randomUUID()];
  const noon = (day: string): string => `${day}T10:00:00.000000Z`;
  let saleId: string | null = null;
  if (["sale", "return", "void", "refund"].includes(spec.kind)) {
    saleId = spec.kind === "sale" ? source : randomUUID();
    await admin.query(
      `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date, source_system, external_id, payload_hash, created_by)
       VALUES ($1::uuid, $2, $3, 'EGP', 5, now(), $4, 'pos', $1::text, repeat('c', 64), $5)`,
      [saleId, t.tenantId, store, spec.saleDay ?? spec.day, t.actorId],
    );
  }
  const reversal = [source, saleId, t.tenantId, store, spec.kind === "refund" ? noon(spec.day) : spec.day, t.actorId];
  if (spec.kind === "return") {
    await admin.query(
      `INSERT INTO sale_returns (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total, source_system, external_id, payload_hash, created_by)
       VALUES ($1::uuid, $2, $3, $4, 1, $5, 'EGP', 5, 'pos', $1::text, repeat('c', 64), $6)`,
      reversal,
    );
  }
  if (spec.kind === "void") {
    await admin.query(
      `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
       VALUES ($1::uuid, $2, $3, $4, $5, 'pos', $1::text, repeat('c', 64), $6)`,
      reversal,
    );
  }
  if (spec.kind === "refund") {
    await admin.query(
      `INSERT INTO sale_refunds (id, sale_id, tenant_id, store_id, refunded_at, pos_refund_amount, currency_code, source_system, external_id, payload_hash, created_by)
       VALUES ($1::uuid, $2, $3, $4, $5, 5, 'EGP', 'pos', $1::text, repeat('c', 64), $6)`,
      reversal,
    );
  }
  if (spec.kind === "count") {
    await admin.query(
      `INSERT INTO count_sessions (id, tenant_id, store_id, state, scope_product_ids, opened_by, cut_at, cut_watermark, cut_taken_by,
                                   submitted_by, submitted_at, approved_by, approved_at, approval_policy, self_approved)
       VALUES ($1, $2, $3, 'posting', $4::uuid[], $5, $6, 'w', $5, $5, $6, $5, $6, 'strict_separation', false)`,
      [source, t.tenantId, store, [t.products[0]], t.actorId, noon(spec.day)],
    );
  }
  const kinds = { sale: "sale_post", return: "reversal", void: "reversal", refund: "reversal", count: "inventory_count" } as const;
  const [status, category, message, reconcile] = STATES[spec.state ?? "pending"];
  await admin.query(
    `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status,
                                         rejection_category, rejection_message, reconciliation_document_ref, document_ref, posted_at,
                                         count_session_id, count_chunk, count_chunk_total, count_posting_datetime)
     VALUES ($1, $2, $3, $4, $5, $6::uuid, 'pos', $7 || ':' || $6::text, repeat('c', 64), $8, $9, $10, $11, $12, $13, $14, $15, $15, $16)`,
    [
      row,
      t.tenantId,
      spec.kind === "supplier_payment" ? null : store,
      saleId,
      spec.kind in kinds ? kinds[spec.kind as keyof typeof kinds] : spec.kind,
      source,
      spec.kind,
      status,
      category,
      message,
      reconcile,
      status === "posted" ? JSON.stringify({ doctype: "Sales Invoice", name: "SINV-1" }) : null,
      status === "posted" ? new Date() : null,
      ...(spec.kind === "count" ? [source, 1, noon(spec.day)] : [null, null, null]),
    ],
  );
  if (spec.kind === "purchase_receipt") {
    await admin.query(
      `INSERT INTO goods_receipts (id, tenant_id, store_id, supplier_id, supplier_name, business_date, currency_code, total_cost, erpnext_warehouse_ref, posting_status_id, created_by)
       VALUES ($1, $2, $3, $4, 'S', $5, 'EGP', 1, 'W', $6, $7)`,
      [source, t.tenantId, store, t.supplierId, spec.day, row, t.actorId],
    );
  }
  return row;
}

export type OpeningItem = FeedWorkItem & {
  readonly openingStock?: { storeId: string; requireEmptyBooks?: true };
  readonly openingLedger?: { stockParts: string[]; requireEmptyBooks?: true };
};

/** What the Connector sees and answers, for one tenant. */
export function connector(env: PgTestEnv, tenantId: string) {
  const feed = new ErpnextPostingService(env.app);
  /** The page query itself: which rows are let through, in order, without building their work items. */
  const page = (since: string | null = null): Promise<string[]> =>
    runWithTenantContext(env.app, { tenantId, isPlatformAdmin: false }, async (c) =>
      (await c.query<{ id: string }>(POSTING_FEED_PAGE_SQL, [since, 500, false, false, tenantId, false])).rows.map((r) => r.id),
    );
  const openings = async (): Promise<OpeningItem[]> => {
    const { items } = await feed.pullPostings<OpeningItem>({ tenantId, since: null, limit: 500 });
    return items.filter((i) => i.kind.startsWith("opening_"));
  };
  const post = (workItemRef: string, name = `doc ${workItemRef}`) =>
    feed.ackOutcome({ tenantId, workItemRef, outcome: "posted", documentRef: { doctype: "Stock Reconciliation", name } });
  const refuse = (workItemRef: string, message = "uom_mismatch: unit") =>
    feed.ackOutcome({ tenantId, workItemRef, outcome: "permanently_rejected", reason: { category: "validation", message } });
  /** Post the stock parts, then the ledger. */
  const postOpening = async (): Promise<void> => {
    for (const item of await openings()) await post(item.workItemRef);
    const [ledger] = await openings();
    await post(ledger!.workItemRef);
  };
  return { feed, page, openings, post, refuse, postOpening };
}

/** A balanced batch on `START`: whole quantities of the first product at a cost of 1. */
export function openingBatch(t: OpeningTenant, over: Partial<SubmitBooksCutoverBody> = {}, quantities: readonly [string, string] = ["4", "6"]): SubmitBooksCutoverBody {
  const stock = [t.storeId, t.storeB].map((storeId, i) => ({
    storeId,
    lines: [{ productId: t.products[0], quantity: quantities[i]!, unit: "kg", unitCost: "1", zeroCostConfirmed: false }],
  }));
  const total = stock.reduce((n, s) => n + Number(s.lines[0]!.quantity), 0);
  return {
    expectedBatchId: null,
    cutoverDate: START,
    currencyCode: "EGP",
    stock,
    receivables: [],
    payables: [],
    journalLines: [{ accountRef: "Capital Stock - T", debit: "0", credit: String(total) }],
    accountant: { name: "Accountant", signedOn: START, fileSha256: "b".repeat(64) },
    ...over,
  };
}
