/**
 * RTV-118 — the sales ERPNext is not offered because a batch was expired on the sale's business date, and the one
 * next step for each: the same facts `reResolvePosting` judges a release by.
 */
import type { PoolClient } from "pg";

import { EXPIRED_HELD_LINES_SQL } from "@data-pulse-2/db";

/** In the order they have to happen: ERPNext first (RTV-121 keeps Retail Tower from outliving it). */
export type ExpiredHeldNextStep =
  | "await_erpnext_date"
  | "correct_in_erpnext"
  | "correct_in_retail_tower"
  | "await_batch_link"
  | "release";

interface ExpiredHeldLine {
  readonly saleLineRef: string;
  readonly productName: string;
  readonly batchCode: string;
  readonly businessDate: string;
  readonly expiryDate: string | null;
  readonly erpnextExpiryDate: string | null;
  /** False: no stock run has reported this batch's date; `erpnextExpiryDate` then says nothing. */
  readonly erpnextExpiryKnown: boolean;
}

export interface ExpiredHeldSale {
  readonly lines: ExpiredHeldLine[];
  readonly nextStep: ExpiredHeldNextStep;
}

interface LineRow {
  readonly intent_id: string;
  readonly sale_line_id: string;
  readonly product_name: string;
  readonly batch_code: string;
  readonly business_date: string;
  readonly expiry_date: string | null;
  readonly erp_expiry_known: boolean;
  readonly erp_expiry_date: string | null;
  readonly retail_covers: boolean;
  readonly erp_covers: boolean;
  readonly batch_unlinked: boolean;
}

const STEPS: readonly ExpiredHeldNextStep[] = [
  "await_erpnext_date",
  "correct_in_erpnext",
  "correct_in_retail_tower",
  "await_batch_link",
  "release",
];

function lineStep(row: LineRow): ExpiredHeldNextStep {
  if (!row.erp_expiry_known) return "await_erpnext_date";
  if (!row.erp_covers) return "correct_in_erpnext";
  if (!row.retail_covers) return "correct_in_retail_tower";
  return row.batch_unlinked ? "await_batch_link" : "release";
}

/** The expired-held lines of each intent's current version, keyed by intent. */
export async function expiredHeldSales(
  client: Pick<PoolClient, "query">,
  tenantId: string,
  intentIds: readonly string[],
): Promise<Map<string, ExpiredHeldSale>> {
  const rows = await client.query<LineRow>(EXPIRED_HELD_LINES_SQL, [tenantId, intentIds]);
  const sales = new Map<string, ExpiredHeldSale>();
  for (const row of rows.rows) {
    const sale = sales.get(row.intent_id) ?? { lines: [], nextStep: "release" as const };
    sale.lines.push({
      saleLineRef: row.sale_line_id,
      productName: row.product_name,
      batchCode: row.batch_code,
      businessDate: row.business_date,
      expiryDate: row.expiry_date,
      erpnextExpiryDate: row.erp_expiry_date,
      erpnextExpiryKnown: row.erp_expiry_known,
    });
    const step = lineStep(row);
    sales.set(row.intent_id, {
      lines: sale.lines,
      nextStep: STEPS.indexOf(step) < STEPS.indexOf(sale.nextStep) ? step : sale.nextStep,
    });
  }
  return sales;
}
