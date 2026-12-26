/**
 * RTV-126: the order in which the documents that waited for a tenant's opening reach ERPNext, and the waits that keep a
 * product's first stock at a branch ahead of what needs it.
 *
 * Order. Each row is sorted by the time its document carries in ERPNext, as a local date and time of its branch:
 *   - a sale by its business date and time of sale; a refund or void by its own time;
 *   - a stock count by the moment it was cut; a departure or an arrival by the time frozen on that step; a hand
 *     write-off (RTV-32) by its own time;
 *   - a receipt, supplier bill, return or payment by its date, at the time it was recorded when that is the same day,
 *     else at the end of the day (the Connector's rule, `purchase_flow.posting_stamp`).
 * A document never sorts before the one it names (a return before its sale, a bill before its receipt). With equal
 * times the named one goes first, then stock coming in, then the old order.
 *
 * Waits. ERPNext refuses a sale of a product the branch never held ("no cost"), whatever another branch holds. So for
 * a branch and product the opening did not cover, every waiting sale, stock count, departure and write-off waits
 * (`erpnext_posting_waits`) for the first waiting receipt, direct supplier bill or arrival that brings it in. An
 * arrival that has no posting row yet (its departure is not confirmed) is stood for by its departure, and the wait moves
 * to the arrival when that is confirmed (`moveWaitsToArrivals`). Departures that would wait for each other do not.
 * A stock count also waits for every earlier movement of its products that goes out late for these reasons, and for an
 * earlier count of them.
 */
import type { PoolClient } from "pg";

type Queryable = Pick<PoolClient, "query">;

const END_OF_DAY = "23:59:59.999999";

/** SQL: the instant `at` in the branch's time zone, held inside the day `day`. */
const onDay = (day: string, at: string, zone: string): string =>
  `CASE WHEN (${at} AT TIME ZONE ${zone})::date > ${day} THEN ${day} + time '${END_OF_DAY}'
        WHEN (${at} AT TIME ZONE ${zone})::date < ${day} THEN ${day}::timestamp
        ELSE ${at} AT TIME ZONE ${zone} END`;

/** SQL: a purchase document's time, the Connector's rule. */
const purchaseTime = (day: string, at: string, zone: string): string =>
  `CASE WHEN (${at} AT TIME ZONE ${zone})::date = ${day} THEN ${at} AT TIME ZONE ${zone}
        ELSE ${day} + time '23:59:59' END`;

/**
 * SQL: the waiting rows of the tenant of the RLS context (`$1`), one per row, with `ts` (the sort time), `depth` (how
 * many documents it names), `incoming` and `seq`.
 */
const KEYS_CTE = `
  w AS (
    SELECT p.id, p.kind, p.store_id, p.sale_id, p.source_ref_id, p.sequence AS seq, p.created_at,
           p.count_posting_datetime, p.current_resolution_version AS version, COALESCE(s.timezone, 'UTC') AS zone
      FROM erpnext_posting_status p
      LEFT JOIN stores s ON s.id = p.store_id
     WHERE p.tenant_id = $1::uuid AND p.status = 'pending' AND p.kind NOT IN ('opening_stock', 'opening_ledger')
  ),
  sale AS (
    SELECT w.id, w.sale_id, ${onDay("s.business_date", "s.occurred_at", "w.zone")} AS ts
      FROM w JOIN sales s ON s.id = w.sale_id WHERE w.kind = 'sale_post'
  ),
  receipt AS (
    SELECT w.id, g.id AS doc, ${purchaseTime("g.business_date", "g.recorded_at", "w.zone")} AS ts
      FROM w JOIN goods_receipts g ON g.posting_status_id = w.id WHERE w.kind = 'purchase_receipt'
  ),
  invoice AS (
    SELECT w.id, i.id AS doc, i.basis,
           GREATEST(${purchaseTime("i.invoice_date", "i.recorded_at", "w.zone")},
                    max(receipt.ts)) AS ts
      FROM w
      JOIN supplier_invoices i ON i.posting_status_id = w.id
      LEFT JOIN supplier_invoice_lines l ON l.invoice_id = i.id AND l.receipt_id IS NOT NULL
      LEFT JOIN receipt ON receipt.doc = l.receipt_id
     WHERE w.kind = 'purchase_invoice'
     GROUP BY w.id, i.id, i.basis, i.invoice_date, i.recorded_at, w.zone
  ),
  ret AS (
    SELECT w.id, r.id AS doc,
           GREATEST(${purchaseTime("r.business_date", "r.recorded_at", "w.zone")}, receipt.ts, invoice.ts) AS ts
      FROM w
      JOIN supplier_returns r ON r.posting_status_id = w.id
      LEFT JOIN receipt ON receipt.doc = r.receipt_id
      LEFT JOIN invoice ON invoice.doc = r.invoice_id
     WHERE w.kind = 'purchase_return'
  ),
  payment AS (
    SELECT w.id,
           GREATEST(${purchaseTime("y.business_date", "y.recorded_at", "w.zone")},
                    (SELECT max(invoice.ts) FROM supplier_payment_allocations a
                       JOIN invoice ON invoice.doc = a.invoice_id WHERE a.payment_id = y.id),
                    (SELECT max(ret.ts) FROM supplier_payment_credits c
                       JOIN ret ON ret.doc = c.return_id WHERE c.payment_id = y.id)) AS ts
      FROM w JOIN supplier_payments y ON y.posting_status_id = w.id
     WHERE w.kind = 'supplier_payment'
  ),
  reversal AS (
    SELECT w.id, GREATEST(COALESCE(${onDay("own.day", "own.at", "w.zone")}, w.created_at AT TIME ZONE w.zone),
                          sale.ts) AS ts,
           sale.id AS sale_row
      FROM w
      LEFT JOIN LATERAL (
        SELECT v.business_date AS day, v.voided_at AS at FROM sale_voids v WHERE v.id = w.source_ref_id
        UNION ALL SELECT b.business_date, b.returned_at FROM sale_returns b WHERE b.id = w.source_ref_id
        UNION ALL SELECT store_business_date(f.store_id, f.refunded_at), f.refunded_at
                    FROM sale_refunds f WHERE f.id = w.source_ref_id
      ) own ON true
      LEFT JOIN sale ON sale.sale_id = w.sale_id
     WHERE w.kind = 'reversal'
  ),
  k AS (
    SELECT w.id, w.kind, w.store_id, w.seq, w.sale_id, w.version,
           COALESCE(sale.ts, reversal.ts, receipt.ts, invoice.ts, ret.ts, payment.ts,
                    leg.posting_datetime::timestamptz AT TIME ZONE w.zone,
                    w.count_posting_datetime::timestamptz AT TIME ZONE w.zone,
                    wo.occurred_at AT TIME ZONE w.zone,
                    w.created_at AT TIME ZONE w.zone) AS ts,
           CASE w.kind WHEN 'reversal' THEN 1 WHEN 'purchase_return' THEN 2 WHEN 'supplier_payment' THEN 3
                       WHEN 'purchase_invoice' THEN (invoice.basis = 'receipts')::int ELSE 0 END AS depth,
           (w.kind IN ('purchase_receipt', 'transfer_receive', 'reversal')
             OR COALESCE(invoice.basis = 'direct', false)) AS incoming
      FROM w
      LEFT JOIN sale ON sale.id = w.id
      LEFT JOIN reversal ON reversal.id = w.id
      LEFT JOIN receipt ON receipt.id = w.id
      LEFT JOIN invoice ON invoice.id = w.id
      LEFT JOIN ret ON ret.id = w.id
      LEFT JOIN payment ON payment.id = w.id
      LEFT JOIN transfer_postings leg ON leg.intent_id = w.id
      LEFT JOIN write_off_postings wo ON wo.intent_id = w.id
  )`;

/**
 * One statement, so that the sort times are worked out once: it writes the first-stock waits for the branches and
 * products the opening did not cover, and returns the rows in their order. A pair of two departures, the only kind that
 * can lie on a cycle, is returned instead of written (`departures`).
 */
const RELEASE_SQL = `
  WITH ${KEYS_CTE},
  covered AS (
    SELECT DISTINCT sp.store_id, line.value ->> 'erpnextItemRef' AS item
      FROM books_cutover_batches b
      JOIN books_cutover_parts lp ON lp.batch_id = b.id AND lp.kind = 'opening_ledger'
      CROSS JOIN LATERAL jsonb_array_elements_text(lp.body -> 'stockParts') ref
      JOIN books_cutover_parts sp ON sp.id = split_part(ref, ':', 2)::uuid
      CROSS JOIN LATERAL jsonb_array_elements(sp.body -> 'lines') line
     WHERE b.tenant_id = $1::uuid
       AND NOT EXISTS (SELECT 1 FROM books_cutover_batches n WHERE n.replaces_batch_id = b.id)
       AND (line.value ->> 'quantity')::numeric > 0
  ),
  brings AS (
    SELECT k.id, k.store_id, l.erpnext_item_ref AS item, k.ts, k.depth, k.seq
      FROM k JOIN goods_receipts g ON g.posting_status_id = k.id JOIN goods_receipt_lines l ON l.receipt_id = g.id
     WHERE k.kind = 'purchase_receipt'
    UNION ALL
    SELECT k.id, k.store_id, l.erpnext_item_ref, k.ts, k.depth, k.seq
      FROM k JOIN supplier_invoices i ON i.posting_status_id = k.id AND i.basis = 'direct'
      JOIN supplier_invoice_lines l ON l.invoice_id = i.id
     WHERE k.kind = 'purchase_invoice'
    UNION ALL
    SELECT k.id, k.store_id, l.erpnext_item_ref, k.ts, k.depth, k.seq
      FROM k JOIN transfer_posting_lines l ON l.intent_id = k.id
     WHERE k.kind = 'transfer_receive'
    UNION ALL
    -- A recorded receipt whose departure is not confirmed: the departure stands for it.
    SELECT k.id, t.destination_store_id, l.erpnext_item_ref,
           rc.received_at AT TIME ZONE COALESCE(ds.timezone, 'UTC'), 0, k.seq
      FROM k
      JOIN transfer_postings d ON d.intent_id = k.id AND d.receipt_id IS NULL
      JOIN shipment_transfers t ON t.id = d.transfer_id
      JOIN shipment_transfer_receipts rc ON rc.transfer_id = d.transfer_id
      JOIN shipment_transfer_receipt_lines rl ON rl.receipt_id = rc.id
      JOIN transfer_posting_lines l ON l.intent_id = k.id AND l.transfer_line_id = rl.transfer_line_id
      JOIN stores ds ON ds.id = t.destination_store_id
     WHERE k.kind = 'transfer_dispatch'
  ),
  first AS (
    SELECT DISTINCT ON (b.store_id, b.item) b.store_id, b.item, b.id
      FROM brings b
     WHERE b.item IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM covered c WHERE c.store_id = b.store_id AND c.item = b.item)
     ORDER BY b.store_id, b.item, b.ts, b.depth, b.seq
  ),
  needs AS (
    SELECT k.id, k.kind, k.store_id, COALESCE(res.erpnext_item_ref, map.erpnext_item_ref) AS item
      FROM k
      JOIN sale_lines sl ON sl.sale_id = k.sale_id
      LEFT JOIN erpnext_posting_resolution res
        ON res.intent_id = k.id AND res.resolution_version = k.version AND res.sale_line_id = sl.id
      LEFT JOIN erpnext_item_map map
        ON map.tenant_product_id = sl.tenant_product_ref AND map.state = 'confirmed' AND map.retired_at IS NULL
     WHERE k.kind = 'sale_post' AND EXISTS (SELECT 1 FROM first)
    UNION ALL
    SELECT k.id, k.kind, k.store_id, l.erpnext_item_ref
      FROM k JOIN transfer_posting_lines l ON l.intent_id = k.id
     WHERE k.kind = 'transfer_dispatch'
    UNION ALL
    SELECT k.id, k.kind, k.store_id, l.erpnext_item_ref
      FROM k JOIN count_posting_lines l ON l.intent_id = k.id
     WHERE k.kind = 'inventory_count'
    UNION ALL
    SELECT k.id, k.kind, k.store_id, wo.erpnext_item_ref
      FROM k JOIN write_off_postings wo ON wo.intent_id = k.id
     WHERE k.kind = 'stock_write_off'
  ),
  waits AS (
    SELECT DISTINCT needs.id, needs.kind, first.id AS waits_for,
           (needs.kind = 'transfer_dispatch' AND target.kind = 'transfer_dispatch') AS departure
      FROM needs
      JOIN first ON first.store_id = needs.store_id AND first.item = needs.item AND first.id <> needs.id
      JOIN k target ON target.id = first.id
  ),
  -- A sale that the feed may hold for a reason of its own (credit, tracked selling) can wait for good. No count waits
  -- for it or its reversals.
  own_hold AS (
    SELECT s.id FROM k JOIN sales s ON s.id = k.sale_id
     WHERE s.responsibility_count > 0
        OR EXISTS (SELECT 1 FROM sale_lines h WHERE h.sale_id = s.id AND h.tracking_class IS NOT NULL)
  ),
  -- What goes out late, with the items it moves: a held sale and its refunds and voids, a held departure, a supplier
  -- return that waits for its payment, and an arrival that has no row yet.
  blockers AS (
    SELECT needs.id, needs.store_id, needs.item, k.ts
      FROM needs JOIN k ON k.id = needs.id
     WHERE needs.kind <> 'inventory_count' AND needs.id IN (SELECT id FROM waits)
       AND (k.sale_id IS NULL OR k.sale_id NOT IN (SELECT id FROM own_hold))
    UNION ALL
    SELECT r.id, r.store_id, needs.item, r.ts
      FROM needs
      JOIN k s ON s.id = needs.id
      JOIN k r ON r.sale_id = s.sale_id AND r.kind = 'reversal'
     WHERE needs.kind = 'sale_post' AND needs.id IN (SELECT id FROM waits)
       AND s.sale_id NOT IN (SELECT id FROM own_hold)
    UNION ALL
    SELECT k.id, k.store_id, l.erpnext_item_ref, k.ts
      FROM k JOIN supplier_returns sr ON sr.posting_status_id = k.id JOIN supplier_return_lines l ON l.return_id = sr.id
     WHERE k.kind = 'purchase_return' AND EXISTS (SELECT 1 FROM erpnext_posting_waits w WHERE w.intent_id = k.id)
    UNION ALL
    SELECT brings.id, brings.store_id, brings.item, brings.ts
      FROM brings JOIN k ON k.id = brings.id WHERE k.kind = 'transfer_dispatch'
  ),
  -- Each count of a branch and product, with the count of the same before it.
  counts AS (
    SELECT c.*, lag(c.id) OVER w AS previous, lag(c.ts) OVER w AS previous_ts
      FROM (SELECT DISTINCT needs.id, needs.store_id, needs.item, k.ts, k.seq
              FROM needs JOIN k ON k.id = needs.id WHERE needs.kind = 'inventory_count') c
    WINDOW w AS (PARTITION BY c.store_id, c.item ORDER BY c.ts, c.seq)
  ),
  -- A count never goes out before an earlier movement of its items that is late: ERPNext would compare it with a balance
  -- that lacks that movement. Nor before an earlier count of them. Each count waits for the one before and for what
  -- came in between. Nothing else waits for a count, so this adds no cycle.
  count_waits AS (
    SELECT counts.id, blockers.id AS waits_for
      FROM counts
      JOIN blockers ON blockers.store_id = counts.store_id AND blockers.item = counts.item AND blockers.ts <= counts.ts
       AND (counts.previous_ts IS NULL OR blockers.ts > counts.previous_ts)
     WHERE blockers.id <> counts.id
    UNION
    SELECT counts.id, counts.previous
      FROM counts
     WHERE counts.previous IS NOT NULL AND counts.previous <> counts.id
       AND (EXISTS (SELECT 1 FROM blockers) OR EXISTS (SELECT 1 FROM waits WHERE kind = 'inventory_count'))
  ),
  written AS (
    INSERT INTO erpnext_posting_waits (tenant_id, intent_id, waits_for_id)
    SELECT $1::uuid, id, waits_for FROM waits WHERE NOT departure
    UNION
    SELECT $1::uuid, id, waits_for FROM count_waits
    ON CONFLICT DO NOTHING
  )
  SELECT ARRAY(SELECT id::text FROM k ORDER BY ts, depth, incoming DESC, seq) AS ordered,
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'waits_for', waits_for)), '[]') FROM waits WHERE departure)
           AS departures,
         ARRAY(SELECT DISTINCT id::text FROM waits WHERE kind = 'sale_post') AS sales`;

interface Wait {
  readonly id: string;
  readonly waits_for: string;
}

/** Drop the waits between departures that lie on a cycle: two documents never wait for each other. */
function withoutCycles(waits: readonly Wait[]): Wait[] {
  const next = new Map<string, string[]>();
  for (const w of waits) {
    const list = next.get(w.id);
    if (list) list.push(w.waits_for);
    else next.set(w.id, [w.waits_for]);
  }
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const todo = [from];
    while (todo.length > 0) {
      const at = todo.pop()!;
      if (at === to) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      todo.push(...(next.get(at) ?? []));
    }
    return false;
  };
  return waits.filter((w) => !reaches(w.waits_for, w.id));
}

/**
 * Write the waits of the tenant's backlog and return its posting rows in the order in which they go to ERPNext. A sale
 * that now waits takes its refunds and voids with it. The caller holds the tenant's feed sequence lock.
 */
export async function prepareRelease(client: Queryable, tenantId: string): Promise<string[]> {
  const r = await client.query<{ ordered: string[]; departures: Wait[]; sales: string[] }>(RELEASE_SQL, [tenantId]);
  const { ordered, departures, sales } = r.rows[0]!;
  const kept = withoutCycles(departures);
  if (kept.length > 0) {
    await client.query(
      `INSERT INTO erpnext_posting_waits (tenant_id, intent_id, waits_for_id)
       SELECT $1::uuid, x.id, x.waits_for FROM unnest($2::uuid[], $3::uuid[]) x(id, waits_for)
       ON CONFLICT DO NOTHING`,
      [tenantId, kept.map((w) => w.id), kept.map((w) => w.waits_for)],
    );
  }
  if (sales.length > 0) {
    await client.query(
      `INSERT INTO erpnext_posting_waits (tenant_id, intent_id, waits_for_id)
       SELECT $1::uuid, r.id, s.id
         FROM erpnext_posting_status s
         JOIN erpnext_posting_status r ON r.sale_id = s.sale_id AND r.kind = 'reversal' AND r.status = 'pending'
        WHERE s.id = ANY($2::uuid[])
       ON CONFLICT DO NOTHING`,
      [tenantId, sales],
    );
  }
  return ordered;
}
