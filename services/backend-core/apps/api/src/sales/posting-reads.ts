/**
 * RT-1463: the sale reads the ERP posting feed's work-item build needs (`buildWorkItem`), as a sales read port.
 *
 * Each read moved here from `erpnext-posting/posting-work-item.projection.ts` with its SQL text unchanged, except
 * that the line read no longer joins the ERP resolution and item-map tables: the posting side reads those itself,
 * keyed by sale line or by product, and merges them in TypeScript (owner decision, RT-1463 comment 18302). Every
 * read takes the caller's client, so the feed's transaction and tenant context (RLS) stay in force. Order is part of
 * the result: the feed must stay byte-identical on every re-pull.
 */
import type { PoolClient } from "pg";

import { SaleTendersNotVisibleError } from "./sale-errors";

/** The sale head a work item is built from. */
export interface PostingSaleHead {
  readonly id: string;
  readonly store_id: string;
  readonly currency_code: string;
  readonly pos_total: string;
  readonly occurred_at: Date;
  readonly business_date: string;
  readonly source_system: string;
  readonly external_id: string;
  readonly tender_count: number;
  readonly responsibility_count: number;
}

/** The sale head, or null when it is not visible under the current tenant. */
export async function readPostingSaleHead(client: PoolClient, saleId: string): Promise<PostingSaleHead | null> {
  const sale = await client.query<PostingSaleHead>(
    `SELECT id, store_id, currency_code, pos_total::text AS pos_total,
            occurred_at, business_date::text AS business_date,
            source_system, external_id, tender_count, responsibility_count
       FROM sales WHERE id = $1`,
    [saleId],
  );
  return sale.rows[0] ?? null;
}

/** One sale line as the work item carries it, before the posting side adds its ERP identity. */
export interface PostingSaleLine {
  readonly line_ref: string;
  readonly line_name: string;
  readonly unit_price: string;
  readonly currency_code: string;
  readonly quantity: string;
  readonly line_amount: string;
  readonly tax_amount: string | null;
  readonly unit: string;
  readonly tenant_product_ref: string | null;
}

/** The sale's lines in `id` order (the feed's fixed order). */
export async function readPostingSaleLines(client: PoolClient, saleId: string): Promise<PostingSaleLine[]> {
  const lines = await client.query<PostingSaleLine>(
    `SELECT sl.id::text AS line_ref, sl.line_name,
            sl.unit_price::text AS unit_price, sl.currency_code,
            sl.quantity::text AS quantity, sl.line_amount::text AS line_amount,
            sl.tax_amount::text AS tax_amount, sl.unit,
            sl.tenant_product_ref::text AS tenant_product_ref
       FROM sale_lines sl
      WHERE sl.sale_id = $1
      ORDER BY sl.id`,
    [saleId],
  );
  return lines.rows;
}

/** A terminal event of a sale that a `reversal` posts: which table holds it, its time and business date. */
export interface PostingReversalSource {
  readonly reversal_kind: "void" | "refund" | "return";
  readonly recorded_at: Date;
  readonly business_date: string | null;
  /** RT-787 (R-7): a return deferred to its settlement at acceptance. */
  readonly posting_deferred?: boolean;
}

/** Classify a reversal's source row by the terminal table that holds it; null when none does. */
export async function readPostingReversalSource(
  client: PoolClient,
  sourceRefId: string,
): Promise<PostingReversalSource | null> {
  const kindRow = await client.query<PostingReversalSource>(
    `SELECT 'void'::text AS reversal_kind, voided_at AS recorded_at,
            business_date::text AS business_date, false AS posting_deferred
       FROM sale_voids WHERE id = $1
     UNION ALL
     SELECT 'refund'::text, refunded_at, NULL::text, false
       FROM sale_refunds WHERE id = $1
     UNION ALL
     SELECT 'return'::text, returned_at, business_date::text, posting_deferred
       FROM sale_returns WHERE id = $1
     LIMIT 1`,
    [sourceRefId],
  );
  return kindRow.rows[0] ?? null;
}

/** One returned line, a non-negative magnitude. */
export interface PostingReturnLine {
  readonly line_ref: string;
  readonly quantity: string;
  readonly line_amount: string;
  readonly tax_amount: string | null;
}

/** A return's lines in `sale_line_id` order, so every re-pull of the feed is byte-identical. */
export async function readPostingReturnLines(client: PoolClient, returnId: string): Promise<PostingReturnLine[]> {
  const rl = await client.query<PostingReturnLine>(
    `SELECT sale_line_id::text AS line_ref, quantity::text AS quantity,
            line_amount::text AS line_amount, tax_amount::text AS tax_amount
       FROM sale_return_lines WHERE return_id = $1 ORDER BY sale_line_id`,
    [returnId],
  );
  return rl.rows;
}

/**
 * RT-86: a `return` whose recorded refund tenders are not visible to the feed. Capture always
 * stores >= 1 (RT-73), so this is a visibility fault (e.g. an RLS policy mismatch), not data.
 * Thrown rather than omitting the item, so the return is neither offered without its tenders nor
 * skipped past (Codex P1/P2, PR #652). Since RT-1325 the feed re-offers that one row under the
 * retry budget instead of failing the whole pull.
 */
export class ReturnTendersNotVisibleError extends Error {
  constructor(returnId: string) {
    super(`return ${returnId} has no visible refund tenders; refusing to offer it without them (RT-86)`);
    this.name = "ReturnTendersNotVisibleError";
  }
}

/** RT-86: one recorded payout of a return (RT-14 D3, cash only), a non-negative magnitude. */
export interface PostingRefundTender {
  readonly method: "cash";
  readonly amount: string;
}

/**
 * RT-86: the return's recorded refund payouts (`sale_return_tenders`), in request order
 * (`ordinal`, unique per return) so every re-pull is byte-identical. Capture guarantees at
 * least one row summing to the return total (RT-73), so zero VISIBLE rows throws
 * {@link ReturnTendersNotVisibleError}: the contract INVARIANT forbids offering a return
 * without its tenders (the field is optional on the wire, and a credit note posted without its
 * cash is terminal), and omitting the item would let the page cursor skip a still-pending row.
 *
 * RT-787 (RT-271 R-7): a return deferred to its settlement at acceptance is emitted only once
 * its settled cash executions sum to its total, so its tenders are those executions, one
 * `{method: cash, amount}` entry each, in execution order (`recordedAt`, then `executionRef`).
 */
const SETTLED_EXECUTIONS_SQL = `SELECT 'cash'::text AS method, amount::text AS amount
   FROM refund_executions WHERE return_id = $1 ORDER BY recorded_at, execution_ref`;
const RECORDED_ALLOCATIONS_SQL = `SELECT method, amount::text AS amount
   FROM sale_return_tenders WHERE return_id = $1 ORDER BY ordinal`;

export async function loadRefundTenders(
  client: PoolClient,
  returnId: string,
  settledOnly: boolean,
): Promise<PostingRefundTender[]> {
  const source = settledOnly ? SETTLED_EXECUTIONS_SQL : RECORDED_ALLOCATIONS_SQL;
  const rt = await client.query<{ method: "cash"; amount: string }>(source, [returnId]);
  if (rt.rows.length === 0) throw new ReturnTendersNotVisibleError(returnId);
  return rt.rows.map((t) => ({ method: t.method, amount: t.amount }));
}

/**
 * RT-77: one way the sale was paid (RT-10 D1/D2), net of change, a non-negative magnitude.
 * RT-1114 (RT-1098 decision 4A): `voucher` is a tender too, carrying its `redemptionId`.
 */
export interface PostingSaleTender {
  readonly method: "cash" | "card_external" | "voucher" | "mobile_wallet" | "instapay";
  readonly amount: string;
  /** card_external only — the card terminal's short reference. */
  readonly reference?: string;
  /** RT-360: the tender line's identity; omitted for a legacy tender. */
  readonly tenderRef?: string;
  /** RT-360: the tender's 1-based apply order; omitted for a legacy tender. */
  readonly sequence?: number;
  /** RT-1114: `voucher` only — the redemption that paid it (V-A `redemption_id`). */
  readonly redemptionId?: string;
}

/**
 * RT-77: the sale's recorded tenders in a fixed order so every re-pull is byte-identical:
 * RT-360 `sequence` first (the Connector builds payment rows in that order), then `method`
 * (unique per sale for legacy tenders, which carry no sequence), then `tender_ref`. The visible row count must equal `sales.tender_count`, else
 * {@link SaleTendersNotVisibleError}: zero visible rows is otherwise indistinguishable from a
 * tender-unknown sale, and offering a tender-bearing sale without its tenders posts it unpaid.
 */
export async function loadSaleTenders(
  client: PoolClient,
  saleId: string,
  expected: number,
): Promise<PostingSaleTender[]> {
  // A tender-unknown sale never touches sale_tenders (capture writes the rows and the count in
  // one transaction), so the pre-RT-77 feed does not depend on the new table's grant.
  if (expected === 0) return [];
  const st = await client.query<{
    method: "cash" | "card_external" | "voucher" | "mobile_wallet" | "instapay";
    amount: string;
    reference: string | null;
    tender_ref: string | null;
    sequence: number | null;
    redemption_id: string | null;
  }>(
    `SELECT method, amount::text AS amount, reference, tender_ref, sequence, redemption_id
       FROM sale_tenders WHERE sale_id = $1
      ORDER BY sequence NULLS LAST, method, tender_ref`,
    [saleId],
  );
  if (st.rows.length !== expected) {
    throw new SaleTendersNotVisibleError(saleId, expected, st.rows.length);
  }
  return st.rows.map((t) => ({
    method: t.method,
    amount: t.amount,
    ...(t.reference === null ? {} : { reference: t.reference }),
    ...(t.tender_ref === null ? {} : { tenderRef: t.tender_ref }),
    ...(t.sequence === null ? {} : { sequence: t.sequence }),
    ...(t.redemption_id === null ? {} : { redemptionId: t.redemption_id }),
  }));
}

/** RTV-112: how a credit sale's void or return splits between cash paid out and the payer's debt. */
export interface PostingCreditAllocation {
  readonly refundable: string;
  readonly adjustment: string;
  /** Null exactly when the adjustment is zero (database check). */
  readonly adjustment_ref: string | null;
}

/** The split recorded with a credit sale's reversal, by the ordinary void or return row it extends; else null. */
export async function readPostingCreditAllocation(
  client: PoolClient,
  sourceRefId: string,
): Promise<PostingCreditAllocation | null> {
  const r = await client.query<PostingCreditAllocation>(
    `SELECT refundable_amount::text AS refundable, adjustment_amount::text AS adjustment,
            adjustment_ref::text AS adjustment_ref
       FROM sale_credit_reversals WHERE void_id = $1 OR return_id = $1`,
    [sourceRefId],
  );
  return r.rows[0] ?? null;
}

/** One responsibility line of a sale, before the posting side resolves its payer's ERPNext Customer link. */
export interface PostingResponsibility {
  readonly payer_id: string;
  readonly amount: string;
  readonly sequence: number;
}

/** RT-418: the sale's visible responsibility lines in `sequence` order (byte-identical re-pulls). */
export async function readPostingResponsibilities(client: PoolClient, saleId: string): Promise<PostingResponsibility[]> {
  const r = await client.query<PostingResponsibility>(
    `SELECT sr.payer_id::text AS payer_id, sr.amount::text AS amount, sr.sequence
       FROM sale_responsibilities sr
      WHERE sr.sale_id = $1
      ORDER BY sr.sequence`,
    [saleId],
  );
  return r.rows;
}
