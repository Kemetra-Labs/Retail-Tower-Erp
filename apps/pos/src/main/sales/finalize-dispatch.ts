/**
 * T094b — `payment.settled` → `FinalizeInput` dispatch-projection.
 *
 * The AD-2 worker (T090, `finalize-listener.ts`) scans `audit_events` for
 * `payment.settled` rows with no matching `sales` row and hands the dispatch
 * closure one `handoff_action_id` per match. This module turns that id into
 * the full `FinalizeInput` the atomic finalize transaction (T091) consumes,
 * by reading back the durable state that 006 settlement left behind.
 *
 * Read sources (all durable — the worker runs session-independently during
 * boot recovery per T112, so NOTHING may come from a live session):
 *
 *   1. `audit_events` (action_category='payment.settled') — payload carries
 *      cart_id, payment_attempt_id, settled_at, attribution_operator_id,
 *      selling_operator_display_name (persisted at confirm-time, Step 0), and
 *      the tender_lines breakdown.
 *   2. `payment_attempts` — envelope_subtotal_minor + tenant/branch/terminal
 *      + operator_session_id.
 *   3. `payment_tender_lines` (applied) — tender summary + cash change due.
 *   4. `terminal_assignment` — terminal_label + the receipt-header fields, which
 *      the store's saved receipt details override (RTV-166, `receiptHeader`).
 *   5. `carts.handoff_envelope_json` — the frozen `LineSnapshot[]` for
 *      byte-stable reprints (FR-015/FR-016).
 *   6. RT-856 — `audit_events` (`cart.discount.manager_authorized`) — the
 *      attribution of each manual line discount, frozen onto its line
 *      (`freeze-line-discounts.ts`).
 *
 * `subtotal_minor` is the attempt's `envelope_subtotal_minor`: the amount the
 * payment covered, which is the NET since RT-854 (doc 28 §3.3). The name says
 * "subtotal"; the value is Σ gross − Σ line discount, before tax.
 *
 * `total_tax_minor` is hardcoded to 0 for 008 v1 (Egyptian VAT is a §A5
 * production-readiness item — see coordination.md §"Slice 1 closeout gap").
 *
 * Failure modes are explicit refusals (never thrown) so the worker can log
 * and skip a malformed/incomplete settlement without crashing the tick.
 */

import type { SaleLineSnapshot } from './freeze-line-discounts.js';
import { DEFAULT_FRESHNESS } from '../pricing/wire.js';
import type { SalePricingContext } from '../../shared/sales/sale-line-pricing.js';
import type { DatabaseHandle } from '../db/client.js';
import { createDetailsCache } from '../receipt-details/details-cache.js';
import type {
  DiscountPlaceholderSnapshot,
  LineSnapshot,
} from '../../shared/cart/handoff-envelope.js';
import type { ExternalMethod } from '../../shared/payments/types.js';
import type { SalesTenderType } from '../../shared/sales/types.js';
import type { FinalizeInput, FinalizeTenderLineSummary } from './finalize-transaction.js';
import { freezeLinePromotions } from '../offers/freeze-line-promotions.js';
import { promotionTotalMinor, type PromotionFact } from '../../shared/offers/types.js';
import {
  freezeLineDiscounts,
  type FreezeLineDiscountsResult,
  type FreezeRefusalReason,
} from './freeze-line-discounts.js';

// ── Narrow better-sqlite3 surfaces (sql.js-compatible at test time) ─────────

interface PrepareGet<Row> {
  get(...params: unknown[]): Row | undefined;
}

interface PrepareAll<Row> {
  all(...params: unknown[]): Row[];
}

// ── Refusal reasons (dispatch-internal; distinct from the finalize txn's) ───

export type DispatchRefusalReason =
  | 'settled_event_not_found'
  | 'attempt_not_found'
  | 'terminal_assignment_not_found'
  | 'cart_envelope_not_found'
  | 'malformed_settled_payload'
  // RT-856: a discount the dispatch cannot attribute, or a total that disagrees.
  | FreezeRefusalReason
  // RT-1339: an automatic-offer fact the dispatch cannot fit onto the sale's lines.
  | 'promotion_mismatch';

export type BuildFinalizeInputResult =
  | { kind: 'ok'; input: FinalizeInput }
  | { kind: 'refused'; reason: DispatchRefusalReason };

export interface BuildFinalizeInputDeps {
  db: DatabaseHandle;
  handoff_action_id: string;
}

// ── Read-shape projections ───────────────────────────────────────────────────

interface AuditPayloadRow {
  payload: string | null;
}

interface SettledPayload {
  payment_attempt_id?: unknown;
  cart_id?: unknown;
  settled_at?: unknown;
  attribution_operator_id?: unknown;
  selling_operator_display_name?: unknown;
}

interface AttemptRow {
  tenant_id: string;
  branch_id: string;
  terminal_id: string;
  operator_session_id: string;
  envelope_subtotal_minor: number;
}

interface TenderLineRow {
  tender_line_id: string;
  apply_order: number;
  tender_type: string;
  amount_applied_minor: number;
  change_due_minor: number | null;
  external_reference: string | null;
  external_method: ExternalMethod | null;
  voucher_authority_redemption_id: string | null;
}

interface TerminalAssignmentRow {
  terminal_label: string;
  tenant_id: string;
  branch_id: string;
  branch_name: string | null;
  branch_address: string | null;
  tenant_tax_registration_id: string | null;
}

interface CartEnvelopeRow {
  state: string;
  handoff_envelope_json: string | null;
}

/**
 * The envelope JSON of a cart that may become a sale (§A4 review): only a
 * still-handed-off cart. A cancelled cart is never finalized, even if an
 * attempt for it settled.
 */
function finalizableEnvelopeJson(row: CartEnvelopeRow | undefined): string | null {
  return row?.state === 'frozen_handed_off' ? row.handoff_envelope_json : null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object';
}

/** The frozen envelope's lines and placeholders (absent placeholders on an old envelope → none). */
function readEnvelope(json: string): {
  lines: readonly LineSnapshot[];
  placeholders: readonly DiscountPlaceholderSnapshot[];
  promotions: readonly PromotionFact[];
} | null {
  let envelope: unknown;
  try {
    envelope = JSON.parse(json);
    /* c8 ignore start — stored envelopes are always valid JSON from
       JSON.stringify at handoff; the parse-throw arm is defence-in-depth. */
  } catch {
    return null;
  }
  /* c8 ignore stop */
  if (!isObject(envelope) || !Array.isArray(envelope.lines)) return null;
  const placeholders = envelope.discount_placeholders;
  return {
    lines: envelope.lines as LineSnapshot[],
    placeholders: Array.isArray(placeholders)
      ? (placeholders as DiscountPlaceholderSnapshot[])
      : [],
    // RT-1339: absent on an envelope without offers, and on one frozen before them.
    promotions: Array.isArray(envelope.promotions) ? (envelope.promotions as PromotionFact[]) : [],
  };
}

type SaleLinesResult =
  | FreezeLineDiscountsResult
  | ReturnType<typeof freezeLinePromotions>
  | { kind: 'refused'; reason: 'cart_envelope_not_found' };

/**
 * Steps 5 and 6: the still-handed-off cart's frozen lines, and RT-856 — each
 * manual line discount frozen onto its line (doc 28 §3.3).
 */
function saleLines(db: DatabaseHandle, cart_id: string, attempt: AttemptRow): SaleLinesResult {
  const cartStmt = db.prepare(
    `SELECT state, handoff_envelope_json FROM carts WHERE cart_id = ?`,
  ) as PrepareGet<CartEnvelopeRow>;
  const envelopeJson = finalizableEnvelopeJson(cartStmt.get(cart_id));
  const envelope = envelopeJson === null ? null : readEnvelope(envelopeJson);
  if (envelope === null) return { kind: 'refused', reason: 'cart_envelope_not_found' };
  const promoTotal = promotionTotalMinor(envelope.promotions);
  // The manual-discount check is Σ gross − Σ manual; the offers' share is part of that gap.
  const manual = freezeLineDiscounts(db, {
    tenant_id: attempt.tenant_id,
    branch_id: attempt.branch_id,
    cart_id,
    lines: envelope.lines,
    placeholders: envelope.placeholders,
    amount_due_minor: attempt.envelope_subtotal_minor + promoTotal,
  });
  if (manual.kind !== 'ok') return manual;
  // RT-1339: the offers frozen at handoff, each split onto its own quantity-1 reward lines.
  return freezeLinePromotions(manual.lines, envelope.promotions, attempt.envelope_subtotal_minor);
}

/** The non-NULL columns of `fields`: a SQL NULL is an absent key, never `null`. */
function presentColumns<T extends object>(fields: T): { [K in keyof T]?: NonNullable<T[K]> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)) as {
    [K in keyof T]?: NonNullable<T[K]>;
  };
}

function toTenderSummary(row: TenderLineRow): FinalizeTenderLineSummary {
  return {
    tender_type: row.tender_type as SalesTenderType,
    amount_applied_minor: row.amount_applied_minor,
    tender_line_id: row.tender_line_id,
    apply_order: row.apply_order,
    ...presentColumns({
      change_due_minor: row.change_due_minor,
      external_reference: row.external_reference,
      external_method: row.external_method,
      voucher_authority_redemption_id: row.voucher_authority_redemption_id,
    }),
  };
}

type ReceiptHeader = Pick<
  FinalizeInput,
  'branch_name' | 'branch_address' | 'tenant_tax_registration_id'
>;

/**
 * RTV-166 — what a new sale prints: the store's details as last read from the
 * server, else the values typed at pairing. The set is taken whole from one
 * source, and null (the sale is refused) only when neither has all three.
 */
function receiptHeader(
  db: DatabaseHandle,
  assignment: TerminalAssignmentRow,
): ReceiptHeader | null {
  const cached = createDetailsCache(db).read({
    tenantId: assignment.tenant_id,
    branchId: assignment.branch_id,
  });
  if (cached !== null) {
    return {
      branch_name: cached.details.branchName,
      branch_address: cached.details.branchAddress,
      tenant_tax_registration_id: cached.details.taxRegistrationId,
    };
  }
  const { branch_name, branch_address, tenant_tax_registration_id } = assignment;
  if (branch_name === null || branch_address === null || tenant_tax_registration_id === null) {
    return null;
  }
  return { branch_name, branch_address, tenant_tax_registration_id };
}

/**
 * Step 3: the attempt's applied tender lines and the cash change due. RT-362:
 * each line carries its identity; the id breaks an `apply_order` tie so a
 * re-dispatch reads the lines in the same order.
 */
function appliedTenders(
  db: DatabaseHandle,
  payment_attempt_id: string,
): Pick<FinalizeInput, 'tender_lines_summary' | 'total_change_due_minor'> {
  const tenderStmt = db.prepare(
    `SELECT tender_line_id, apply_order, tender_type, amount_applied_minor, change_due_minor,
            external_reference, external_method, voucher_authority_redemption_id
       FROM payment_tender_lines
      WHERE payment_attempt_id = ? AND state = 'applied'
      ORDER BY apply_order ASC, tender_line_id ASC`,
  ) as PrepareAll<TenderLineRow>;
  const tenderRows = tenderStmt.all(payment_attempt_id);
  return {
    tender_lines_summary: tenderRows.map(toTenderSummary),
    total_change_due_minor: tenderRows.reduce(
      (sum, row) => sum + (row.tender_type === 'cash' ? (row.change_due_minor ?? 0) : 0),
      0,
    ),
  };
}

/**
 * RTV-20 B5: the offline setting and the last good price check, read now so that they stay with the sale.
 * Nothing for a sale with no line from the price list.
 */
function pricingContextOf(
  db: DatabaseHandle,
  lines: readonly SaleLineSnapshot[],
): Pick<FinalizeInput, 'pricing_context'> {
  if (!lines.some((line) => line.pricing !== undefined)) return {};
  const row = (
    db.prepare(
      `SELECT offline_mode, last_check_ms FROM pricing_sync_state WHERE id = 1`,
    ) as PrepareGet<{
      offline_mode: SalePricingContext['offlineMode'] | null;
      last_check_ms: number | null;
    }>
  ).get();
  return {
    pricing_context: {
      offlineMode: row?.offline_mode ?? DEFAULT_FRESHNESS.offlineMode,
      lastCheckMs: row?.last_check_ms ?? null,
    },
  };
}

export function buildFinalizeInput(deps: BuildFinalizeInputDeps): BuildFinalizeInputResult {
  const { db, handoff_action_id } = deps;

  // 1 — the payment.settled audit row (json_extract on the payload). Mirrors
  // the finalize-listener scan column reference.
  const auditStmt = db.prepare(
    `SELECT payload FROM audit_events
      WHERE action_category = 'payment.settled'
        AND json_extract(payload, '$.handoff_action_id') = ?
      ORDER BY created_at ASC
      LIMIT 1`,
  ) as PrepareGet<AuditPayloadRow>;
  const auditRow = auditStmt.get(handoff_action_id);
  if (auditRow === undefined || auditRow.payload === null) {
    return { kind: 'refused', reason: 'settled_event_not_found' };
  }

  // The row matched `json_extract(payload, …) = ?`, which both sql.js and
  // better-sqlite3 evaluate only against well-formed JSON — so JSON.parse
  // here cannot throw and the non-object guard cannot trip for a matched
  // row. Both are kept as defence-in-depth; the unreachable arms are
  // c8-ignored. The reachable malformed path is "valid JSON object missing
  // required string fields", covered by the type guard below.
  let payload: SettledPayload;
  /* c8 ignore start */
  try {
    const parsed: unknown = JSON.parse(auditRow.payload);
    if (!isObject(parsed)) return { kind: 'refused', reason: 'malformed_settled_payload' };
    payload = parsed;
  } catch {
    return { kind: 'refused', reason: 'malformed_settled_payload' };
  }
  /* c8 ignore stop */

  const payment_attempt_id = payload.payment_attempt_id;
  const cart_id = payload.cart_id;
  const settled_at = payload.settled_at;
  const attribution_operator_id = payload.attribution_operator_id;
  const display_name = payload.selling_operator_display_name;
  if (
    typeof payment_attempt_id !== 'string' ||
    typeof cart_id !== 'string' ||
    typeof settled_at !== 'string' ||
    typeof attribution_operator_id !== 'string' ||
    typeof display_name !== 'string'
  ) {
    return { kind: 'refused', reason: 'malformed_settled_payload' };
  }

  // 2 — the payment_attempts row.
  const attemptStmt = db.prepare(
    `SELECT tenant_id, branch_id, terminal_id, operator_session_id, envelope_subtotal_minor
       FROM payment_attempts WHERE payment_attempt_id = ?`,
  ) as PrepareGet<AttemptRow>;
  const attempt = attemptStmt.get(payment_attempt_id);
  if (attempt === undefined) {
    return { kind: 'refused', reason: 'attempt_not_found' };
  }

  // 3 — the applied tender lines (the durable source of the tender summary).
  const { tender_lines_summary, total_change_due_minor } = appliedTenders(db, payment_attempt_id);

  // 4 —the terminal_assignment row (single row at id = 1), and the shop details
  // the receipt prints.
  const assignmentStmt = db.prepare(
    `SELECT terminal_label, tenant_id, branch_id, branch_name, branch_address,
            tenant_tax_registration_id
       FROM terminal_assignment WHERE id = 1`,
  ) as PrepareGet<TerminalAssignmentRow>;
  const assignment = assignmentStmt.get();
  const header = assignment === undefined ? null : receiptHeader(db, assignment);
  if (assignment === undefined || header === null) {
    return { kind: 'refused', reason: 'terminal_assignment_not_found' };
  }

  // 5 + 6 — the frozen envelope's lines, with each manual discount frozen on (RT-856).
  const sold = saleLines(db, cart_id, attempt);
  if (sold.kind === 'refused') return sold;
  const lines = sold.lines;

  const input: FinalizeInput = {
    envelope_handoff_action_id: handoff_action_id,
    payment_attempt_id,
    envelope_cart_id: cart_id,
    tenant_id: attempt.tenant_id,
    branch_id: attempt.branch_id,
    terminal_id: attempt.terminal_id,
    terminal_label: assignment.terminal_label,
    selling_operator_id: attribution_operator_id,
    selling_operator_display_name: display_name,
    selling_operator_session_id: attempt.operator_session_id,
    subtotal_minor: attempt.envelope_subtotal_minor,
    // TODO(008-v2): Egyptian VAT compliance — see coordination.md §"Slice 1
    // closeout gap discovery" (Q1). v1 ships sale-level tax = 0 behind the
    // §A5 production-readiness flag.
    total_tax_minor: 0,
    total_change_due_minor,
    tender_lines_summary,
    settled_at,
    ...header,
    lines,
    ...pricingContextOf(db, lines),
  };

  return { kind: 'ok', input };
}
