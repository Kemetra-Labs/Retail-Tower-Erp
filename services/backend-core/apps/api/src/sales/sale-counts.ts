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
