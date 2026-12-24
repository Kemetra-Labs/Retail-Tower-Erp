/**
 * The open Count Sessions of a store, as a public port of `inventory` (RT-1453). Store deletion (its preview and its
 * write: one evaluator) asks this port, on the caller's client, instead of naming `count_sessions`.
 *
 * Open = not finished: `unfinishedCountSessionIds`, the one rule the Count Sessions switch-off guard uses too.
 */
import type { PoolClient } from "pg";

import { unfinishedCountSessionIds } from "./count-sessions/count-session-unfinished";

interface OpenCountSessionRecord {
  readonly sessionId: string;
  readonly status: string;
}

/** Every open Count Session of the store, with no row cap: the exact count a deletion guard decides on. */
export async function countOpenCountSessionsOfStore(client: PoolClient, storeId: string): Promise<number> {
  return (await unfinishedCountSessionIds(client, { storeId })).length;
}

/** The open Count Sessions of the store by id, capped at `limit` (a preview list, never the guard). */
export async function listOpenCountSessionsOfStore(
  client: PoolClient,
  storeId: string,
  limit: number,
): Promise<OpenCountSessionRecord[]> {
  const ids = await unfinishedCountSessionIds(client, { storeId });
  const r = await client.query<{ id: string; state: string }>(
    `SELECT id, state FROM count_sessions WHERE id = ANY($1::uuid[]) ORDER BY id LIMIT $2`,
    [ids, limit],
  );
  return r.rows.map((row) => ({ sessionId: row.id, status: row.state }));
}
