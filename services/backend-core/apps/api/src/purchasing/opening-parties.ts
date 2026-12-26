/**
 * RT-1702: the tenant's suppliers named by an opening balance batch's payables, as a public port of `purchasing`. Read
 * on the caller's client, so its transaction and RLS context stay in force: another tenant's supplier is absent.
 */
import type { PoolClient } from "pg";

/** supplierId (lower case) -> its name, for the visible suppliers among `ids`. */
export async function supplierNames(client: Pick<PoolClient, "query">, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const r = await client.query<{ id: string; name: string }>(
    `SELECT id::text AS id, name FROM suppliers WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(r.rows.map((x) => [x.id, x.name] as const));
}

/**
 * RTV-92: whether a purchase document dated before the day has an ERP posting. Its amounts are in the opening balances
 * already, and a purchase posting can't be closed as history, so the opening is refused.
 */
export async function purchasePostedBefore(client: Pick<PoolClient, "query">, tenantId: string, day: string): Promise<boolean> {
  const r = await client.query<{ found: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM goods_receipts WHERE tenant_id = $1 AND posting_status_id IS NOT NULL AND business_date < $2::date)
         -- RTV-127: a late bill of older receipts posts by itself, from the start day.
         OR EXISTS (SELECT 1 FROM supplier_invoices i WHERE i.tenant_id = $1 AND i.posting_status_id IS NOT NULL AND i.invoice_date < $2::date
                       AND NOT (i.basis = 'receipts' AND NOT EXISTS (SELECT 1 FROM goods_receipts g
                                 WHERE g.tenant_id = i.tenant_id AND g.invoice_id = i.id AND g.posting_status_id IS NOT NULL)))
         OR EXISTS (SELECT 1 FROM supplier_payments WHERE tenant_id = $1 AND posting_status_id IS NOT NULL AND business_date < $2::date)
         OR EXISTS (SELECT 1 FROM supplier_returns WHERE tenant_id = $1 AND posting_status_id IS NOT NULL AND business_date < $2::date)
         AS found`,
    [tenantId, day],
  );
  return r.rows[0]?.found === true;
}
