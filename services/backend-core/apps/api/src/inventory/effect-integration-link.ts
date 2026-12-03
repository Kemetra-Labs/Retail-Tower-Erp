/**
 * `not_posted -> pending` for a document's stock effects against its posting intent, shared by the shipment Transfer
 * and purchase emissions. Returns false (the caller throws its own refusal and rolls back) when any effect is not a
 * fresh `not_posted` one.
 */
import type { PoolClient } from 'pg';

export async function markEffectsPending(
  client: Pick<PoolClient, 'query'>,
  intentId: string,
  effectIds: readonly string[],
): Promise<boolean> {
  const r = await client.query(
    `UPDATE inventory_effect_integration
        SET state = 'pending', posting_status_id = $1, updated_at = now()
      WHERE effect_id = ANY($2::uuid[]) AND state = 'not_posted'`,
    [intentId, effectIds],
  );
  return (r.rowCount ?? 0) === effectIds.length;
}
