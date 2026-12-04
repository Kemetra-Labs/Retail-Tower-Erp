/**
 * RT-1702: the tenant's customers (payer accounts) named by an opening balance batch's receivables, as a public port of
 * `settlement`. Read on the caller's client, so its transaction and RLS context stay in force: a payer account of
 * another tenant is not visible and so is absent.
 */
import type { PoolClient } from "pg";

/** payerAccountId (lower case) -> its display name, for the visible payer accounts among `ids`. */
export async function payerAccountNames(
  client: Pick<PoolClient, "query">,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const r = await client.query<{ id: string; display_name: string }>(
    `SELECT id::text AS id, display_name FROM payer_account WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(r.rows.map((x) => [x.id, x.display_name] as const));
}
