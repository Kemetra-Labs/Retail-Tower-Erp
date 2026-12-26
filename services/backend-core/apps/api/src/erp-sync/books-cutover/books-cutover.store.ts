/**
 * RT-1702 (W10 RT-1684 slice II): the books cutover tables (`books_cutover_batches`, `books_cutover_parts`, migration
 * 0158) and their opening posting rows, as a public port of `catalog`. The Console module (`books-cutover`) owns the
 * HTTP surface, the validation and the audit; every statement on these tables lives here, on the caller's client, so
 * the caller's transaction and RLS context stay in force (the purchasing precedent, `purchase-posting.port.ts`).
 *
 * The posting feed's holds that read these tables are in `POSTING_FEED_PAGE_SQL`; the release after an opening part
 * posts is `releaseAfterOpeningPosted` below.
 */
import { readBooksWait, releaseWaitingPostings } from "@data-pulse-2/db";
import type { PoolClient } from "pg";

import { parseDocRef, type StoredDocumentRef } from "../erpnext-posting/document-ref";
import { insertPostingIntentOnce } from "../erpnext-posting/posting-intent-insert";
import { salesRelationSql } from "../../sales";

type Queryable = Pick<PoolClient, "query">;

/** The two opening posting kinds (posting-feed.yaml 1.21.0-draft, RT-1703). */
export type OpeningPostingKind = "opening_stock" | "opening_ledger";

/** The provenance every opening document carries in ERPNext, together with its part's reference. */
export const OPENING_SOURCE_SYSTEM = "retail-tower";

/** The exact list of the partial unique index of migration 0159. A code constant, never caller input. */
const OPENING_KINDS_SQL = "('opening_stock', 'opening_ledger')";

/** Statuses that count as done for a hold: the document exists in ERPNext. */
const DONE_SQL = "('posted', 'verified_noop')";

export const isOpeningPostingKind = (kind: string): kind is OpeningPostingKind =>
  kind === "opening_stock" || kind === "opening_ledger";

/** The tenant's latest batch: the head of its (linear) replacement chain. */
interface CutoverBatchRow {
  readonly id: string;
  readonly cutoverDate: string;
  readonly submittedAt: Date;
  readonly submittedByUserId: string;
}

export async function latestCutoverBatch(client: Queryable, tenantId: string): Promise<CutoverBatchRow | null> {
  const r = await client.query<{ id: string; cutover_date: string; submitted_at: Date; submitted_by_user_id: string }>(
    `SELECT b.id::text AS id, to_char(b.cutover_date, 'YYYY-MM-DD') AS cutover_date, b.submitted_at,
            b.submitted_by_user_id::text AS submitted_by_user_id
       FROM books_cutover_batches b
      WHERE b.tenant_id = $1
        AND NOT EXISTS (SELECT 1 FROM books_cutover_batches n WHERE n.replaces_batch_id = b.id)
      ORDER BY b.submitted_at DESC, b.id DESC
      LIMIT 1`,
    [tenantId],
  );
  const b = r.rows[0];
  return b ? { id: b.id, cutoverDate: b.cutover_date, submittedAt: b.submitted_at, submittedByUserId: b.submitted_by_user_id } : null;
}

/** The posting state of one work item of a batch. */
export interface CutoverPartState {
  readonly id: string;
  /** The posting row, which is what a repair names. */
  readonly workItemRef: string;
  readonly externalId: string;
  readonly kind: OpeningPostingKind;
  readonly storeId: string | null;
  readonly status: string;
  readonly rejectionCategory: string | null;
  readonly rejectionMessage: string | null;
  /** The document the Connector named when it asked for a reconciliation. */
  readonly documentToCheck: StoredDocumentRef | null;
  readonly updatedAt: Date;
}

/**
 * The ledger of the batch and the stock parts that ledger lists. A replacement lists the parts it kept (RTV-90), which
 * were written by an earlier batch, so the parts are never looked up by their batch.
 */
export async function cutoverPartStates(client: Queryable, batchId: string): Promise<CutoverPartState[]> {
  const r = await client.query<{
    id: string;
    work_item_ref: string;
    external_id: string;
    updated_at: Date;
    kind: OpeningPostingKind;
    store_id: string | null;
    status: string;
    rejection_category: string | null;
    rejection_message: string | null;
    reconciliation_document_ref: string | null;
  }>(
    `WITH ledger AS (SELECT id, body FROM books_cutover_parts WHERE batch_id = $1 AND kind = 'opening_ledger')
     SELECT p.id::text AS id, s.id::text AS work_item_ref, s.external_id, s.updated_at, p.kind,
            p.store_id::text AS store_id, s.status, s.rejection_category, s.rejection_message,
            s.reconciliation_document_ref
       FROM books_cutover_parts p
       JOIN erpnext_posting_status s ON s.id = p.posting_status_id
      WHERE p.id IN (SELECT id FROM ledger
                     UNION ALL
                     SELECT split_part(ref, ':', 2)::uuid FROM ledger, jsonb_array_elements_text(ledger.body -> 'stockParts') ref)
      ORDER BY p.kind DESC, p.batch_id, p.part_index`,
    [batchId],
  );
  return r.rows.map((x) => ({
    id: x.id,
    workItemRef: x.work_item_ref,
    externalId: x.external_id,
    kind: x.kind,
    storeId: x.store_id,
    status: x.status,
    rejectionCategory: x.rejection_category,
    rejectionMessage: x.rejection_message,
    documentToCheck: parseDocRef(x.reconciliation_document_ref),
    updatedAt: x.updated_at,
  }));
}

/** The frozen body of an `opening_stock` part, as the submit wrote it. */
export interface OpeningStockBody {
  readonly batchRef: string;
  readonly partRef: string;
  readonly partIndex: number;
  readonly partCount: number;
  readonly storeId: string;
  readonly warehouseRef: string;
  readonly currencyCode: string;
  /** RTV-92: only for a tenant with a books start date; the Connector then checks for empty books before it writes. */
  readonly requireEmptyBooks?: true;
  readonly lines: ReadonlyArray<{
    readonly lineRef: string;
    readonly erpnextItemRef: string;
    readonly quantity: string;
    readonly unit: string;
    readonly valuationRate: string;
  }>;
}

/** The frozen bodies of these stock parts, each with the cutover date it was posted on (RTV-90). */
export async function openingStockBodies(
  client: Queryable,
  partIds: readonly string[],
): Promise<Array<{ readonly cutoverDate: string; readonly body: OpeningStockBody }>> {
  const r = await client.query<{ cutover_date: string; body: OpeningStockBody }>(
    `SELECT to_char(b.cutover_date, 'YYYY-MM-DD') AS cutover_date, p.body
       FROM books_cutover_parts p
       JOIN books_cutover_batches b ON b.id = p.batch_id
      WHERE p.id = ANY($1::uuid[]) AND p.kind = 'opening_stock'
      ORDER BY p.batch_id, p.part_index`,
    [partIds],
  );
  return r.rows.map((x) => ({ cutoverDate: x.cutover_date, body: x.body }));
}

/** storeId -> the pending sale and reversal rows of that store from the cutover date on (held until it is posted). */
export async function cutoverHeldSales(client: Queryable, cutoverDate: string): Promise<Map<string, number>> {
  const r = await client.query<{ store_id: string; n: string }>(
    `SELECT s.store_id::text AS store_id, count(*)::text AS n
       FROM erpnext_posting_status s
       JOIN ${salesRelationSql("sa")} ON sa.id = s.sale_id
      WHERE s.status = 'pending' AND s.kind IN ('sale_post', 'reversal') AND sa.business_date >= $1::date
      GROUP BY s.store_id`,
    [cutoverDate],
  );
  return new Map(r.rows.map((x) => [x.store_id, Number(x.n)] as const));
}

/** The batch row as the submit writes it. */
interface CutoverBatchInsert {
  readonly id: string;
  readonly tenantId: string;
  readonly cutoverDate: string;
  readonly currencyCode: string;
  readonly replacesBatchId: string | null;
  readonly stockPartCount: number;
  readonly receivableCount: number;
  readonly payableCount: number;
  readonly journalLineCount: number;
  readonly accountantName: string;
  readonly accountantSignedOn: string;
  readonly accountantFileSha256: string;
  readonly submittedByUserId: string;
}

/** Insert a batch. A concurrent first batch or a second replacement of one batch hits a 0158 unique index (23505). */
export async function insertCutoverBatch(client: Queryable, b: CutoverBatchInsert): Promise<void> {
  await client.query(
    `INSERT INTO books_cutover_batches
       (id, tenant_id, cutover_date, currency_code, replaces_batch_id, stock_part_count, receivable_count,
        payable_count, journal_line_count, accountant_name, accountant_signed_on, accountant_file_sha256,
        submitted_by_user_id)
     VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11::date, $12, $13)`,
    [
      b.id,
      b.tenantId,
      b.cutoverDate,
      b.currencyCode,
      b.replacesBatchId,
      b.stockPartCount,
      b.receivableCount,
      b.payableCount,
      b.journalLineCount,
      b.accountantName,
      b.accountantSignedOn,
      b.accountantFileSha256,
      b.submittedByUserId,
    ],
  );
}

/** One work item of a batch: its frozen body, written with its `pending` posting row. */
interface OpeningPartInsert {
  readonly id: string;
  readonly tenantId: string;
  readonly batchId: string;
  readonly kind: OpeningPostingKind;
  readonly storeId: string | null;
  readonly partIndex: number | null;
  readonly externalId: string;
  readonly sourceSystem: string;
  readonly body: object;
  readonly payloadHash: string;
}

/** Write the posting row (once, by its provenance key, migration 0159), then the frozen part that feeds it. */
export async function insertOpeningPart(client: Queryable, p: OpeningPartInsert): Promise<string> {
  const intent = await insertPostingIntentOnce(client, OPENING_KINDS_SQL, "OpeningPosting", {
    tenantId: p.tenantId,
    storeId: p.storeId,
    kind: p.kind,
    sourceRefId: p.id,
    sourceSystem: p.sourceSystem,
    externalId: p.externalId,
    payloadHash: p.payloadHash,
  });
  // A part id is fresh per submit, so a replay of its key is a defect, never a retry: fail rather than reuse it.
  if (!intent.fresh) throw new Error(`OpeningPosting: ${p.externalId} already has a posting intent`);
  await client.query(
    `INSERT INTO books_cutover_parts (id, tenant_id, batch_id, kind, store_id, part_index, body, payload_hash,
                                      posting_status_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
    [p.id, p.tenantId, p.batchId, p.kind, p.storeId, p.partIndex, JSON.stringify(p.body), p.payloadHash, intent.id],
  );
  return intent.id;
}

/** The rejection category of an opening part whose batch was replaced: closed, never re-offered. */
const OPENING_SUPERSEDED_CATEGORY = "superseded";

/**
 * RTV-127: an opening with nothing in it sends nothing to ERPNext. Its ledger is done at once, and what waited for it is
 * released. The caller holds the tenant's feed sequence lock.
 */
export async function completeEmptyOpening(client: Queryable, tenantId: string, postingStatusId: string): Promise<void> {
  // The row must name a document to read as posted, and only a count may end `verified_noop`.
  await client.query(
    `UPDATE erpnext_posting_status SET status = 'posted', document_ref = $2, posted_at = now(), updated_at = now() WHERE id = $1`,
    [postingStatusId, JSON.stringify({ doctype: "Retail Tower", name: "nothing to open" })],
  );
  await releaseAfterOpeningPosted(client, tenantId, postingStatusId, "opening_ledger");
}

/**
 * RTV-127: the older Retail Tower invoices the tenant's live opening carries (what is left of each is an opening bill in
 * ERPNext), with the state of that opening's ledger. `alias` is a code constant.
 */
export const openingCarriedInvoicesRelationSql = (alias: string): string => `(
  SELECT b.tenant_id, (row.value ->> 'purchaseInvoiceRef')::uuid AS invoice_id,
         s.status IN ${DONE_SQL} AS posted, s.status = 'permanently_rejected' AS refused, s.updated_at AS settled_at
    FROM books_cutover_batches b
    JOIN books_cutover_parts p ON p.batch_id = b.id AND p.kind = 'opening_ledger'
    JOIN erpnext_posting_status s ON s.id = p.posting_status_id
    CROSS JOIN LATERAL jsonb_array_elements(p.body -> 'payables') row
   WHERE row.value ? 'purchaseInvoiceRef'
     AND NOT EXISTS (SELECT 1 FROM books_cutover_batches n WHERE n.replaces_batch_id = b.id)) AS ${alias}`;

/**
 * After a replacement batch is written (the caller holds the tenant's feed sequence lock):
 *   - every part of the replaced batch that never posted is closed (RTV-92, `closed_reason`): one that was still open is
 *     refused as `superseded`, so no pending row lingers that the feed will never offer (posting freshness counts every
 *     pending row); one that ERPNext refused keeps its own reason and leaves the failure lists;
 *   - the replacement can move the cutover date or drop a store's stock, so any row the old batch held may now be
 *     offered: the tenant's pending sales and reversals, and every other pending row of a store the old batch held
 *     (RTV-89: its counts, transfers and purchases), are re-headed past the Connector's cursor. Not for a tenant with a
 *     books start date (RTV-92): its rows wait for the ledger, which puts them back in the order they had, and one
 *     statement over all of them would shuffle that order.
 */
export async function settleReplacedBatch(client: Queryable, tenantId: string, replacedBatchId: string): Promise<void> {
  await client.query(
    `UPDATE erpnext_posting_status
        SET status = 'permanently_rejected', rejection_category = $2, rejection_message = NULL,
            closed_reason = 'superseded', updated_at = now()
      WHERE status IN ('pending', 'failed_transient')
        AND id IN (SELECT posting_status_id FROM books_cutover_parts WHERE batch_id = $1)`,
    [replacedBatchId, OPENING_SUPERSEDED_CATEGORY],
  );
  await client.query(
    `UPDATE erpnext_posting_status SET closed_reason = 'superseded'
      WHERE status = 'permanently_rejected' AND closed_reason IS NULL
        AND id IN (SELECT posting_status_id FROM books_cutover_parts WHERE batch_id = $1)`,
    [replacedBatchId],
  );
  if ((await readBooksWait(client, tenantId)) !== null) return;
  await client.query(
    `UPDATE erpnext_posting_status SET sequence = DEFAULT
      WHERE status = 'pending'
        AND (kind IN ('sale_post', 'reversal')
             OR (kind NOT IN ${OPENING_KINDS_SQL}
                 AND store_id IN (SELECT store_id FROM books_cutover_parts WHERE batch_id = $1 AND store_id IS NOT NULL)))`,
    [replacedBatchId],
  );
}

/**
 * True when the opening posting row belongs to a batch that a later batch replaced. Such a part is closed for good,
 * whatever its own rejection category: the feed never offers a replaced batch's parts, so a repair must not re-open it.
 */
export async function openingPartReplaced(client: Queryable, postingStatusId: string): Promise<boolean> {
  const r = await client.query<{ replaced: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM books_cutover_parts p
                      JOIN books_cutover_batches n ON n.replaces_batch_id = p.batch_id
                     WHERE p.posting_status_id = $1) AS replaced`,
    [postingStatusId],
  );
  return r.rows[0]?.replaced === true;
}

/** The frozen part behind an opening posting row, with its batch's cutover date. */
export interface OpeningPartSource {
  readonly cutoverDate: string;
  readonly body: object;
  readonly payloadHash: string;
}

export async function openingPartSource(client: Queryable, postingStatusId: string): Promise<OpeningPartSource | null> {
  const r = await client.query<{ cutover_date: string; body: object; payload_hash: string }>(
    `SELECT to_char(b.cutover_date, 'YYYY-MM-DD') AS cutover_date, p.body, p.payload_hash
       FROM books_cutover_parts p
       JOIN books_cutover_batches b ON b.id = p.batch_id
      WHERE p.posting_status_id = $1`,
    [postingStatusId],
  );
  const s = r.rows[0];
  return s ? { cutoverDate: s.cutover_date, body: s.body, payloadHash: s.payload_hash } : null;
}

/**
 * Offer refused parts of the live batch to the Connector again, with a new retry budget. Their bodies were frozen at the
 * submit, so nothing is resolved again. The caller holds the tenant's feed sequence lock and has checked the parts.
 */
export async function offerOpeningPartsAgain(client: Queryable, workItemRefs: readonly string[]): Promise<void> {
  await client.query(
    `UPDATE erpnext_posting_status
        SET status = 'pending', sequence = DEFAULT, rejection_message = NULL, reconciliation_document_ref = NULL,
            retry_count = 0, updated_at = now()
      WHERE id = ANY($1::uuid[]) AND status NOT IN ${DONE_SQL} AND closed_reason IS NULL`,
    [workItemRefs],
  );
}

/**
 * After an `opening_stock` part posts (in the ack's transaction, under the tenant's feed sequence lock): once every
 * part of that store in the batch is done, re-head the store's held pending rows; once every stock part of the batch
 * is done, re-head its `opening_ledger` row. Re-heading draws a fresh `sequence`, past the Connector's cursor, so the
 * rows the feed held are offered on the next pull.
 *
 * RTV-92: a tenant with a books start date waits as a whole. Its stores are not released one by one; when the
 * `opening_ledger` posts, everything that waited is put back in the
 * order of its documents' own times (RTV-126). Without a start date the ledger releases
 * nothing.
 */
export async function releaseAfterOpeningPosted(
  client: Queryable,
  tenantId: string,
  postingStatusId: string,
  kind: OpeningPostingKind,
): Promise<void> {
  const wait = await readBooksWait(client, tenantId);
  if (kind === "opening_ledger") {
    if (wait !== null && !wait.waiting) await releaseWaitingPostings(client, tenantId);
    return;
  }
  const r = await client.query<{ batch_id: string; store_id: string; store_open: boolean; batch_open: boolean }>(
    `SELECT p.batch_id::text AS batch_id, p.store_id::text AS store_id,
            EXISTS (SELECT 1 FROM books_cutover_parts o JOIN erpnext_posting_status os ON os.id = o.posting_status_id
                     WHERE o.batch_id = p.batch_id AND o.kind = 'opening_stock' AND o.store_id = p.store_id
                       AND os.status NOT IN ${DONE_SQL}) AS store_open,
            EXISTS (SELECT 1 FROM books_cutover_parts o JOIN erpnext_posting_status os ON os.id = o.posting_status_id
                     WHERE o.batch_id = p.batch_id AND o.kind = 'opening_stock'
                       AND os.status NOT IN ${DONE_SQL}) AS batch_open
       FROM books_cutover_parts p
      WHERE p.posting_status_id = $1 AND p.kind = 'opening_stock'`,
    [postingStatusId],
  );
  const part = r.rows[0];
  if (!part) return;
  if (wait === null && !part.store_open) {
    await client.query(
      `UPDATE erpnext_posting_status SET sequence = DEFAULT
        WHERE status = 'pending' AND store_id = $1 AND kind NOT IN ${OPENING_KINDS_SQL}`,
      [part.store_id],
    );
  }
  if (!part.batch_open) {
    await client.query(
      `UPDATE erpnext_posting_status SET sequence = DEFAULT
        WHERE status = 'pending' AND id = (SELECT posting_status_id FROM books_cutover_parts
                                            WHERE batch_id = $1 AND kind = 'opening_ledger')`,
      [part.batch_id],
    );
  }
}
