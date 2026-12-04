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
  readonly stockLineCount: number;
  readonly receivableCount: number;
  readonly payableCount: number;
  readonly journalLineCount: number;
  readonly accountantFileSha256: string;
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
      stock_line_count: a.stockLineCount,
      receivable_count: a.receivableCount,
      payable_count: a.payableCount,
      journal_line_count: a.journalLineCount,
      accountant_file_sha256: a.accountantFileSha256,
    },
  });
}
