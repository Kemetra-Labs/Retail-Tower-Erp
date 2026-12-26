/**
 * RT-1691 (W10 I-10b): the ERP posting reads and the one write the purchasing module needs, as a public port of
 * `catalog` (RT-1453). Purchasing must not name `erpnext_item_map`, `erpnext_warehouse_map` or
 * `erpnext_posting_status` itself (the product facts it reads are `purchaseProductFacts`, `product-lookups.ts`, RT-1463); it asks here, on the caller's client, so the caller's transaction and RLS context
 * stay in force (the transfer precedent: `transfer-posting.port.ts`).
 */
import { reheadInOrder } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

import { insertPostingIntentOnce, type PostingIntentInsert } from "./posting-intent-insert";

type Queryable = Pick<PoolClient, "query">;

/** The four purchase posting kinds (posting-feed.yaml 1.19.0-draft, RT-1692). */
export type PurchasePostingKind = "purchase_receipt" | "purchase_invoice" | "supplier_payment" | "purchase_return";

const PURCHASE_KINDS_SQL = "('purchase_receipt', 'purchase_invoice', 'supplier_payment', 'purchase_return')";
/** The final outcomes: the row never changes to another one (a dead-letter may only become `reconciliation_required`, or pending when a person sends it again, RTV-79). */
const TERMINAL_SQL = "('posted', 'verified_noop', 'permanently_rejected')";

/** productId -> the confirmed, active ERPNext Item reference. A product with none is absent. */
export async function purchaseItemRefs(client: Queryable, productIds: readonly string[]): Promise<Map<string, string>> {
  if (productIds.length === 0) return new Map();
  const r = await client.query<{ tenant_product_id: string; erpnext_item_ref: string }>(
    `SELECT tenant_product_id::text AS tenant_product_id, erpnext_item_ref FROM erpnext_item_map
      WHERE tenant_product_id = ANY($1::uuid[]) AND state = 'confirmed' AND retired_at IS NULL`,
    [productIds],
  );
  return new Map(r.rows.map((x) => [x.tenant_product_id, x.erpnext_item_ref] as const));
}

/** The active ERPNext stock warehouse of a store, or null when the store has none mapped. */
export async function purchaseStoreWarehouseRef(client: Queryable, storeId: string): Promise<string | null> {
  const r = await client.query<{ erpnext_warehouse_ref: string }>(
    `SELECT erpnext_warehouse_ref FROM erpnext_warehouse_map
      WHERE store_id = $1 AND purpose = 'stock' AND retired_at IS NULL`,
    [storeId],
  );
  return r.rows[0]?.erpnext_warehouse_ref ?? null;
}

/**
 * Insert one purchase posting intent as a `pending` row whose `externalId` is the document's provenance key
 * (`goods_receipt:<id>`, ...). `ON CONFLICT DO NOTHING` on the unique purchase key (migration 0155): a replay returns the
 * existing row with `fresh = false` and writes nothing.
 */
export async function insertPurchasePosting(
  client: Queryable,
  input: PostingIntentInsert & { readonly kind: PurchasePostingKind },
): Promise<{ readonly id: string; readonly fresh: boolean }> {
  return insertPostingIntentOnce(client, PURCHASE_KINDS_SQL, "PurchasePosting", input);
}

/**
 * RTV-42: hold `intentId` on the posting feed until each of `waitsFor` has its final outcome (a return to a supplier
 * waits for the payments of its invoice, so ERPNext always gets them in that order). One that has it is left out. The
 * caller holds the tenant's feed sequence lock, so no outcome is recorded in between.
 */
export async function addPostingWaits(client: Queryable, tenantId: string, intentId: string, waitsFor: readonly string[]): Promise<void> {
  if (waitsFor.length === 0) return;
  await client.query(
    `INSERT INTO erpnext_posting_waits (tenant_id, intent_id, waits_for_id)
     SELECT $1, $2, s.id FROM erpnext_posting_status s
      WHERE s.id = ANY($3::uuid[]) AND s.status NOT IN ${TERMINAL_SQL}`,
    [tenantId, intentId, waitsFor],
  );
}

/**
 * RTV-42: `settledId` has its final outcome, so the postings that waited for it get a new feed sequence, past the
 * Connector's cursor, in the order they had (RTV-126). In the outcome's own transaction, under the feed sequence lock.
 * One that still waits for another posting stays held by the feed query and is moved again later.
 */
export async function releasePostingWaits(client: Queryable, settledId: string): Promise<void> {
  const r = await client.query<{ id: string }>(
    `SELECT s.id::text AS id FROM erpnext_posting_waits w
       JOIN erpnext_posting_status s ON s.id = w.intent_id
      WHERE w.waits_for_id = $1 AND s.status = 'pending'
      ORDER BY s.sequence`,
    [settledId],
  );
  await reheadInOrder(client, r.rows.map((x) => x.id));
}

/**
 * RTV-126: a departure that stood for its arrivals is confirmed. What waited for it now waits for the arrival rows that
 * were just written. The wait on the departure stays: it is over.
 */
export async function moveWaitsToArrivals(
  client: Queryable,
  tenantId: string,
  departureId: string,
  arrivalIds: readonly string[],
): Promise<void> {
  if (arrivalIds.length === 0) return;
  await client.query(
    `INSERT INTO erpnext_posting_waits (tenant_id, intent_id, waits_for_id)
     SELECT $1::uuid, w.intent_id, a.id
       FROM erpnext_posting_waits w
       JOIN erpnext_posting_status s ON s.id = w.intent_id AND s.status = 'pending'
       JOIN erpnext_posting_status a ON a.id = ANY($3::uuid[]) AND a.status = 'pending'
      WHERE w.waits_for_id = $2
     ON CONFLICT DO NOTHING`,
    [tenantId, departureId, arrivalIds],
  );
}

/**
 * RTV-42: the outcome of each purchase posting row, for a query of the purchasing module (the RT-1463 fragment port):
 * `id`, `status`, `rejection_category`, `terminal`, and `settled_at`, when the final outcome was recorded here.
 */
export const purchasePostingOutcomesRelationSql = (alias: string): string =>
  `(SELECT id, status, rejection_category, status IN ${TERMINAL_SQL} AS terminal,
           COALESCE(posted_at, updated_at) AS settled_at
      FROM erpnext_posting_status WHERE kind IN ${PURCHASE_KINDS_SQL}) ${alias}`;

/** The posting state of a purchase posting row, as the Console reports it. */
export interface PurchasePostingRow {
  readonly status: string;
  readonly documentRef: string | null;
  readonly rejectionCategory: string | null;
  readonly updatedAt: Date;
  /** RTV-79: the handle `repairPosting` takes, on a refused document that can be sent again; null on any other. */
  readonly resendRef: string | null;
}

/** RTV-79: a payment is recorded anew, and a document that needs reconciliation is settled in ERPNext first. */
const canResend = (kind: string, status: string, category: string | null): boolean =>
  status === 'permanently_rejected' && kind !== 'supplier_payment' && category !== 'reconciliation_required';

/** intentId -> its status, ERPNext document reference (once posted), rejection category and last change. */
export async function purchasePostingStates(
  client: Queryable,
  intentIds: readonly string[],
): Promise<Map<string, PurchasePostingRow>> {
  if (intentIds.length === 0) return new Map();
  const r = await client.query<{
    id: string;
    kind: string;
    status: string;
    document_ref: string | null;
    rejection_category: string | null;
    updated_at: Date;
  }>(
    `SELECT id::text AS id, kind, status, document_ref, rejection_category, updated_at
       FROM erpnext_posting_status WHERE id = ANY($1::uuid[]) AND kind IN ${PURCHASE_KINDS_SQL}`,
    [intentIds],
  );
  return new Map(
    r.rows.map(
      (x) =>
        [
          x.id,
          {
            status: x.status,
            documentRef: x.document_ref,
            rejectionCategory: x.rejection_category,
            updatedAt: x.updated_at,
            resendRef: canResend(x.kind, x.status, x.rejection_category) ? x.id : null,
          },
        ] as const,
    ),
  );
}

/** The frozen posting body of a purchase document, its hash and the business date its work item carries. */
export interface PurchasePostingSource {
  readonly businessDate: string;
  readonly body: object;
  readonly payloadHash: string;
}

/**
 * The inverted port the posting feed builds a purchase work item through (RT-1463 shape, as `TRANSFER_ERP_PORT`):
 * purchasing owns the documents and their frozen rows, and the catalog may not import purchasing (purchasing imports
 * the catalog). Purchasing provides it globally (`PurchaseFeedPortModule`, imported once by the composition root).
 */
export interface PurchaseFeedPort {
  /** The document's frozen body and business date, or null when it is not visible or not frozen. */
  postingSource(client: Queryable, kind: PurchasePostingKind, sourceRefId: string): Promise<PurchasePostingSource | null>;
  /**
   * RTV-79: whether purchase posting is on, held so until the caller's transaction ends. Its lock comes before the
   * tenant's feed sequence lock, as when a document is recorded.
   */
  postingOn(client: Queryable, tenantId: string): Promise<boolean>;
  /** RTV-79: prepare a refused document to be offered again, or say why it may not be. A refusal writes nothing. */
  resend(client: Queryable, refused: RefusedPurchasePosting): Promise<PurchaseResend>;
}

/** RTV-79: a purchase posting row that ERPNext, or the retry budget, refused. */
export interface RefusedPurchasePosting {
  readonly kind: PurchasePostingKind;
  readonly sourceRefId: string;
  readonly payloadHash: string;
  readonly rejectionCategory: string | null;
}

/** Why a refused purchase document is not sent again (audit metadata, never shown as is). */
type PurchaseResendRefusal = "posting_off" | "reconciliation_required" | "payment_not_resent" | "payload_drift" | "mapping_missing";

/** The hash of the body to offer, or the reason it is not offered. */
export type PurchaseResend = { readonly payloadHash: string } | { readonly refusal: PurchaseResendRefusal };

export const PURCHASE_FEED_PORT = Symbol("PURCHASE_FEED_PORT");

/** Whether a posting row kind is one of the four purchase kinds. */
export const isPurchasePostingKind = (kind: string): kind is PurchasePostingKind =>
  kind === "purchase_receipt" || kind === "purchase_invoice" || kind === "supplier_payment" || kind === "purchase_return";

/** The tenant's purchase posting rows that are not terminal yet (neither posted, verified nor dead-lettered). */
export async function countOpenPurchasePostings(client: Queryable): Promise<number> {
  const r = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM erpnext_posting_status
      WHERE kind IN ${PURCHASE_KINDS_SQL} AND status NOT IN ${TERMINAL_SQL}`,
  );
  return Number(r.rows[0]?.n ?? "0");
}
