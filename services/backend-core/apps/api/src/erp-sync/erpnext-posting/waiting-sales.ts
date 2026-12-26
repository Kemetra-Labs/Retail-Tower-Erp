/**
 * RTV-133: the sales that have not reached ERPNext yet, for the owner to see before turning VAT on: the ones that post
 * after the change follow the new setting. One dated before the books start is not sent at all. They inform and never block (provisional until an accountant confirms).
 */
import type { PoolClient } from "pg";

import { salesRelationSql, saleResponsibilityHoldSql } from "../../sales";
import { latestCutoverBatch } from "../books-cutover/books-cutover.store";
import { latestBooksStart } from "../books-cutover/books-start.store";
import { FROZEN_PAYERS_LINKED_SQL } from "./erpnext-posting.service";
import { isFeedCreditReversalsEnabled, isFeedResponsibilitiesEnabled } from "./responsibilities-feed-gate";

/** Pending sales, and why some need a person. One sale can count under more than one reason. */
export interface WaitingSales {
  readonly total: number;
  /** A line whose kept VAT category cannot be posted (`other`, undecided or never recorded). */
  readonly needCategory: number;
  /** Dated before the day the books start. */
  readonly beforeBooksStart: number;
  /** A credit sale that the posting feed holds. */
  readonly creditHeld: number;
}

export async function countWaitingSales(client: PoolClient, tenantId: string): Promise<WaitingSales> {
  const start = (await latestBooksStart(client, tenantId))?.startDate ?? null;
  const cutover = (await latestCutoverBatch(client, tenantId))?.cutoverDate ?? null;
  const r = await client.query<WaitingSales>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE erpnext_posting_status.current_resolution_version IS NULL OR EXISTS (
              SELECT 1 FROM erpnext_posting_resolution vr
               WHERE vr.intent_id = erpnext_posting_status.id
                 AND vr.resolution_version = erpnext_posting_status.current_resolution_version
                 AND COALESCE(vr.vat_treatment, 'unclassified') NOT IN ('standard', 'zero_rated', 'exempt')))::int AS "needCategory",
            count(*) FILTER (WHERE ws.business_date < COALESCE($2::date, $3::date))::int AS "beforeBooksStart",
            count(*) FILTER (WHERE EXISTS (${saleResponsibilityHoldSql({
              intent: "erpnext_posting_status",
              creditOn: "$4::boolean",
              frozenPayersLinked: FROZEN_PAYERS_LINKED_SQL,
              reversalsOn: "$5::boolean",
              salePosted: "false", // only sale_post rows are counted here
            })}))::int AS "creditHeld"
       FROM erpnext_posting_status
       JOIN ${salesRelationSql("ws")} ON ws.id = erpnext_posting_status.sale_id
      WHERE erpnext_posting_status.tenant_id = $1::uuid AND erpnext_posting_status.kind = 'sale_post'
        AND erpnext_posting_status.status = 'pending'`,
    [tenantId, start, cutover, isFeedResponsibilitiesEnabled(), isFeedCreditReversalsEnabled()],
  );
  return r.rows[0]!;
}
