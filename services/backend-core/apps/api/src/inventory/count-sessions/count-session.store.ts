/**
 * Count Session persistence — Jira RT-1420. Raw SQL on the tenant-context
 * client (FORCE RLS: every statement sees only the caller's tenant). The
 * service owns the transaction and the rules; this file owns the SQL and the
 * wire projections (contract `CountSession`, `CountVarianceLine`,
 * `CountLateEventFinding`, `CountObservation`).
 */
import { ConflictException, NotFoundException } from '@nestjs/common';
import { hasHeldErpStock, NO_BOOK_FAULT, SITE_TIMEZONE_CHANGED, wasRefusedForSiteZone, type SwitchDifference } from '@data-pulse-2/db';
import { newId } from '@data-pulse-2/shared';
import type { PoolClient } from 'pg';

import { formatQuantity, parseQuantity } from '../../common/quantity/decimal-quantity';
import type { InventoryCountSales } from '../count-sales.port';
import { judgeProduct, lastCounts, lateForApproved, productsWithLateUnrecordedSales } from './count-judgement';
import type { CountJudgement, CountWindow } from './count-order';
import { erpChangeOf, NOTHING_OWED, readOwedToErp, type CountErpChange, type OwedToErp, type SwitchDifferences } from './count-repair';
import {
  COUNT_VARIANCE_FLAGS,
  SKIPPED_REFUSAL,
  raisesErpStock,
  lineQuantities,
  lateAssessment,
  refusalFor,
  sumQuantities,
  type CountRefusalCode,
  type CountSessionState,
  type CountVarianceFlag,
  type PositionQuantity,
} from './count-session.rules';

export interface SessionRow {
  id: string;
  tenant_id: string;
  store_id: string;
  state: CountSessionState;
  scope_product_ids: string[];
  note: string | null;
  opened_by: string;
  opened_at: Date;
  cut_at: Date | null;
  /** RT-1634: the cut's `pg_current_snapshot()` as text; null for a session cut before 0146. */
  cut_snapshot: string | null;
  cut_watermark: string | null;
  cut_taken_by: string | null;
  submitted_by: string | null;
  submitted_at: Date | null;
  /** RTV-37: `pg_current_snapshot()` at submit, as text; null while not submitted, or submitted before 0164. */
  submit_snapshot: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  approval_policy: 'strict_separation' | 'small_merchant_exception' | null;
  self_approved: boolean | null;
  cancelled_by: string | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  updated_at: Date;
}

export interface LineRow {
  session_id: string;
  tenant_product_ref: string;
  stocking_unit: string | null;
  expected_total: string | null;
  line_version: number;
  reset_after_seq: string;
  acknowledged_by: string | null;
  acknowledged_at: Date | null;
  acknowledgement_note: string | null;
  acknowledged_version: number | null;
  refusal_code: CountRefusalCode | null;
  stock_count_id: string | null;
  correction_effect_ids: string[] | null;
}

export interface CountSessionBody {
  readonly id: string;
  readonly storeId: string;
  readonly state: CountSessionState;
  readonly scope: { readonly kind: 'products'; readonly productIds: string[] };
  readonly note: string | null;
  readonly cut: {
    readonly watermark: string;
    readonly cutAt: string;
    readonly takenBy: string;
  } | null;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly counterIds: string[];
  readonly submittedBy: string | null;
  readonly submittedAt: string | null;
  readonly approval: {
    readonly approvedBy: string;
    readonly approvedAt: string;
    readonly policy: 'strict_separation' | 'small_merchant_exception';
    readonly selfApproved: boolean;
  } | null;
  readonly cancellation: {
    readonly cancelledBy: string;
    readonly cancelledAt: string;
    readonly reason: string;
  } | null;
  readonly lateEventFindingCount: number;
  /** RTV-70: why ERPNext's side refused the count, when the person must do something first; absent otherwise. */
  readonly postingRefusal?: { readonly code: typeof SITE_TIMEZONE_CHANGED };
  readonly updatedAt: string;
}

export interface ObservationBody {
  readonly productId: string;
  readonly locationId: string;
  readonly inventoryStatus: string;
  readonly countedQuantity: string;
  readonly stockingUnit: string;
  readonly countedBy: string;
  readonly countedAt: string;
}

export interface VarianceLineBody {
  readonly productId: string;
  readonly lineVersion: string;
  readonly stockingUnit: string;
  readonly expectedQuantity: string;
  readonly countedQuantity: string;
  readonly varianceQuantity: string;
  readonly flags: CountVarianceFlag[];
  readonly acknowledgementRequired: boolean;
  readonly acknowledgement: {
    readonly acknowledgedBy: string;
    readonly acknowledgedAt: string;
    readonly note: string | null;
  } | null;
  readonly refusal: { readonly code: CountRefusalCode; readonly message: string } | null;
  /** RTV-41: what approving the line changes in ERPNext; null when nothing is sent, and after approval. */
  readonly erpChange: CountErpChange | null;
  readonly observations: Array<{
    locationId: string;
    inventoryStatus: string;
    countedQuantity: string;
  }>;
}

/** RT-1424: the compensation that resolved a finding (the wire shape of `CountLateEventCompensation`). */
export interface FindingCompensation {
  readonly id: string;
  readonly sessionId: string;
  readonly findingId: string;
  readonly lateEffectId: string;
  readonly countEffectId: string;
  readonly compensationEffectId: string;
  readonly quantity: string;
  readonly absorbingDocument: { readonly doctype: string; readonly name: string } | null;
  readonly integrationState: 'erp_absorbed';
  readonly reason: string;
  readonly approvedBy: string;
  readonly createdAt: string;
}

export interface FindingBody {
  readonly id: string;
  readonly sessionId: string;
  readonly productId: string;
  readonly assessment: 'understated' | 'overstated';
  readonly quantity: string;
  readonly linkedEvent: {
    readonly eventType: string;
    readonly reference: string;
    readonly sourceSystem: string;
    readonly externalId: string;
    readonly effectId: string | null;
  };
  readonly oversellRisk: boolean;
  readonly erpStamp: string;
  /** RT-1424: the compensation that resolved the finding; null until resolved (set by the service). */
  readonly compensation: FindingCompensation | null;
  readonly detectedAt: string;
  readonly detectedInState: CountSessionState;
}

/**
 * Dark by default: until the tenant is switched on, every Count Session operation is the non-disclosing 404.
 * RT-1423: the SHARED settings lock conflicts with the exclusive one `setCountSessionsSetting` holds, so an
 * operation that read the switch ON cannot commit after a concurrent switch-off has counted the open sessions.
 */
export async function assertCountSessionsEnabled(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock_shared(hashtextextended('tenant_inventory_settings:' || $1::text, 0))`,
    [tenantId],
  );
  const r = await client.query<{ on: boolean }>(
    `SELECT count_sessions_enabled AS on FROM tenant_inventory_settings WHERE tenant_id = $1`,
    [tenantId],
  );
  if (r.rows[0]?.on !== true) throw new NotFoundException('Not Found');
}

const SESSION_COLUMNS = `id, tenant_id, store_id, state, scope_product_ids, note, opened_by, opened_at, cut_at,
  cut_snapshot::text AS cut_snapshot, cut_watermark, cut_taken_by, submitted_by, submitted_at, submit_snapshot::text AS submit_snapshot, approved_by, approved_at, approval_policy, self_approved,
  cancelled_by, cancelled_at, cancel_reason, updated_at`;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export async function loadSession(
  client: PoolClient,
  storeId: string,
  sessionId: string,
  lock: boolean,
): Promise<SessionRow | undefined> {
  const r = await client.query<SessionRow>(
    `SELECT ${SESSION_COLUMNS} FROM count_sessions WHERE id = $1 AND store_id = $2${lock ? ' FOR UPDATE' : ''}`,
    [sessionId, storeId],
  );
  return r.rows[0];
}

export async function loadLines(client: PoolClient, sessionId: string): Promise<LineRow[]> {
  const r = await client.query<LineRow>(
    `SELECT session_id, tenant_product_ref, stocking_unit, expected_total::text AS expected_total, line_version,
            reset_after_seq::text AS reset_after_seq, acknowledged_by, acknowledged_at, acknowledgement_note,
            acknowledged_version, refusal_code, stock_count_id, correction_effect_ids
       FROM count_session_lines WHERE session_id = $1 ORDER BY tenant_product_ref`,
    [sessionId],
  );
  return r.rows;
}

export async function sessionBody(client: PoolClient, row: SessionRow): Promise<CountSessionBody> {
  const counters = await client.query<{ counted_by: string }>(
    `SELECT DISTINCT counted_by FROM count_observations WHERE session_id = $1 ORDER BY counted_by`,
    [row.id],
  );
  const findings = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM count_late_event_findings WHERE session_id = $1`,
    [row.id],
  );
  const zoneRefused = row.state === 'needs_attention' && (await wasRefusedForSiteZone(client, row.id));
  return {
    id: row.id,
    storeId: row.store_id,
    state: row.state,
    scope: { kind: 'products', productIds: row.scope_product_ids },
    note: row.note,
    cut:
      row.cut_at && row.cut_watermark && row.cut_taken_by
        ? {
            watermark: row.cut_watermark,
            cutAt: row.cut_at.toISOString(),
            takenBy: row.cut_taken_by,
          }
        : null,
    openedBy: row.opened_by,
    openedAt: row.opened_at.toISOString(),
    counterIds: counters.rows.map((c) => c.counted_by),
    submittedBy: row.submitted_by,
    submittedAt: iso(row.submitted_at),
    approval:
      row.approved_by && row.approved_at && row.approval_policy && row.self_approved !== null
        ? {
            approvedBy: row.approved_by,
            approvedAt: row.approved_at.toISOString(),
            policy: row.approval_policy,
            selfApproved: row.self_approved,
          }
        : null,
    cancellation:
      row.cancelled_by && row.cancelled_at && row.cancel_reason
        ? {
            cancelledBy: row.cancelled_by,
            cancelledAt: row.cancelled_at.toISOString(),
            reason: row.cancel_reason,
          }
        : null,
    lateEventFindingCount: Number(findings.rows[0]?.n ?? '0'),
    ...(zoneRefused ? { postingRefusal: { code: SITE_TIMEZONE_CHANGED } } : {}),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function counterIds(client: PoolClient, sessionId: string): Promise<string[]> {
  const r = await client.query<{ counted_by: string }>(
    `SELECT DISTINCT counted_by FROM count_observations WHERE session_id = $1`,
    [sessionId],
  );
  return r.rows.map((x) => x.counted_by);
}

// ---- Effective observations and expected positions -------------------------

interface EffectiveObservation extends PositionQuantity {
  readonly stockingUnit: string;
  readonly countedBy: string;
  readonly countedAt: Date;
}

/** The latest observation of each position after the line's last reset. RTV-37: one saved before the cut never counts. */
async function effectiveObservations(
  client: PoolClient,
  session: SessionRow,
  productId: string,
  resetAfterSeq: string,
): Promise<EffectiveObservation[]> {
  const r = await client.query<{
    location_id: string;
    inventory_status: string;
    counted_quantity: string;
    stocking_unit: string;
    counted_by: string;
    counted_at: Date;
  }>(
    `SELECT DISTINCT ON (location_id, inventory_status)
            location_id, inventory_status, counted_quantity::text AS counted_quantity, stocking_unit, counted_by, counted_at
       FROM count_observations
      WHERE session_id = $1 AND tenant_product_ref = $2 AND seq > $3::bigint AND ($4::timestamptz IS NULL OR counted_at > $4::timestamptz)
      ORDER BY location_id, inventory_status, seq DESC`,
    // A session approved before RTV-37 may hold counts made before its cut; it keeps showing what was approved.
    [session.id, productId, resetAfterSeq, session.approved_at === null ? (session.cut_at ?? 'infinity') : null],
  );
  return r.rows.map((o) => ({
    locationId: o.location_id,
    inventoryStatus: o.inventory_status,
    quantity: o.counted_quantity,
    stockingUnit: o.stocking_unit,
    countedBy: o.counted_by,
    countedAt: o.counted_at,
  }));
}

async function expectedPositions(
  client: PoolClient,
  sessionId: string,
  productId: string,
): Promise<PositionQuantity[]> {
  const r = await client.query<{
    location_id: string;
    inventory_status: string;
    expected_quantity: string;
  }>(
    `SELECT location_id, inventory_status, expected_quantity::text AS expected_quantity
       FROM count_session_expected WHERE session_id = $1 AND tenant_product_ref = $2`,
    [sessionId, productId],
  );
  return r.rows.map((e) => ({
    locationId: e.location_id,
    inventoryStatus: e.inventory_status,
    quantity: e.expected_quantity,
  }));
}

// ---- Review lines ------------------------------------------------------------

const REFUSAL_MESSAGES: Readonly<Record<CountRefusalCode, string>> = {
  count_up_without_valuation_history:
    "The count would raise ERPNext's stock of an item with no stock or valuation history; it cannot post.",
  count_line_unmapped: 'The product is not mapped to an ERP item; it cannot post.',
  count_line_uom_mismatch:
    "ERPNext keeps the product in a unit that does not match its stocking unit; it cannot post. Match the two in the connector's unit list, then compare stock with ERPNext again.",
  count_line_movement_unclear:
    'Stock of the product moved while it was being counted and the order is not certain; count it again. If it is skipped again, start a new count for this product once its waiting sales are processed.',
};

/** The other cause of `count_line_uom_mismatch`: the counters used different units (RTV-108). */
const COUNTED_IN_ANOTHER_UNIT = 'The product was counted in a unit that differs from its stocking unit; it cannot post.';

function refusalBody(code: CountRefusalCode | null, countedInAnotherUnit: boolean): { code: CountRefusalCode; message: string } | null {
  if (code === null) return null;
  const ownUnits = code === 'count_line_uom_mismatch' && countedInAnotherUnit;
  return { code, message: ownUnits ? COUNTED_IN_ANOTHER_UNIT : REFUSAL_MESSAGES[code] };
}

/** Flags the existing reconciliation and integration data already know for a product of the store. */
async function externalFlags(
  client: PoolClient,
  storeId: string,
  productId: string,
): Promise<Set<CountVarianceFlag>> {
  const flags = new Set<CountVarianceFlag>();
  const recon = await client.query<{ mismatch_class: string; no_book_fault: boolean }>(
    `SELECT res.mismatch_class, ${NO_BOOK_FAULT} AS no_book_fault
       FROM erpnext_reconciliation_result res
      WHERE res.source_ref_id = $2 AND res.result_state = 'open'
        AND res.run_id = (SELECT r.id FROM erpnext_reconciliation_run r
                           WHERE r.store_id = $1 AND r.kind = 'stock' AND r.status = 'completed'
                           ORDER BY r.finished_at DESC NULLS LAST, r.id DESC LIMIT 1)`,
    [storeId, productId],
  );
  for (const { mismatch_class: c, no_book_fault: noBookFault } of recon.rows) {
    // The old difference from the switch is on most lines of a first count; as a flag it would hide a real fault (RTV-40).
    if (c === 'quantity_divergence' && !noBookFault) flags.add('divergence');
    if (c === 'erp_snapshot_stale') flags.add('stale_snapshot');
    if (c === 'expected_pending_erp' || c === 'expected_pending_retail') flags.add('pending');
    if (c === 'unmapped_item') flags.add('unmapped');
    if (c === 'uom_mismatch') flags.add('uom_mismatch');
  }
  const pending = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM stock_movements m
       JOIN inventory_effect_integration ei ON ei.effect_id = m.id
      WHERE m.store_id = $1 AND m.tenant_product_ref = $2
        AND ei.state IN ('not_posted', 'pending', 'rejected', 'reconciliation_required')`,
    [storeId, productId],
  );
  if (Number(pending.rows[0]?.n ?? '0') > 0) flags.add('pending');
  const mapped = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM erpnext_item_map WHERE tenant_product_id = $1 AND state = 'confirmed'`,
    [productId],
  );
  if (Number(mapped.rows[0]?.n ?? '0') === 0) flags.add('unmapped');
  return flags;
}

/** ERP has seen stock for the product at the store: some effect is confirmed or ERP-external, or ERPNext reported a balance. */
async function hasValuationHistory(
  client: PoolClient,
  storeId: string,
  productId: string,
): Promise<boolean> {
  const r = await client.query<{ n: string }>(
    `SELECT count(*)::text AS n
       FROM stock_movements m
       JOIN inventory_effect_integration ei ON ei.effect_id = m.id
      WHERE m.store_id = $1 AND m.tenant_product_ref = $2 AND ei.state IN ('confirmed', 'external')`,
    [storeId, productId],
  );
  return Number(r.rows[0]?.n ?? '0') > 0 || (await hasHeldErpStock(client, storeId, productId));
}

export interface BuiltLine {
  readonly body: VarianceLineBody;
  readonly row: LineRow;
  readonly observed: EffectiveObservation[];
  /** Frozen at the cut, plus the sales made before the count (RTV-37). */
  readonly expected: PositionQuantity[];
  /** What the ERP document must carry: the counted quantity as of the cut (`CountJudgement.erpAfterCut`). */
  readonly erpCountedQuantity: string;
  /** RTV-37: stock moved during the count and the order is not certain, whatever other refusal the line shows. */
  readonly movementUnclear: boolean;
  /** RTV-32: what ERPNext misses for the product, and this line settles; nothing once approved (it is linked then). */
  readonly owed: OwedToErp;
}

/** The first and last count in use of a product, or null when it has none. */
function windowOf(observed: readonly EffectiveObservation[]): CountWindow | null {
  if (observed.length === 0) return null;
  const times = observed.map((o) => o.countedAt.getTime());
  return { firstCountAt: new Date(Math.min(...times)), lastCountAt: new Date(Math.max(...times)) };
}

const NOTHING_MOVED: CountJudgement = { unclear: false, included: [], erpAfterCut: 0n };

/** Add the sales made before the count to the quantity frozen at the cut, position by position. */
function withIncluded(frozen: readonly PositionQuantity[], judged: CountJudgement): PositionQuantity[] {
  const byPosition = new Map(frozen.map((p) => [`${p.locationId}|${p.inventoryStatus}`, { ...p }]));
  for (const m of judged.included) {
    const key = `${m.locationId}|${m.inventoryStatus}`;
    const at = byPosition.get(key) ?? { locationId: m.locationId, inventoryStatus: m.inventoryStatus, quantity: '0' };
    byPosition.set(key, { ...at, quantity: formatQuantity(parseQuantity(at.quantity) + m.quantity) });
  }
  return [...byPosition.values()];
}

/** What ERPNext still misses for the line's product, whether the line may post, and what posting it changes there. */
async function judgeRefusal(
  client: PoolClient,
  session: SessionRow,
  row: LineRow,
  line: {
    flags: readonly CountVarianceFlag[];
    varianceQuantity: string;
    movementUnclear: boolean;
    switchDifference: SwitchDifference | null;
  },
): Promise<{ owed: OwedToErp; refusalCode: CountRefusalCode | null; erpChange: CountErpChange | null }> {
  const { approved_at: approvedAt, cut_at: cutAt, store_id: storeId } = session;
  const productId = row.tenant_product_ref;
  // Once approved, the stored verdict stands: the hand movements it was judged with are linked to the work item by then.
  if (approvedAt !== null) return { owed: NOTHING_OWED, refusalCode: row.refusal_code, erpChange: null };
  const owed = cutAt
    ? await readOwedToErp(client, { ...session, cut_at: cutAt }, productId, line.switchDifference)
    : NOTHING_OWED;
  const change = {
    varianceQuantity: line.varianceQuantity,
    erpIncrease: sumQuantities(
      [line.varianceQuantity, owed.handQuantity, owed.switchDifference?.quantity ?? '0'],
      'erpIncrease',
    ),
  };
  const refusalCode = refusalFor({
    flags: line.flags,
    ...change,
    hasValuationHistory: !raisesErpStock(change) || (await hasValuationHistory(client, storeId, productId)),
    movementUnclear: line.movementUnclear,
  });
  return { owed, refusalCode, erpChange: cutAt && refusalCode === null ? erpChangeOf(change, owed) : null };
}

export async function buildLine(
  client: PoolClient,
  sales: InventoryCountSales,
  session: SessionRow,
  row: LineRow,
  /** `switchDifferencesOf` (RTV-40). The submit, which stores no verdict that depends on them, leaves them out. */
  switchDifferences: SwitchDifferences = new Map(),
): Promise<BuiltLine> {
  const productId = row.tenant_product_ref;
  const observed = await effectiveObservations(client, session, productId, row.reset_after_seq);
  const window = windowOf(observed);
  const { cut_at: cutAt } = session;
  const approvedBefore0164 = session.approved_at !== null && session.submit_snapshot === null;
  const judged =
    window && cutAt && !approvedBefore0164
      ? await judgeProduct(client, sales, { ...session, cut_at: cutAt }, productId, window)
      : NOTHING_MOVED;
  const expected = withIncluded(await expectedPositions(client, session.id, productId), judged);
  const q = lineQuantities(
    sumQuantities(expected.map((e) => e.quantity), 'expectedQuantity'),
    observed.map((o) => o.quantity),
  );
  const flags = await externalFlags(client, session.store_id, productId);
  const unit = row.stocking_unit ?? observed[0]?.stockingUnit ?? '';
  const countedInAnotherUnit = observed.some((o) => o.stockingUnit !== unit);
  if (countedInAnotherUnit) flags.add('uom_mismatch');
  const ordered = COUNT_VARIANCE_FLAGS.filter((f) => flags.has(f));
  // Once approved, the stored verdict stands: a till's clock report changes, the approved line does not.
  const movementUnclear = row.refusal_code === SKIPPED_REFUSAL || (session.approved_at === null && judged.unclear);
  const { owed, refusalCode, erpChange } = await judgeRefusal(client, session, row, {
    flags: ordered,
    varianceQuantity: q.varianceQuantity,
    movementUnclear,
    switchDifference: switchDifferences.get(productId) ?? null,
  });
  const acknowledgementRequired = ordered.some(
    (f) => f === 'divergence' || f === 'stale_snapshot' || f === 'pending',
  );
  const acknowledged =
    row.acknowledged_by && row.acknowledged_at && row.acknowledged_version === row.line_version;
  return {
    row,
    observed,
    expected,
    movementUnclear,
    owed,
    erpCountedQuantity: formatQuantity(parseQuantity(q.countedTotal) - judged.erpAfterCut),
    body: {
      productId,
      lineVersion: String(row.line_version),
      stockingUnit: unit,
      expectedQuantity: q.expectedTotal,
      countedQuantity: q.countedTotal,
      varianceQuantity: q.varianceQuantity,
      flags: ordered,
      acknowledgementRequired,
      acknowledgement: acknowledged
        ? {
            acknowledgedBy: row.acknowledged_by!,
            acknowledgedAt: row.acknowledged_at!.toISOString(),
            note: row.acknowledgement_note,
          }
        : null,
      refusal: refusalBody(refusalCode, countedInAnotherUnit),
      erpChange,
      observations: observed.map((o) => ({
        locationId: o.locationId,
        inventoryStatus: o.inventoryStatus,
        countedQuantity: o.quantity,
      })),
    },
  };
}

// ---- Late pre-cut events (G6-4) ----------------------------------------------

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
 * Keep a skip once it was seen, until a recount clears it. Only the till's latest clock report is stored, so the next
 * report (a corrected clock, or none) can hide what made the product uncertain, and the approval would then count it.
 */
export async function keepSkips(client: PoolClient, session: SessionRow, products: readonly string[]): Promise<void> {
  if (session.state !== 'submitted' || products.length === 0) return;
  await client.query(
    `UPDATE count_session_lines SET refusal_code = $3, updated_at = now()
      WHERE session_id = $1 AND tenant_product_ref = ANY($2::uuid[]) AND refusal_code IS DISTINCT FROM $3`,
    [session.id, products, SKIPPED_REFUSAL],
  );
}

/** The session's lines for review and approval, with a sale that arrived since submit and wrote no movement taken in. */
export async function loadReviewLines(client: PoolClient, sales: InventoryCountSales, session: SessionRow): Promise<LineRow[]> {
  const [lines, late] = [await loadLines(client, session.id), await productsWithLateUnrecordedSales(client, sales, session)];
  await keepSkips(client, session, [...late]);
  return lines.map((l) => (late.has(l.tenant_product_ref) ? { ...l, refusal_code: SKIPPED_REFUSAL } : l));
}

/**
 * RTV-37: after approval, find each movement that arrived after submit but belongs to the counted period (up to the
 * product's last count, not only up to the cut). The approved count is wrong about it: it was written off once by the
 * count and again by the movement. Each is recorded once per (session, effect) and the session becomes `needs_attention`.
 * Never moves stock.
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
  const found = await lateForApproved(client, sales, session, until);
  if (found.length === 0) return { inserted: 0, session };

  for (const { row: e } of found) {
    const a = lateAssessment(e.quantity);
    await client.query(
      `INSERT INTO count_late_event_findings
         (id, tenant_id, store_id, session_id, tenant_product_ref, assessment, quantity, event_type, event_reference,
          source_system, external_id, effect_id, oversell_risk, erp_stamp, detected_in_state)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric(19,4), $8, $9, $10, $11, $12, $13, $14, $15)
       ON CONFLICT (session_id, effect_id) DO NOTHING`,
      [
        newId(),
        session.tenant_id,
        session.store_id,
        session.id,
        e.tenant_product_ref,
        a.assessment,
        a.quantity,
        e.event_type ?? 'unknown',
        e.event_ref_id ?? e.id,
        e.source_system ?? e.origin,
        e.external_id ?? e.id,
        e.id,
        a.oversellRisk,
        e.stamp,
        session.state,
      ],
    );
  }

  // G6-4: a Health finding with its availability and selling-risk assessment. A `posting` or `confirmed` session needs
  // attention too; its chunks keep their own acks.
  if (session.state !== 'needs_attention') {
    await client.query(`UPDATE count_sessions SET state = 'needs_attention', updated_at = now() WHERE id = $1`, [
      session.id,
    ]);
  }
  const reread = await loadSession(client, session.store_id, session.id, false);
  return { inserted: found.length, session: reread ?? session };
}

export function findingBody(r: {
  id: string;
  session_id: string;
  tenant_product_ref: string;
  assessment: 'understated' | 'overstated';
  quantity: string;
  event_type: string;
  event_reference: string;
  source_system: string;
  external_id: string;
  effect_id: string;
  oversell_risk: boolean;
  erp_stamp: Date;
  detected_at: Date;
  detected_in_state: CountSessionState;
}): FindingBody {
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
    compensation: null,
    detectedAt: r.detected_at.toISOString(),
    detectedInState: r.detected_in_state,
  };
}

export function scopeConflict(): ConflictException {
  return new ConflictException({
    code: 'count_scope_in_use',
    message: 'A product is already in the scope of another live Count Session of this store.',
  });
}
