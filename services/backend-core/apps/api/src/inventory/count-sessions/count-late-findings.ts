/**
 * The late events of an approved Count Session (G6-4) - Jira RTV-37 and RTV-43: record them, and find the earlier counts
 * whose late events a new count has to know.
 */
import { lateEventsSettledBy } from '@data-pulse-2/db';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';

import { formatQuantity, parseQuantity } from '../../common/quantity/decimal-quantity';
import type { InventoryCountSales } from '../count-sales.port';
import { lastCounts, lateForApproved, lateUnrecordedForApproved } from './count-judgement';
import { lateAssessment, type CountSessionState } from './count-session.rules';
import { loadLines, loadSession, type FindingBody, type SessionRow } from './count-session.store';
import { compensationBody } from './late-compensation.service';
import { listCompensations } from './late-compensation.store';

export interface ScanOutcome {
  readonly inserted: number;
  /** The session as the scan left it (re-read), or the same row when nothing changed. */
  readonly session: SessionRow;
}

/** The states after approval: the count is written, so a movement it is wrong about needs a person. */
const AFTER_APPROVAL_STATES: readonly CountSessionState[] = ['approved', 'posting', 'confirmed', 'needs_attention'];

/** The last count of each product the approval wrote. A refused or skipped line wrote nothing, so nothing contradicts it. */
async function lastCountsOfPosted(client: PoolClient, session: SessionRow): Promise<Map<string, Date>> {
  const refused = new Set((await loadLines(client, session.id)).filter((l) => l.refusal_code !== null).map((l) => l.tenant_product_ref));
  return new Map([...(await lastCounts(client, session))].filter(([product]) => !refused.has(product)));
}

/**
 * RTV-37: after approval, find each movement that arrived after submit but belongs to the counted period (up to the
 * product's last count, not only up to the cut). The approved count is wrong about it: it was written off once by the
 * count and again by the movement. Each is recorded once per (session, effect) and the session becomes `needs_attention`.
 * Never moves stock.
 *
 * RTV-43: a late sale that was processed without a movement lowers ERPNext all the same. It is recorded once per
 * (session, sale line). While such a sale can still write its movement (not processed, or waiting for a batch) nothing is
 * recorded: the movement is found when it comes.
 *
 * Before approval nothing is recorded and no count is thrown away: `buildLine` judges every movement on each read, and
 * takes it into account or marks the line as skipped.
 *
 * A session submitted before 0164 has no submit snapshot: what the cut did not know counts as late, up to the cut.
 */
export async function scanLateEvents(
  client: PoolClient,
  sales: InventoryCountSales,
  session: SessionRow,
): Promise<ScanOutcome> {
  if (!session.cut_at || !AFTER_APPROVAL_STATES.includes(session.state)) return { inserted: 0, session };
  const { cut_at: cutAt } = session;
  const posted = await lastCountsOfPosted(client, session);
  const until = session.submit_snapshot === null ? new Map([...posted.keys()].map((p) => [p, cutAt])) : posted;
  const late: LateEvent[] = [
    ...(await lateForApproved(client, sales, session, until)).map(({ row: e }) => ({
      productId: e.tenant_product_ref,
      signedQuantity: e.quantity,
      eventType: e.event_type ?? 'unknown',
      reference: e.event_ref_id ?? e.id,
      sourceSystem: e.source_system ?? e.origin,
      externalId: e.external_id ?? e.id,
      effectId: e.id,
      saleLineId: null,
      stamp: e.stamp,
    })),
    ...(await lateUnrecordedForApproved(client, sales, { ...session, cut_at: cutAt }, until)).map((l) => ({
      productId: l.productId,
      signedQuantity: formatQuantity(-parseQuantity(l.quantity)),
      eventType: 'sale',
      reference: l.saleId,
      sourceSystem: l.sourceSystem,
      externalId: l.externalId,
      effectId: null,
      saleLineId: l.saleLineId,
      stamp: l.occurredAt,
    })),
  ];
  if (late.length === 0) return { inserted: 0, session };
  for (const e of late) await insertFinding(client, session, e);

  // G6-4: a Health finding with its availability and selling-risk assessment. A `posting` or `confirmed` session needs
  // attention too; its chunks keep their own acks.
  if (session.state !== 'needs_attention') {
    await client.query(`UPDATE count_sessions SET state = 'needs_attention', updated_at = now() WHERE id = $1`, [
      session.id,
    ]);
  }
  const reread = await loadSession(client, session.store_id, session.id, false);
  return { inserted: late.length, session: reread ?? session };
}

interface LateEvent {
  readonly productId: string;
  readonly signedQuantity: string;
  readonly eventType: string;
  readonly reference: string;
  readonly sourceSystem: string;
  readonly externalId: string;
  /** Exactly one of the two is set. */
  readonly effectId: string | null;
  readonly saleLineId: string | null;
  readonly stamp: Date;
}

async function insertFinding(client: PoolClient, session: SessionRow, e: LateEvent): Promise<void> {
  const a = lateAssessment(e.signedQuantity);
  await client.query(
    `INSERT INTO count_late_event_findings
       (id, tenant_id, store_id, session_id, tenant_product_ref, assessment, quantity, event_type, event_reference,
        source_system, external_id, effect_id, sale_line_id, oversell_risk, erp_stamp, detected_in_state)
     VALUES ($1, $2, $3, $4, $5, $6, $7::numeric(19,4), $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT DO NOTHING`,
    [
      newId(),
      session.tenant_id,
      session.store_id,
      session.id,
      e.productId,
      a.assessment,
      a.quantity,
      e.eventType,
      e.reference,
      e.sourceSystem,
      e.externalId,
      e.effectId,
      e.saleLineId,
      a.oversellRisk,
      e.stamp,
      session.state,
    ],
  );
}

/**
 * RTV-43: record what arrived late for the last count of each product, so a new count knows that ERPNext may be wrong even
 * if nobody opened the old session. An event that is late for an older count is late for the last one too, or was known to
 * it. Called after the new session's submit snapshot was taken: what arrives later makes the new count skip the product.
 */
export async function scanLastCountsOf(client: PoolClient, sales: InventoryCountSales, session: SessionRow): Promise<void> {
  const last = await client.query<{ id: string }>(
    `SELECT DISTINCT x.id FROM (
       SELECT DISTINCT ON (l.tenant_product_ref) s.id
         FROM count_sessions s JOIN count_session_lines l ON l.session_id = s.id
        WHERE s.store_id = $1 AND s.id <> $2 AND s.approved_at IS NOT NULL
          AND l.tenant_product_ref = ANY($3::uuid[]) AND l.refusal_code IS NULL
        ORDER BY l.tenant_product_ref, s.approved_at DESC, s.id DESC) x
      ORDER BY x.id`, // one lock order for two submits
    [session.store_id, session.id, session.scope_product_ids],
  );
  for (const { id } of last.rows) {
    const earlier = await loadSession(client, session.store_id, id, true);
    if (earlier) await scanLateEvents(client, sales, earlier);
  }
}

interface FindingListRow {
  id: string;
  session_id: string;
  tenant_product_ref: string;
  assessment: 'understated' | 'overstated';
  quantity: string;
  event_type: string;
  event_reference: string;
  source_system: string;
  external_id: string;
  effect_id: string | null;
  oversell_risk: boolean;
  erp_stamp: Date;
  detected_at: Date;
  detected_text: string;
  detected_in_state: CountSessionState;
}

/** One page of a session's findings with what resolved each; `rows` holds one more when there is a next page. */
export async function findingsAfter(
  client: PoolClient,
  sessionId: string,
  after: { readonly a: string; readonly b: string } | null,
  limit: number,
): Promise<{ readonly rows: readonly FindingListRow[]; readonly items: FindingBody[] }> {
  const { rows } = await client.query<FindingListRow>(
    `SELECT id, session_id, tenant_product_ref, assessment, quantity::text AS quantity, event_type, event_reference,
            source_system, external_id, effect_id, oversell_risk, erp_stamp, detected_at, detected_at::text AS detected_text,
            detected_in_state
       FROM count_late_event_findings
      WHERE session_id = $1 AND ($2::timestamptz IS NULL OR (detected_at, id) > ($2::timestamptz, $3::uuid))
      ORDER BY detected_at, id LIMIT $4`,
    [sessionId, after?.a ?? null, after?.b || null, limit + 1],
  );
  const page = rows.slice(0, limit);
  const compensations = new Map((await listCompensations(client, page.flatMap((r) => r.effect_id ?? []))).map((c) => [c.late_effect_id, c]));
  const settled = await lateEventsSettledBy(client, page.map((r) => r.id));
  const items = page.map((r) => {
    const c = r.effect_id === null ? undefined : compensations.get(r.effect_id);
    return {
      ...findingBody(r),
      compensation: c ? compensationBody(c, r.id) : null,
      settledBySessionId: c ? null : (settled.get(r.id) ?? null),
    };
  });
  return { rows, items };
}

function findingBody(r: FindingListRow): Omit<FindingBody, 'compensation' | 'settledBySessionId'> {
  return {
    id: r.id,
    sessionId: r.session_id,
    productId: r.tenant_product_ref,
    assessment: r.assessment,
    quantity: formatQuantity(parseQuantity(r.quantity)),
    linkedEvent: {
      eventType: r.event_type,
      reference: r.event_reference,
      sourceSystem: r.source_system,
      externalId: r.external_id,
      effectId: r.effect_id,
    },
    oversellRisk: r.oversell_risk,
    erpStamp: r.erp_stamp.toISOString(),
    detectedAt: r.detected_at.toISOString(),
    detectedInState: r.detected_in_state,
  };
}
