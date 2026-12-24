/**
 * RT-1463 — counts of the tenant's sales other modules read, on the caller's client (tenant RLS). Moved from
 * `books-cutover/books-cutover.store.ts` (RT-1702) unchanged: the sales module owns `sales`.
 */
import type { PoolClient } from "pg";

/** The tenant's sales captured before the cutover date (never posted to ERPNext once a batch names that date). */
export async function preCutoverSalesCount(client: Pick<PoolClient, "query">, cutoverDate: string): Promise<number> {
  const r = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM sales WHERE business_date < $1::date`, [
    cutoverDate,
  ]);
  return Number(r.rows[0]?.n ?? "0");
}

/**
 * RTV-81: the tenant's sales, returns and voids dated on or after `date`. Asked with a future date, it finds only
 * documents whose clock ran ahead: purchases, transfers and counts are bounded by the server's clock, sales are not.
 */
export async function salesDocumentsFrom(client: Pick<PoolClient, "query">, tenantId: string, date: string): Promise<number> {
  const r = await client.query<{ n: string }>(
    `SELECT ((SELECT count(*) FROM sales WHERE tenant_id = $1 AND business_date >= $2::date)
           + (SELECT count(*) FROM sale_returns WHERE tenant_id = $1 AND business_date >= $2::date)
           + (SELECT count(*) FROM sale_voids WHERE tenant_id = $1 AND business_date >= $2::date))::text AS n`,
    [tenantId, date],
  );
  return Number(r.rows[0]?.n ?? "0");
}
