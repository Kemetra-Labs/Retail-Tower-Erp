/**
 * RT-1702: `books_cutover.batch_submitted`, one row per batch, written in the submit transaction (never by the async
 * `AuditEmitterInterceptor`), with the actor, the tenant, the batch id, the cutover date, the counts and the accountant
 * file digest. No amounts and no party names (the contract's audit rule).
 */
import type { PoolClient } from "pg";

import { insertAuditRowInTransaction } from "../audit";

export interface BatchSubmittedAudit {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly batchId: string;
  readonly replacesBatchId: string | null;
  readonly cutoverDate: string;
  readonly storeCount: number;
  readonly stockPartCount: number;
  /** Of these, the parts ERPNext already held (RTV-90). */
  readonly keptPartCount: number;
  readonly stockLineCount: number;
  readonly receivableCount: number;
  readonly payableCount: number;
  readonly journalLineCount: number;
  readonly accountantFileSha256: string;
  /** RTV-92: postings from before the books start that this batch closed for good. */
  readonly closedPostingCount: number;
  readonly countedTransferIds: readonly string[];
  /** RTV-127: payables that are what is left of a Retail Tower invoice. */
  readonly carriedInvoiceCount: number;
  readonly nothingToOpen: boolean;
}

export async function insertBatchSubmittedAudit(client: PoolClient, a: BatchSubmittedAudit): Promise<void> {
  await insertAuditRowInTransaction(client, {
    tenantId: a.tenantId,
    actorUserId: a.actorUserId,
    storeId: null,
    action: "books_cutover.batch_submitted",
    targetType: "books_cutover_batch",
    targetId: a.batchId,
    requestId: a.requestId,
    metadata: {
      batch_id: a.batchId,
      replaces_batch_id: a.replacesBatchId,
      cutover_date: a.cutoverDate,
      store_count: a.storeCount,
      stock_part_count: a.stockPartCount,
      kept_part_count: a.keptPartCount,
      stock_line_count: a.stockLineCount,
      receivable_count: a.receivableCount,
      payable_count: a.payableCount,
      journal_line_count: a.journalLineCount,
      accountant_file_sha256: a.accountantFileSha256,
      closed_posting_count: a.closedPostingCount,
      counted_transfer_ids: a.countedTransferIds,
      carried_invoice_count: a.carriedInvoiceCount,
      nothing_to_open: a.nothingToOpen,
    },
  });
}

/**
 * RTV-92: `books_cutover.parts_offered_again`, one row per press that offered something. `documentRefs`: the documents the
 * Connector had named for these parts, which the new offer clears from the posting rows.
 */
export interface PartsOfferedAgainAudit {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly batchId: string;
  readonly partCount: number;
  readonly documentRefs: readonly { readonly doctype: string; readonly name: string }[];
}

export async function insertPartsOfferedAgainAudit(client: PoolClient, a: PartsOfferedAgainAudit): Promise<void> {
  await insertAuditRowInTransaction(client, {
    tenantId: a.tenantId,
    actorUserId: a.actorUserId,
    storeId: null,
    action: "books_cutover.parts_offered_again",
    targetType: "books_cutover_batch",
    targetId: a.batchId,
    requestId: a.requestId,
    metadata: { part_count: a.partCount, document_refs: a.documentRefs },
  });
}

/** RTV-81: `books_start.recorded`, one row per recorded or moved start date, in the write's transaction. */
export interface BooksStartRecordedAudit {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly recordId: string;
  readonly replacesRecordId: string | null;
  readonly oldStartDate: string | null;
  readonly newStartDate: string;
}

export async function insertBooksStartRecordedAudit(client: PoolClient, a: BooksStartRecordedAudit): Promise<void> {
  await insertAuditRowInTransaction(client, {
    tenantId: a.tenantId,
    actorUserId: a.actorUserId,
    storeId: null,
    action: "books_start.recorded",
    targetType: "books_start_date",
    targetId: a.recordId,
    requestId: a.requestId,
    metadata: { replaces_record_id: a.replacesRecordId, old_start_date: a.oldStartDate, new_start_date: a.newStartDate },
  });
}
