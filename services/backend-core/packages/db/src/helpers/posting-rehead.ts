/**
 * Put posting rows back at the head of the feed in a given order. `sequence` is an identity, so only the database can
 * give the new numbers, in the order in which it visits the rows.
 */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/** Up to this many rows, one statement per row is as fast and needs no planner settings. */
const ONE_BY_ONE = 100;

/**
 * Give each of `ids` (all `pending`, of the tenant of the transaction's RLS context) a new feed sequence, past the
 * Connector's cursor, rising in the order of the list. The caller holds the tenant's feed sequence lock.
 *
 * For a large list one UPDATE is three times as fast as one per row (50,000 rows: under 3 seconds, not 8, while the
 * feed lock is held), but SQL does not promise its order. So the plan is held to a hash join that reads the list from
 * first to last and looks each id up among the tenant's rows:
 *   - no nested loop: while the statistics still show a tenant with few postings, the planner expects one row, loops
 *     over the list inside the rows and takes a minute or more for 20,000 (RTV-92);
 *   - the list is padded with NULLs, which match nothing, so that it is always the larger side and never the hashed one;
 *   - enough `work_mem` that the hash stays in one batch, because batches lose the order.
 * The result is still checked, and a wrong order is put right row by row.
 * A `DO` block takes no parameters, so the list travels in a transaction-local setting.
 */
export async function reheadInOrder(client: Queryable, ids: readonly string[]): Promise<void> {
  if (ids.length <= ONE_BY_ONE) {
    for (const id of ids) await client.query(`UPDATE erpnext_posting_status SET sequence = DEFAULT WHERE id = $1`, [id]);
    return;
  }
  await client.query(`SELECT set_config('app.rehead_ids', $1, true)`, [`{${ids.join(",")}}`]);
  await client.query(`DO $$
DECLARE
  listed uuid[] := current_setting('app.rehead_ids')::uuid[];
  padded uuid[] := listed || array_fill(NULL::uuid, ARRAY[10 * cardinality(listed)]);
  nestloop text := current_setting('enable_nestloop');
  mergejoin text := current_setting('enable_mergejoin');
  memory text := current_setting('work_mem');
  one uuid;
BEGIN
  PERFORM set_config('enable_nestloop', 'off', true), set_config('enable_mergejoin', 'off', true),
          set_config('work_mem', '128MB', true);
  UPDATE erpnext_posting_status p SET sequence = DEFAULT
    FROM unnest(padded) WITH ORDINALITY w(id, n) WHERE p.id = w.id;
  IF EXISTS (SELECT 1 FROM (SELECT p.sequence, lag(p.sequence) OVER (ORDER BY w.n) AS before
                              FROM unnest(listed) WITH ORDINALITY w(id, n) JOIN erpnext_posting_status p ON p.id = w.id) x
              WHERE x.before > x.sequence) THEN
    FOREACH one IN ARRAY listed LOOP
      UPDATE erpnext_posting_status SET sequence = DEFAULT WHERE id = one;
    END LOOP;
  END IF;
  PERFORM set_config('enable_nestloop', nestloop, true), set_config('enable_mergejoin', mergejoin, true),
          set_config('work_mem', memory, true);
END $$`);
  await client.query(`SELECT set_config('app.rehead_ids', '', true)`);
}
