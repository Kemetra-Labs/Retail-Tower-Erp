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
