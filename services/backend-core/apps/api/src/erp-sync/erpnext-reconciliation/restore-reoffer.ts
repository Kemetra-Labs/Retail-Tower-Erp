/**
 * RTV-128 — after ERPNext is restored from a backup, offer the sales and returns it may have lost to the Connector
 * again. Used only by the operator command `erp-restore-reoffer`.
 *
 * Backend-Core never re-offers a `posted` row by itself, so an invoice made after that backup would stay missing. This
 * offers EVERY sale and return posted since the chosen time, not only the missing ones: ERPNext's name counter goes back
 * with the backup, so a new invoice can take the name an older row still points to. The Connector's Posting Log decides
 * per row: a surviving invoice is echoed, a missing one is made once.
 *
 * The rows keep their frozen resolution and their order. Any other posted kind in the window (a count, a transfer, a
 * purchase, an opening) refuses the run, since its document is not covered by this command, until the operator says
 * with `--others-done` that those were checked in ERPNext by hand. They are never changed here.
 *
 * Runs on the caller's tenant-scoped client, inside its transaction.
 */
import type { PoolClient } from "pg";

import { lockPostingFeedSequence } from "@data-pulse-2/db";

import { applyPostingSignalToEffects } from "../../inventory";
import { insertAuditEvent } from "./posting-resolution.writer";

/** One line of ERPNext's Posting Log whose document exists. */
export interface ErpLogEntry {
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly documentName: string;
}

export interface ReofferInput {
  readonly tenantId: string;
  /** The time of the ERPNext backup that was restored (with a margin before it). */
  readonly since: Date;
  readonly erpLog: readonly ErpLogEntry[] | null;
  /** Null lists only. `expect` is the number of rows the operator saw listed. */
  readonly apply: { readonly actorUserId: string; readonly expect: number; readonly reason: string; readonly othersDone: boolean } | null;
}

export interface ReofferRow {
  readonly workItemRef: string;
  readonly kind: "sale_post" | "reversal";
  readonly sourceSystem: string;
  readonly externalId: string;
  readonly storeId: string;
  readonly documentRef: string;
  readonly postedAt: string | null;
  /** Present only when the ERPNext log was given. */
  readonly missingInErp?: boolean;
}

export interface ReofferReport {
  readonly outcome: "listed" | "reoffered" | "refused";
  readonly reason?: "count_changed" | "other_kinds";
  readonly rows: readonly ReofferRow[];
  readonly otherKinds: readonly { readonly kind: string; readonly count: number }[];
  /** Documents ERPNext has whose sale this company does not know (Backend-Core itself was restored). */
  readonly unknownToRetailTower: readonly ErpLogEntry[];
}

interface PostedRow {
  id: string;
  kind: string;
  source_system: string;
  external_id: string;
  store_id: string;
  document_ref: string;
  posted_at: Date | null;
}

const isCovered = (row: PostedRow): boolean => row.kind === "sale_post" || row.kind === "reversal";

/** The second half of the Connector's replay key: a return is keyed by its own row, everything else by its external id. */
const logKey = (row: PostedRow): string => `${row.source_system}\t${row.kind === "reversal" ? row.id : row.external_id}`;

export async function reofferAfterErpRestore(client: PoolClient, input: ReofferInput): Promise<ReofferReport> {
  // Before the row locks below: every writer of a feed sequence takes this lock first.
  if (input.apply) await lockPostingFeedSequence(client, input.tenantId);
  // A posted row without a time predates migration 0042; it counts as inside the window, since re-offering is safe.
  const found = await client.query<PostedRow>(
    `SELECT id, kind, source_system, external_id, store_id, document_ref, posted_at
       FROM erpnext_posting_status
      WHERE tenant_id = $1 AND status = 'posted' AND (posted_at IS NULL OR posted_at >= $2)
      ORDER BY sequence${input.apply ? " FOR UPDATE" : ""}`,
    [input.tenantId, input.since],
  );
  const covered = found.rows.filter(isCovered);
  const others = new Map<string, number>();
  for (const r of found.rows) if (!isCovered(r)) others.set(r.kind, (others.get(r.kind) ?? 0) + 1);

  const inErp = input.erpLog && new Set(input.erpLog.map((e) => `${e.sourceSystem}\t${e.externalId}`));
  const report = {
    rows: covered.map((r) => ({
      workItemRef: r.id,
      kind: r.kind as ReofferRow["kind"],
      sourceSystem: r.source_system,
      externalId: r.external_id,
      storeId: r.store_id,
      documentRef: r.document_ref,
      postedAt: r.posted_at?.toISOString() ?? null,
      ...(inErp ? { missingInErp: !inErp.has(logKey(r)) } : {}),
    })),
    otherKinds: [...others].map(([kind, count]) => ({ kind, count })),
    unknownToRetailTower: input.erpLog ? await unknownEntries(client, input.tenantId, input.erpLog) : [],
  };
  if (!input.apply) return { outcome: "listed", ...report };
  if (others.size > 0 && !input.apply.othersDone) return { outcome: "refused", reason: "other_kinds", ...report };
  if (covered.length !== input.apply.expect) return { outcome: "refused", reason: "count_changed", ...report };
  for (const row of covered) await reoffer(client, input.tenantId, input.apply, row);
  return { outcome: "reoffered", ...report };
}

/** One row at a time: `sequence` is an identity, so the order of the updates is the order of the feed. */
async function reoffer(client: PoolClient, tenantId: string, by: { actorUserId: string; reason: string }, row: PostedRow): Promise<void> {
  await client.query(
    `UPDATE erpnext_posting_status
        SET status = 'pending', document_ref = NULL, posted_at = NULL, sequence = DEFAULT, retry_count = 0, updated_at = now()
      WHERE id = $1`,
    [row.id],
  );
  await applyPostingSignalToEffects(client, { postingStatusId: row.id, signal: "erp_restored", stateReason: "erp_restored" });
  await insertAuditEvent(client, tenantId, by.actorUserId, {
    action: "erpnext.posting.erp_restore_reoffer",
    targetType: "erpnext_posting_status",
    targetId: row.id,
    metadata: { previousDocumentRef: row.document_ref, previousPostedAt: row.posted_at?.toISOString() ?? null, reason: by.reason },
  });
}

async function unknownEntries(client: PoolClient, tenantId: string, log: readonly ErpLogEntry[]): Promise<ErpLogEntry[]> {
  const r = await client.query<ErpLogEntry>(
    `SELECT e.source_system AS "sourceSystem", e.external_id AS "externalId", e.document_name AS "documentName"
       FROM unnest($2::text[], $3::text[], $4::text[]) WITH ORDINALITY AS e(source_system, external_id, document_name, n)
      WHERE NOT EXISTS (
              SELECT 1 FROM erpnext_posting_status s
               WHERE s.tenant_id = $1 AND s.source_system = e.source_system
                 AND e.external_id = CASE WHEN s.kind = 'reversal' THEN s.id::text ELSE s.external_id END)
      ORDER BY e.n`,
    [tenantId, log.map((e) => e.sourceSystem), log.map((e) => e.externalId), log.map((e) => e.documentName)],
  );
  return r.rows;
}
