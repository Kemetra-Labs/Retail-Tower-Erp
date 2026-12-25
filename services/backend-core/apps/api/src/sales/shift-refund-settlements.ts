/**
 * RT-1624 (RT-1545 F-3) — catalog's answer to the pos-shifts inverted port `SHIFT_REFUND_SETTLEMENTS`:
 * the refund settlement of the returns a shift's close claims (contract `pos-shifts.openapi.yaml`
 * `closeShift`, "Refund cross-check", R-9).
 *
 * Derived from the append-only acceptance, allocation and execution rows, like `loadSettlement`
 * (`return-reads.ts`, RT-277), but per SHIFT: only executions with `outcome = 'settled'` whose
 * `shift_ref` is the closing shift count, so an execution bound to another shift never does. Every row is
 * scoped to the shift's tenant and store (and to RLS on the caller's client), so another tenant's or
 * store's return, execution or reversal is simply absent. Sums stay `numeric`, sent as exact text.
 */
import type { PoolClient } from "pg";

import type {
  RefundSettlementRow,
  SettlementShift,
  ShiftRefundSettlementReader,
  VoidCashSaleRow,
} from "../pos-shifts";

interface SettlementDbRow {
  return_id: string;
  credit_sale: boolean;
  zero_total: boolean;
  settled_in_shift: boolean;
  settled_amount: string;
  cash_tender_amount: string;
}

/** $1 tenant, $2 store, $3 return ids, $4 the closing shift's id (the executions' `shift_ref`). */
const SETTLEMENTS_SQL = `
  SELECT r.id AS return_id,
         EXISTS (SELECT 1 FROM sale_credit_reversals cr
                  WHERE cr.return_id = r.id
                    AND cr.tenant_id = r.tenant_id
                    AND cr.store_id = r.store_id) AS credit_sale,
         r.return_total = 0 AS zero_total,
         x.settled >= r.return_total AS settled_in_shift,
         x.settled::numeric(19,4)::text AS settled_amount,
         COALESCE((SELECT SUM(t.amount) FROM sale_return_tenders t
                    WHERE t.return_id = r.id
                      AND t.tenant_id = r.tenant_id
                      AND t.method = 'cash'), 0)::numeric(19,4)::text AS cash_tender_amount
    FROM sale_returns r
   CROSS JOIN LATERAL (
     SELECT COALESCE(SUM(e.amount), 0) AS settled
       FROM refund_executions e
      WHERE e.return_id = r.id
        AND e.tenant_id = r.tenant_id
        AND e.store_id = r.store_id
        AND e.shift_ref = $4
        AND e.outcome = 'settled'
   ) x
   WHERE r.tenant_id = $1
     AND r.store_id = $2
     AND r.id = ANY($3::uuid[])`;

/** The settlement of `returnIds` for `shift`'s close; see the file comment. */
export async function readShiftRefundSettlements(
  client: PoolClient,
  shift: SettlementShift,
  returnIds: ReadonlyArray<string>,
): Promise<RefundSettlementRow[]> {
  if (returnIds.length === 0) return [];
  const r = await client.query<SettlementDbRow>(SETTLEMENTS_SQL, [
    shift.tenantId,
    shift.storeId,
    [...returnIds],
    shift.shiftId,
  ]);
  return r.rows.map((row) => ({
    returnId: row.return_id,
    creditSale: row.credit_sale,
    zeroTotal: row.zero_total,
    settledInShift: row.settled_in_shift,
    settledAmount: row.settled_amount,
    cashTenderAmount: row.cash_tender_amount,
  }));
}

/** The `sourceSystem` every till captures its sales with. */
const TILL_SOURCE_SYSTEM = "pos-pulse";

interface VoidCashSaleDbRow {
  sale_id: string;
  external_id: string;
  device_id: string | null;
  currency_code: string;
  pos_total: string;
  tenders_known: boolean;
  cash_tender_amount: string;
  void_id: string | null;
}

/** RTV-101. $1 tenant, $2 store; `where` narrows on $3. */
const voidCashSalesSql = (where: string): string => `
  SELECT s.id AS sale_id, s.external_id, s.device_id, s.currency_code,
         s.pos_total::text AS pos_total,
         s.tender_count > 0 AS tenders_known,
         COALESCE((SELECT SUM(t.amount) FROM sale_tenders t
                    WHERE t.sale_id = s.id
                      AND t.tenant_id = s.tenant_id
                      AND t.method = 'cash'), 0)::numeric(19,4)::text AS cash_tender_amount,
         v.id AS void_id
    FROM sales s
    LEFT JOIN sale_voids v
      ON v.sale_id = s.id AND v.tenant_id = s.tenant_id AND v.store_id = s.store_id
   WHERE s.tenant_id = $1
     AND s.store_id = $2
     AND ${where}`;

const VOIDED_SALES_SQL = voidCashSalesSql("v.id = ANY($3::uuid[])");
const TILL_SALES_SQL = voidCashSalesSql(`s.source_system = '${TILL_SOURCE_SYSTEM}' AND s.external_id = ANY($3::text[])`);

type StoreScope = Pick<SettlementShift, "tenantId" | "storeId">;

async function readVoidCashSales(
  client: PoolClient,
  sql: string,
  query: { readonly scope: StoreScope; readonly keys: ReadonlyArray<string> },
): Promise<VoidCashSaleRow[]> {
  if (query.keys.length === 0) return [];
  const r = await client.query<VoidCashSaleDbRow>(sql, [query.scope.tenantId, query.scope.storeId, [...query.keys]]);
  return r.rows.map((row) => ({
    saleId: row.sale_id,
    externalId: row.external_id,
    deviceId: row.device_id,
    currencyCode: row.currency_code,
    posTotal: row.pos_total,
    tendersKnown: row.tenders_known,
    cashTenderAmount: row.cash_tender_amount,
    voidId: row.void_id,
  }));
}

export const shiftRefundSettlementReader: ShiftRefundSettlementReader = {
  readRefundSettlements: readShiftRefundSettlements,
  readVoidedSales: (client, scope, voidIds) => readVoidCashSales(client, VOIDED_SALES_SQL, { scope, keys: voidIds }),
  readTillSales: (client, scope, externalIds) => readVoidCashSales(client, TILL_SALES_SQL, { scope, keys: externalIds }),
};
