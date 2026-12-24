/**
 * The open Count Sessions of a store, as a public port of `inventory` (RT-1453). Store deletion (its preview and its
 * write: one evaluator) and a store's time zone change ask this port, on the caller's client, instead of naming
 * `count_sessions`.
 *
 * Open = not finished: `unfinishedCountSessionIds`, the one rule the Count Sessions switch-off guard uses too.
 */
import type { PoolClient } from "pg";

import { unfinishedCountSessionIds } from "./count-sessions/count-session-unfinished";
import { WINDOW_HOURS } from "./count-sessions/count-timezone";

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

/**
 * Until when a stock count keeps the store's time zone as it is, or null when none does (RTV-70). ERPNext dates the sales
 * around a cut in the store's zone, and only documents that close to it can change sides (`count-timezone.ts`). A change
 * holds the store row `FOR UPDATE` before it asks: a cut holds it `FOR SHARE`, so none is missed.
 */
export async function countBlocksZoneChangeUntil(client: PoolClient, storeId: string): Promise<Date | null> {
  const r = await client.query<{ until: Date | null }>(
    `SELECT max(cut_at) + make_interval(hours => $2) AS until FROM count_sessions
      WHERE store_id = $1 AND state <> 'cancelled' AND cut_at > clock_timestamp() - make_interval(hours => $2)`,
    [storeId, WINDOW_HOURS],
  );
  return r.rows[0]?.until ?? null;
}
