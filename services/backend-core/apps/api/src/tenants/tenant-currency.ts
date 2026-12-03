/**
 * RT-1691 (W10 I-10b): the tenant's currency (`tenants.default_currency_code`), read by the purchasing module on the
 * caller's client (tenant RLS in force). Every purchasing amount is in it.
 */
import type { PoolClient } from "pg";

/** The tenant's ISO 4217 currency code, or null when the tenant is not visible. */
export async function tenantCurrencyCode(client: Pick<PoolClient, "query">, tenantId: string): Promise<string | null> {
  const r = await client.query<{ default_currency_code: string }>(
    `SELECT default_currency_code FROM tenants WHERE id = $1::uuid`,
    [tenantId],
  );
  return r.rows[0]?.default_currency_code ?? null;
}
