/**
 * RTV-58 — a user's display name when it is fit to show someone outside their company, owned by `auth`
 * (module-map.json: `users`): something visible, and never an email address. Runs on the CALLER's client.
 */
import type { PoolClient } from "pg";

export async function userShownName(client: Pick<PoolClient, "query">, userId: string): Promise<string | null> {
  const { rows } = await client.query<{ display_name: string | null }>(`SELECT u.display_name FROM users u WHERE u.id = $1`, [userId]);
  const name = (rows[0]?.display_name ?? "").trim();
  return !/[^\p{C}\p{Z}\p{DI}\u2800]/u.test(name) || name.includes("@") ? null : name;
}
