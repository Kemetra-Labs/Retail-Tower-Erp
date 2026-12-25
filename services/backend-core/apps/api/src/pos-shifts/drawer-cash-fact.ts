/**
 * RTV-111: one recorded drawer cash fact, as the ERP posting side reads it, on the caller's client (its transaction and
 * RLS context stay in force). This file reads a movement; the counted difference of a close is `shift-closes`' to read.
 * Only a fact that was stored to post resolves (`posting_date` set). The cashier's note, the user, the device, the
 * approver and the shift totals are not read: they never leave Retail Tower.
 */
import type { PoolClient } from "pg";

export interface DrawerCashFact {
  readonly fact: "movement" | "variance";
  readonly shiftId: string;
  /** Null for a variance, as is `reasonCode`. */
  readonly movementId: string | null;
  readonly storeId: string;
  /** `in`: the drawer's cash goes up (cash put in, or a count that is over). */
  readonly direction: "in" | "out";
  /** Positive exact `numeric(19,4)` text. */
  readonly amount: string;
  readonly currencyCode: string;
  readonly reasonCode: string | null;
  readonly occurredAt: Date;
  /** The store-local day of `occurredAt`, stored with the fact (`YYYY-MM-DD`); the shift's day when that is before the books start. */
  readonly postingDate: string;
  /** True when `postingDate` is not the local day of `occurredAt`: the till's clock was wrong. */
  readonly dateCorrected: boolean;
}

export async function readMovementToPost(client: Pick<PoolClient, "query">, movementId: string): Promise<DrawerCashFact | null> {
  const r = await client.query<Omit<DrawerCashFact, "fact">>(
    `SELECT m.shift_id AS "shiftId", m.id AS "movementId", m.store_id AS "storeId",
            CASE m.kind WHEN 'pay_in' THEN 'in' ELSE 'out' END AS direction, m.amount::text AS amount,
            m.currency_code AS "currencyCode", m.reason_code AS "reasonCode", m.occurred_at AS "occurredAt",
            to_char(m.posting_date, 'YYYY-MM-DD') AS "postingDate",
            m.posting_date_corrected AS "dateCorrected"
       FROM shift_cash_movements m
      WHERE m.id = $1 AND m.posting_date IS NOT NULL`,
    [movementId],
  );
  return r.rows[0] ? { fact: "movement", ...r.rows[0] } : null;
}
