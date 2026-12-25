/**
 * RTV-111: the counted difference of a shift's close, as the ERP posting side reads it, on the caller's client (its
 * transaction and RLS context stay in force). Null unless the close was stored to post (`posting_date` set). The close's
 * people, totals and reasons are not read: they never leave Retail Tower.
 */
import type { PoolClient } from "pg";

import type { DrawerCashFact } from "../pos-shifts";

export async function readCountedDifferenceToPost(client: Pick<PoolClient, "query">, shiftId: string): Promise<DrawerCashFact | null> {
  const r = await client.query<Omit<DrawerCashFact, "fact" | "movementId" | "reasonCode">>(
    `SELECT c.shift_id AS "shiftId", c.store_id AS "storeId", CASE WHEN c.variance > 0 THEN 'in' ELSE 'out' END AS direction,
            abs(c.variance)::text AS amount, c.currency_code AS "currencyCode", c.closed_at AS "occurredAt",
            to_char(c.posting_date, 'YYYY-MM-DD') AS "postingDate",
            c.posting_date_corrected AS "dateCorrected"
       FROM shift_closes c
      WHERE c.shift_id = $1 AND c.posting_date IS NOT NULL AND c.variance <> 0`,
    [shiftId],
  );
  return r.rows[0] ? { fact: "variance", movementId: null, reasonCode: null, ...r.rows[0] } : null;
}
