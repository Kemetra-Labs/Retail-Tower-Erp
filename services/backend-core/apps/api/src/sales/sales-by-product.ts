/**
 * RTV-167 — what one set of stores sold by product over a range of business dates, with the money
 * taken by payment type, for the console sales by product. The `sales` module owns these tables, so
 * the reader asks here. Read only, on the caller's client inside its tenant transaction (RLS).
 *
 * One statement, so the product page, the totals and the payment figures come from one snapshot.
 *
 *   - Sold: the lines of the sales whose `business_date` is in the range, leaving out every sale that
 *     has a void (the `readStoreSalesPeriods` rule).
 *   - Returned: the return lines of the returns whose own `business_date` is in the range, attributed
 *     to the returned sale line's product and unit; a return of a voided sale is not counted.
 *   - A group is one currency, product and unit. A line with no product is grouped by the name it was
 *     sold under, never dropped and never mixed with another name. Units and currencies are never added.
 */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

/** Where the next page starts: the last row's place in the list order. */
export interface ProductSalesPosition {
  readonly currencyCode: string;
  readonly netValue: string;
  /** The md5 of the group (product, sold name of a line with no product, unit): the last tie-break. */
  readonly rowKey: string;
}

export interface ProductSalesInput {
  readonly tenantId: string;
  /** The stores to count, each with its current IANA timezone (for the legacy refunds' local date). */
  readonly stores: ReadonlyArray<{ readonly id: string; readonly timezone: string }>;
  readonly from: string;
  readonly to: string;
  /** The last row of the previous page (exclusive), or null for the first page. */
  readonly after: ProductSalesPosition | null;
  /** The number of product rows to read. */
  readonly limit: number;
}

/** One product and unit. Quantities and money are exact decimal text. */
export interface ProductSalesRow extends ProductSalesPosition {
  /** The product, or null for a line sold with none. */
  readonly productRef: string | null;
  readonly unit: string;
  /** The name the line was sold under (the highest when it changed). */
  readonly lineName: string;
  readonly soldQuantity: string;
  readonly returnedQuantity: string;
  readonly netQuantity: string;
}

/**
 * A money total of one currency.
 *   - `sold_lines` / `returned_lines`: the line amounts behind the product rows;
 *   - `sales`: the counted sales' totals; `returns`: the returns' totals;
 *   - `refunds`: legacy amount-only refunds (no product);
 *   - `tender` / `return_tender`: money by payment method; `on_account`: the payers' share of the sales.
 */
export interface ProductSalesMoneyRow {
  readonly kind: "sold_lines" | "returned_lines" | "sales" | "returns" | "refunds" | "tender" | "on_account" | "return_tender";
  readonly currencyCode: string;
  readonly method: string | null;
  readonly amount: string;
}

/**
 * $1 tenant, $2 store ids, $3 first date, $4 last date, $5..$7 the last row of the previous page
 * (currency, net value, row key; all null on the first page), $8 row limit, $9 the stores' timezones.
 * Sale lines are read sale by sale (LATERAL, OFFSET 0), so the cost follows the range, not the
 * store's age.
 */
const SALES_BY_PRODUCT_SQL = `
  WITH st AS MATERIALIZED (
    SELECT id, timezone FROM unnest($2::uuid[], $9::text[]) AS x(id, timezone)
  ),
  s AS MATERIALIZED (
    SELECT s.id, s.currency_code::text AS currency_code, s.pos_total
      FROM st
      JOIN sales s ON s.tenant_id = $1::uuid AND s.store_id = st.id AND s.business_date BETWEEN $3::date AND $4::date
     WHERE NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.tenant_id = $1::uuid AND v.sale_id = s.id)
  ),
  r AS MATERIALIZED (
    SELECT r.id, r.currency_code::text AS currency_code, r.return_total
      FROM st
      JOIN sale_returns r ON r.tenant_id = $1::uuid AND r.store_id = st.id AND r.business_date BETWEEN $3::date AND $4::date
     WHERE NOT EXISTS (SELECT 1 FROM sale_voids v WHERE v.tenant_id = $1::uuid AND v.sale_id = r.sale_id)
  ),
  moved AS (
    SELECT l.currency_code, l.tenant_product_ref, l.unit, l.line_name,
           l.quantity AS sold_quantity, l.line_amount AS sold_amount,
           0::numeric AS returned_quantity, 0::numeric AS returned_amount
      FROM s
     CROSS JOIN LATERAL (
       SELECT x.currency_code::text AS currency_code, x.tenant_product_ref, x.unit, x.line_name, x.quantity, x.line_amount
         FROM sale_lines x
        WHERE x.sale_id = s.id AND x.tenant_id = $1::uuid
       OFFSET 0
     ) l
    UNION ALL
    SELECT l.currency_code::text, l.tenant_product_ref, l.unit, l.line_name, 0, 0, rl.quantity, rl.line_amount
      FROM r
      JOIN sale_return_lines rl ON rl.return_id = r.id AND rl.tenant_id = $1::uuid
      JOIN sale_lines l ON l.id = rl.sale_line_id AND l.tenant_id = $1::uuid
  ),
  grouped AS MATERIALIZED (
    SELECT currency_code, tenant_product_ref::text AS product_ref, unit,
           md5(concat_ws(chr(31), tenant_product_ref::text,
                         CASE WHEN tenant_product_ref IS NULL THEN line_name END, unit)) AS row_key,
           max(line_name) AS line_name,
           sum(sold_quantity) AS sold_quantity, sum(returned_quantity) AS returned_quantity,
           sum(sold_amount) AS sold_amount, sum(returned_amount) AS returned_amount,
           sum(sold_amount) - sum(returned_amount) AS net_amount
      FROM moved
     GROUP BY 1, 2, 3, 4
  ),
  page AS (
    SELECT * FROM grouped g
     WHERE $5::text IS NULL
        OR g.currency_code > $5::text
        OR (g.currency_code = $5::text
            AND (g.net_amount < $6::numeric OR (g.net_amount = $6::numeric AND g.row_key > $7::text)))
     ORDER BY g.currency_code, g.net_amount DESC, g.row_key
     LIMIT $8
  )
  SELECT 'row' AS kind, currency_code, NULL::text AS method, net_amount::text AS amount, row_key, product_ref, unit,
         line_name, sold_quantity::text AS sold_quantity, returned_quantity::text AS returned_quantity,
         (sold_quantity - returned_quantity)::text AS net_quantity, net_amount AS ord
    FROM page
  UNION ALL
  SELECT m.kind, m.currency_code, m.method, sum(m.amount)::text, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
    FROM (
      SELECT 'sold_lines' AS kind, currency_code, NULL::text AS method, sold_amount AS amount FROM grouped
      UNION ALL
      SELECT 'returned_lines', currency_code, NULL, returned_amount FROM grouped
      UNION ALL
      SELECT 'sales', currency_code, NULL, pos_total FROM s
      UNION ALL
      SELECT 'returns', currency_code, NULL, return_total FROM r
      UNION ALL
      SELECT 'refunds', f.currency_code::text, NULL, f.pos_refund_amount
        FROM st
        JOIN sale_refunds f ON f.tenant_id = $1::uuid AND f.store_id = st.id
         AND f.refunded_at >= ($3::date - 1)::timestamp AT TIME ZONE 'UTC'
         AND f.refunded_at < ($4::date + 2)::timestamp AT TIME ZONE 'UTC'
       WHERE (f.refunded_at AT TIME ZONE st.timezone)::date BETWEEN $3::date AND $4::date
      UNION ALL
      SELECT 'tender', s.currency_code, t.method, t.amount
        FROM s JOIN sale_tenders t ON t.sale_id = s.id AND t.tenant_id = $1::uuid
      UNION ALL
      SELECT 'on_account', s.currency_code, NULL, p.amount
        FROM s JOIN sale_responsibilities p ON p.sale_id = s.id AND p.tenant_id = $1::uuid
      UNION ALL
      SELECT 'return_tender', r.currency_code, t.method, t.amount
        FROM r JOIN sale_return_tenders t ON t.return_id = r.id AND t.tenant_id = $1::uuid
    ) m
   GROUP BY m.kind, m.currency_code, m.method
   ORDER BY kind, currency_code, ord DESC, row_key`;

interface Raw {
  readonly kind: "row" | ProductSalesMoneyRow["kind"];
  readonly currency_code: string;
  readonly method: string | null;
  readonly amount: string;
  readonly row_key: string;
  readonly product_ref: string | null;
  readonly unit: string;
  readonly line_name: string;
  readonly sold_quantity: string;
  readonly returned_quantity: string;
  readonly net_quantity: string;
}

export async function readSalesByProduct(
  client: Queryable,
  input: ProductSalesInput,
): Promise<{ rows: ProductSalesRow[]; money: ProductSalesMoneyRow[] }> {
  const a = input.after;
  const r = await client.query<Raw>(SALES_BY_PRODUCT_SQL, [
    input.tenantId,
    input.stores.map((s) => s.id),
    input.from,
    input.to,
    a?.currencyCode ?? null,
    a?.netValue ?? null,
    a?.rowKey ?? null,
    input.limit,
    input.stores.map((s) => s.timezone),
  ]);
  const rows: ProductSalesRow[] = [];
  const money: ProductSalesMoneyRow[] = [];
  for (const row of r.rows) {
    if (row.kind === "row") {
      rows.push({
        currencyCode: row.currency_code,
        netValue: row.amount,
        rowKey: row.row_key,
        productRef: row.product_ref,
        unit: row.unit,
        lineName: row.line_name,
        soldQuantity: row.sold_quantity,
        returnedQuantity: row.returned_quantity,
        netQuantity: row.net_quantity,
      });
    } else {
      money.push({ kind: row.kind, currencyCode: row.currency_code, method: row.method, amount: row.amount });
    }
  }
  return { rows, money };
}
