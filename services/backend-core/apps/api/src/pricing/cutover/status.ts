/** RTV-21 — what an operator reads before and after a cutover. Read-only. */
import { tenantAuthority } from "../pricing-authority";
import { retailBook, lastImportInstant } from "../legacy-import/legacy-import.repository";
import { sweepRows, TWO_PHASE_ROWS, unreadyDevices } from "./readiness";
import type { Queryable } from "./runs";

export interface CutoverStatus {
  readonly authority: string | null;
  readonly book: { readonly currencyCode: string; readonly taxPriceBasis: string } | null;
  readonly lastImportAt: string | null;
  readonly unreadyDevices: readonly string[];
  readonly sweepRows: number;
  readonly twoPhaseRequired: boolean;
  readonly runs: readonly { readonly kind: string; readonly outcome: string; readonly finishedAt: string; readonly reason: string | null }[];
}

export async function cutoverStatus(client: Queryable, tenantId: string): Promise<CutoverStatus> {
  const book = await retailBook(client, tenantId);
  const rows = await sweepRows(client, tenantId);
  const runs = await client.query<{ kind: string; outcome: string; at: Date; reason: string | null }>(
    `SELECT kind, outcome, finished_at AS at, report->>'reason' AS reason FROM pricing_cutover_runs
      WHERE tenant_id = $1::uuid ORDER BY started_at DESC LIMIT 10`,
    [tenantId],
  );
  return {
    authority: await tenantAuthority(client, tenantId),
    book: book === null ? null : { currencyCode: book.currencyCode, taxPriceBasis: book.taxPriceBasis },
    lastImportAt: (await lastImportInstant(client, tenantId))?.toISOString() ?? null,
    unreadyDevices: await unreadyDevices(client, tenantId),
    sweepRows: rows,
    twoPhaseRequired: rows > TWO_PHASE_ROWS,
    runs: runs.rows.map((r) => ({ kind: r.kind, outcome: r.outcome, finishedAt: r.at.toISOString(), reason: r.reason })),
  };
}
