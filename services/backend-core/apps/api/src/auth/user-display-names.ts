/**
 * Users' display names, and which of them still have an account, as a public port of `auth` (the owner of `users`; RT-1453 boundaries; RTV-58).
 * Runs on the caller's client. A missing user or name is absent from the map.
 */
import type { PoolClient } from "pg";

export async function userDisplayNames(
  client: PoolClient,
  userIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (userIds.length === 0) return new Map();
  const { rows } = await client.query<{ id: string; display_name: string | null }>(
    `SELECT id::text AS id, display_name FROM users WHERE id = ANY($1::uuid[])`,
    [[...new Set(userIds)]],
  );
  return new Map(rows.flatMap((row) => (row.display_name === null ? [] : [[row.id, row.display_name] as const])));
}

/** Those of `userIds` whose account is not deleted. */
export async function liveUserIds(client: PoolClient, userIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (userIds.length === 0) return new Set();
  const { rows } = await client.query<{ id: string }>(
    `SELECT id::text AS id FROM users WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
    [[...new Set(userIds)]],
  );
  return new Set(rows.map((row) => row.id));
}
