/**
 * 011-sale-sync-capture-up T023 — `buildCapturePayload`.
 *
 * Maps a durable `SaleRow` → the `CaptureSalePayload` body POSTed to DP2
 * `captureSale` (`POST /api/pos/v1/sales`). Pure: no I/O, no clock, no float.
 *
 * Invariants (spec FR-2/FR-9/FR-10):
 *   • `externalId` is DETERMINISTIC from the sale — derived from the existing
 *     008 idempotency anchor `envelope_handoff_action_id` — so every retry of the
 *     same sale carries the same key and the backend dedup `(tenant, sourceSystem,
 *     externalId)` collapses retries to one record.
 *   • Money is the Sale's integer minor units VERBATIM. The `sales` columns are
 *     already `INTEGER` at rest (migrations 0020/0028); there is no float anywhere.
 *   • Tenders (RT-79, RT-10 D1/D2) are emitted ONLY when a rollout cutoff is
 *     configured AND the sale was finalized at/after it. Default (no cutoff) is
 *     byte-identical to the pre-RT-79 payload and never reads
 *     `tender_lines_summary_json`. With a FUTURE cutoff (later than the restart that
 *     loads it) every retry of a given sale sends an identical body; a changed body
 *     under the same Idempotency-Key is a 409 payload-hash mismatch on the server.
 *   • Lines come from the frozen `lines_json` snapshot (LineSnapshot[]).
 *   • RT-225 (`sales.yaml` 1.6.0-draft): `admissionCheckAt` = the sale's
 *     `settled_at`, present only when `finalized_at` is more than 5 s and at most
 *     7 days after it (`deriveAdmissionCheckAt`). It is decided from the stored
 *     Sale alone — `settled_at` and `finalized_at` are written once, in the same
 *     transaction that enqueues the sale, and the row is immutable — so the value
 *     is fixed when the sale is first queued and every retry under the same
 *     Idempotency-Key sends the same body (adding it on a retry would be a 409).
 *     Only the device-path wire body carries it (`toCashierWireBody`).
 *   • RT-540 (`sales.yaml` 1.9.0-draft, RT-537): the optional `receipt` snapshot — the
 *     facts the original receipt printed — sent from the durable Sale only, and only
 *     for a sale finalized at/after the rollout cutoff (`receiptSince`, the RT-79
 *     pattern: a body that changes under one Idempotency-Key is a 409). Sent whole or
 *     not at all (`deriveReceipt`); line order is the order of `lines[]`. The sale
 *     number is sent as stored — its generation is not touched here.
 *   • RT-858 (`sales.yaml` 1.14.0-draft, RT-740 option C-A): a line frozen with a
 *     manual `discount` (RT-856) is sent at its NET `lineAmountMinor` (gross −
 *     `amount_minor`) with the `discount` and its attribution
 *     (`readCaptureDiscount`). The amount is re-derived with the RT-699 math on the
 *     frozen gross and must equal the frozen one; anything else is
 *     `DiscountNotSendableError`. Every discounted sale was held until RT-858, so
 *     none was ever POSTed: an undiscounted line, and so an undiscounted body, is
 *     byte-identical to before.
 *   • RT-906 (RT-905 decision): a line frozen with no `approverRole` takes the role
 *     resolved for its placeholder (`resolvedRoles`, migration 0058), read the way
 *     the drain's hold reads it (`captureRoleOf`). The row is written once before
 *     the first POST and never edited, so every retry sends the same body.
 *   • RT-1339 (`sales.yaml` 1.22.0-draft, RT-286 S7): a line frozen with an automatic-offer
 *     `promotion` (`freezeLinePromotions`) is sent at its NET `lineAmountMinor` (gross −
 *     `promotion.discount_minor`) with `promotion` (`readCapturePromotion`). The promotion is
 *     read from the frozen `lines_json` ONLY: never re-evaluated, never read from the Pack or a
 *     clock at send time, so every re-send is byte-identical (RT-1240). A sale without offers
 *     is byte-identical to before. A promotion that cannot be sent faithfully is
 *     `DiscountNotSendableError`, dead-lettered like a bad discount.
 *   • RT-858 (doc 28 OZ-1 = Z-A): a discounted sale whose total is 0 sends one
 *     `cash` tender of 0, so Backend-Core records a zero-total sale, not a
 *     tender-unknown one. It applies where tenders are sent (the RT-79 cutoff).
 *   • RT-1240 (RT-1206: a replay whose raw body hash differs is a 409): the body
 *     must be byte-identical on every re-send. Its send-time inputs are the
 *     append-only Sale row (0021), the append-only 0058 role rows, and the two
 *     rollout cutoffs (`tendersSince`, `receiptSince`), read at boot from the
 *     append-only 0062 row (RT-1379); there is no clock, random or other lookup here. Line order is `lines_json` order and
 *     tender order is first-seen order of the frozen summary for cash and card,
 *     then one entry per voucher line (RT-1331) in summary order. No per-sale record
 *     of the cutoffs exists: they are stable because the 0062 row is written once,
 *     later than every sale that existed then, and never moves (RT-1377 Rules 1 to 3,
 *     `capture-cutover.ts`). Pinned in `capture-body-stability.test.ts` and
 *     `capture-cutover-install-over.test.ts`.
 */

import type { PosSalesSales } from '../../shared/api-types.js';
import type { SaleLinePricing, SalePricingContext } from '../../shared/sales/sale-line-pricing.js';
import type { SaleRow } from '../sales/repositories/sales.repository.js';
import {
  computeManualDiscount,
  isManualDiscountReasonCode,
  type ManualDiscountKind,
  type ManualDiscountReasonCode,
} from '../../shared/cart/manual-discount.js';
import { isExternalMethod, type ExternalMethod } from '../../shared/payments/types.js';
import type { SaleLineDiscountAuthoritySource } from '../../shared/sales/sale-line-discount.js';
import { CAPTURE_APPROVER_ROLES, captureRoleOf, saleHasLineDiscount } from './discount-hold.js';
import { NO_RESOLVED_ROLES, type ResolvedDiscountRoles } from './discount-role-resolutions.js';

/** A single line in the capture payload. Money is integer minor units. */
export interface CaptureSaleLine {
  lineRef: string;
  productRef: string;
  /** Human-readable line label, frozen from the cart snapshot's `display_name`. */
  lineName: string;
  quantity: number;
  unitPriceMinor: number;
  /** The line's NET: gross − `discount.amountMinor` when discounted (RT-858). */
  lineAmountMinor: number;
  /** RT-858: the line's manual discount (RT-740 C-A); absent when not discounted. */
  discount?: CaptureSaleLineDiscount;
  /** RT-1339: the line's automatic-offer fact; absent when no offer applied. */
  promotion?: CaptureSaleLinePromotion;
  /** RTV-20 B5: what priced the line from the price list; absent for a catalogue line. */
  pricing?: SaleLinePricing;
}

/**
 * RT-1339: the frozen automatic-offer fact as captured (`CaptureSaleLinePromotion`).
 * `discountAmountMinor` is 0 on a participating line that is not a reward. The offer's
 * name and percent stay on the till (receipt copy only).
 */
export interface CaptureSaleLinePromotion {
  offerId: string;
  offerVersion: number;
  packRevision: number;
  discountAmountMinor: number;
}

/**
 * RT-858: the frozen line discount as captured. `value` is a whole percent, or
 * the amount in minor units; `amountMinor` is the money taken off the line
 * gross. The placeholder and approver operator ids stay on the till.
 */
export interface CaptureSaleLineDiscount {
  kind: ManualDiscountKind;
  value: number;
  amountMinor: number;
  reasonCode: ManualDiscountReasonCode;
  authoritySource: SaleLineDiscountAuthoritySource;
  approverRole: 'manager' | 'admin';
}

/** The generated aggregate (`sales.yaml` `CaptureSalePricingContext`), sent as built here. */
export type CaptureSalePricingContext =
  PosSalesSales.components['schemas']['CaptureSalePricingContext'];

/**
 * One way the sale was paid. `amountMinor` is NET of change. No card data/reference (D-A).
 * RT-1331: a `voucher` entry is one redeemed voucher line (never merged with another): it
 * carries the V-A `redemptionId` and its amount is exactly the redeemed amount. `tenderRef`
 * (the POS tender line id) is set on a voucher entry only when the method repeats, as the
 * contract requires (`captureSale` `tenders`, RT-360).
 * RT-363: past the tender-refs cutoff every entry is ONE tender line and carries `tenderRef`
 * (the frozen `tender_line_id`) and `sequence` (its frozen 1-based apply rank).
 */
export interface CaptureSaleTender {
  method: 'cash' | 'card_external' | 'voucher' | ExternalMethod;
  amountMinor: number;
  /** RTV-170 — the reference typed for a wallet or InstaPay payment. Never sent for a card. */
  reference?: string;
  redemptionId?: string;
  tenderRef?: string;
  sequence?: number;
}

/** The `captureSale` request body. Money is integer minor units. */
export interface CaptureSalePayload {
  externalId: string;
  sourceSystem: 'pos-pulse';
  tenantId: string;
  branchId: string;
  terminalId: string;
  operatorId: string;
  occurredAt: string;
  totalMinor: number;
  lines: CaptureSaleLine[];
  /** RT-79: present only for a post-cutoff sale with sendable tender lines. */
  tenders?: CaptureSaleTender[];
  /**
   * RT-225: the sale's settled time, for the server's cashier admission-window
   * check only (`deriveAdmissionCheckAt`). Sent on the device path only.
   */
  admissionCheckAt?: string;
  /** RT-540: the receipt snapshot; present only for a post-cutoff sale whose facts are all sendable. */
  receipt?: CaptureSaleReceipt;
  /**
   * RT-1636: the till's event sequence number for this sale, sent only while the device-sequence
   * gate is open for the current pairing. Outside every payload hash on Backend-Core.
   */
  deviceSeq?: number;
  /** RTV-20 B5: present only when a line carries `pricing`. */
  pricingContext?: CaptureSalePricingContext;
}

/**
 * RT-540: the facts the original receipt printed that are not otherwise sale facts
 * (`CaptureSaleReceipt`). Presentation only — never an authorization, scope or money
 * input. `changeGivenMinor` is integer minor units, present only when change was given.
 */
export interface CaptureSaleReceipt {
  saleNumber: string;
  /** Only when it differs from `saleNumber`. */
  receiptNumber?: string;
  terminalLabel: string;
  operatorDisplayName: string;
  settledAt: string;
  branchName: string;
  branchAddress: string;
  taxRegistrationId: string;
  changeGivenMinor?: number;
}

export interface BuildCapturePayloadOptions {
  /** ISO instant; sales finalized at/after it carry `tenders`. null/undefined = off. */
  tendersSince?: string | null | undefined;
  /** RT-540: ISO instant; sales finalized at/after it carry `receipt`. null/undefined = off. */
  receiptSince?: string | null | undefined;
  /**
   * RT-363 (G1): ISO instant; a sale finalized at/after it (and past `tendersSince`) sends one
   * tender per tender line with `tenderRef` and `sequence`. null/undefined = off (merged body).
   * Read at boot from the row recorded once on opt-in (migration 0066, `tender-refs-cutoff.ts`),
   * so it never moves under a sale that may already have been sent.
   */
  tenderRefsSince?: string | null | undefined;
  /** RT-906: the sale's resolved approver roles (`readResolvedRoles`); none by default. */
  resolvedRoles?: ResolvedDiscountRoles | undefined;
}

/**
 * A tendered sale that must never be sent (a voucher line without a redemption id, an
 * unknown method, corrupt amounts, unreadable summary). The engine dead-letters it with
 * this reason rather than
 * sending a fabricated method (RT-10 D2).
 */
export class TenderNotSendableError extends Error {
  constructor(reason: string) {
    super(`tender not sendable: ${reason}`);
    this.name = 'TenderNotSendableError';
  }
}

/**
 * RT-858: a frozen line discount that cannot be sent faithfully (malformed, or
 * its amount not the RT-699 math on the line gross). The engine dead-letters it
 * like `TenderNotSendableError`: the server would refuse it 400 / 422 anyway.
 * A discount with no recorded approver role never gets here: the drain holds it.
 */
export class DiscountNotSendableError extends Error {
  constructor(reason: string) {
    super(`discount not sendable: ${reason}`);
    this.name = 'DiscountNotSendableError';
  }
}

export const SOURCE_SYSTEM = 'pos-pulse' as const;

/** The frozen line snapshot shape persisted in `sales.lines_json` (008 T028a). */
interface PersistedLineSnapshot {
  line_id: string;
  item_ref: string;
  display_name: string;
  quantity: number;
  unit_price_minor: number;
  line_subtotal_minor: number;
  /** RT-856: the frozen manual discount (`SaleLineDiscount`), when the line has one. */
  discount?: unknown;
  /** RT-1339: the frozen automatic-offer fact (`SaleLinePromotion`), when the line has one. */
  promotion?: unknown;
  /** RTV-20 B5: the frozen `SaleLinePricing`, on a line priced from the price list. */
  pricing?: unknown;
}

const SOURCE_SCOPES: ReadonlySet<unknown> = new Set(['book', 'zone', 'store']);
const CLOCK_STATES: ReadonlySet<unknown> = new Set(['anchored', 'unverified', 'suspect']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The last instant `toISOString` writes with a four-digit year; the server refuses a longer one. */
const LAST_INSTANT_MS = Date.parse('9999-12-31T23:59:59.999Z');

function isInstant(ms: unknown): boolean {
  return Number.isSafeInteger(ms) && (ms as number) >= 0 && (ms as number) <= LAST_INSTANT_MS;
}

/**
 * Whether the server would accept the line's pricing evidence. Evidence the contract would refuse is left
 * out: it must never cost the sale a 400.
 */
function isSendablePricing(v: unknown): v is SaleLinePricing {
  return isRecord(v) && isSendableProvenance(v) && isSendableCircumstances(v);
}

function isAtLeast(value: unknown, min: number): boolean {
  return Number.isSafeInteger(value) && (value as number) >= min;
}

function isSendableProvenance(v: Record<string, unknown>): boolean {
  const { sourceScope, priceEventId, priceKind, pricingRevision } = v;
  return (
    SOURCE_SCOPES.has(sourceScope) &&
    priceKind === 'regular' &&
    typeof priceEventId === 'string' &&
    UUID_PATTERN.test(priceEventId) &&
    isAtLeast(pricingRevision, 1)
  );
}

function isSendableCircumstances(v: Record<string, unknown>): boolean {
  return (
    CLOCK_STATES.has(v['clockState']) &&
    typeof v['stale'] === 'boolean' &&
    isAtLeast(v['timeBasisEpoch'], 0) &&
    (v['untrustedEpisode'] === null || isAtLeast(v['untrustedEpisode'], 1)) &&
    isInstant(v['pricedAtMs']) &&
    isInstant(v['pricedAtUpperMs'])
  );
}

const CLOCK_RANK = { anchored: 0, unverified: 1, suspect: 2 } as const;

/**
 * RTV-20 B5 (spec 043 §9.1): the sale's aggregate of its lines and of what was frozen at finalize. From the
 * immutable Sale row only, so every retry sends the same body.
 */
function derivePricingContext(
  sale: SaleRow,
  lines: readonly CaptureSaleLine[],
): CaptureSalePricingContext | undefined {
  const priced = lines.flatMap((l) => (l.pricing === undefined ? [] : [l.pricing]));
  if (priced.length === 0 || typeof sale.pricing_context_json !== 'string') return undefined;
  const frozen = JSON.parse(sale.pricing_context_json) as SalePricingContext;
  return {
    appliedRevision: Math.max(...priced.map((p) => p.pricingRevision)),
    stale: priced.some((p) => p.stale),
    clockState: priced.reduce(
      (worst: SaleLinePricing['clockState'], p) =>
        CLOCK_RANK[p.clockState] > CLOCK_RANK[worst] ? p.clockState : worst,
      'anchored',
    ),
    offlineMode: frozen.offlineMode,
    lastPricingCheckAt: isInstant(frozen.lastCheckMs)
      ? new Date(frozen.lastCheckMs as number).toISOString()
      : null,
  };
}

const AUTHORITY_SOURCES: ReadonlySet<unknown> = new Set(['cashier_approval', 'manager_session']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The frozen discount's attribution, or null when a field is outside its closed
 * set. RT-906: the role is the frozen one, else the resolved one (`captureRoleOf`).
 */
function attributionOf(
  frozen: Record<string, unknown>,
  resolved: ResolvedDiscountRoles,
): Pick<CaptureSaleLineDiscount, 'reasonCode' | 'authoritySource' | 'approverRole'> | null {
  const { reason_code, authority_source } = frozen;
  const approver_role = captureRoleOf(frozen, resolved);
  if (!isManualDiscountReasonCode(reason_code)) return null;
  if (!AUTHORITY_SOURCES.has(authority_source) || !CAPTURE_APPROVER_ROLES.has(approver_role)) {
    return null;
  }
  return {
    reasonCode: reason_code,
    authoritySource: authority_source as SaleLineDiscountAuthoritySource,
    approverRole: approver_role as CaptureSaleLineDiscount['approverRole'],
  };
}

/**
 * RT-858: the line's capture discount, or undefined when it has none. The
 * amount is recomputed from the frozen kind and value on the frozen gross with
 * the RT-699 math (percent half up, once per line; amount verbatim, at most the
 * gross) and must equal the frozen `amount_minor`, so POS and Backend-Core can
 * never disagree on the net. Throws `DiscountNotSendableError` otherwise.
 */
function readCaptureDiscount(
  line: PersistedLineSnapshot,
  resolved: ResolvedDiscountRoles,
): CaptureSaleLineDiscount | undefined {
  const frozen = frozenDiscountOf(line);
  if (frozen === undefined) return undefined;
  const priced = pricedDiscount(line.line_subtotal_minor, frozen);
  if (priced === null || priced.amountMinor !== frozen['amount_minor']) {
    throw new DiscountNotSendableError(`line ${line.line_id} amount`);
  }
  const attribution = attributionOf(frozen, resolved);
  if (attribution === null) throw new DiscountNotSendableError(`line ${line.line_id} attribution`);
  return { ...priced, ...attribution };
}

/** The line's frozen discount object; undefined when it has none, a throw when it is not an object. */
function frozenDiscountOf(line: PersistedLineSnapshot): Record<string, unknown> | undefined {
  const frozen = line.discount;
  if (frozen === undefined || frozen === null) return undefined;
  if (!isRecord(frozen)) throw new DiscountNotSendableError(`line ${line.line_id} malformed`);
  return frozen;
}

function isDiscountKind(kind: unknown): kind is ManualDiscountKind {
  return kind === 'percent' || kind === 'amount';
}

/** The frozen kind and value with the RT-699 amount on the gross, or null when refused. */
function pricedDiscount(
  gross: number,
  frozen: Record<string, unknown>,
): Pick<CaptureSaleLineDiscount, 'kind' | 'value' | 'amountMinor'> | null {
  const { kind, value } = frozen;
  if (!isDiscountKind(kind) || typeof value !== 'number') return null;
  const result = computeManualDiscount(gross, { kind, value });
  return result === null ? null : { kind, value, amountMinor: result.amount_minor };
}

const OFFER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPositiveSafeInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 1;
}

/**
 * RT-1339: the line's capture promotion, or undefined when it has none. It must be
 * well-formed, must not sit on a line with a manual discount (OD-5), and must not
 * discount more than the line's gross; otherwise `DiscountNotSendableError`.
 */
function readCapturePromotion(line: PersistedLineSnapshot): CaptureSaleLinePromotion | undefined {
  const frozen = line.promotion;
  if (frozen === undefined || frozen === null) return undefined;
  if (!isRecord(frozen) || line.discount !== undefined) {
    throw new DiscountNotSendableError(`line ${line.line_id} promotion malformed`);
  }
  const { offer_id, offer_version, pack_revision, discount_minor } = frozen;
  if (
    typeof offer_id !== 'string' ||
    !OFFER_ID.test(offer_id) ||
    !isPositiveSafeInt(offer_version) ||
    !isSafeNonNegativeInt(pack_revision) ||
    !isSafeNonNegativeInt(discount_minor) ||
    discount_minor > line.line_subtotal_minor ||
    (discount_minor > 0 && line.quantity !== 1)
  ) {
    throw new DiscountNotSendableError(`line ${line.line_id} promotion`);
  }
  return {
    offerId: offer_id,
    offerVersion: offer_version,
    packRevision: pack_revision,
    discountAmountMinor: discount_minor,
  };
}

function captureLine(s: PersistedLineSnapshot, resolved: ResolvedDiscountRoles): CaptureSaleLine {
  const discount = readCaptureDiscount(s, resolved);
  const promotion = readCapturePromotion(s);
  return {
    lineRef: s.line_id,
    productRef: s.item_ref,
    lineName: s.display_name,
    quantity: s.quantity,
    unitPriceMinor: s.unit_price_minor,
    lineAmountMinor:
      s.line_subtotal_minor - (discount?.amountMinor ?? 0) - (promotion?.discountAmountMinor ?? 0),
    ...(discount === undefined ? {} : { discount }),
    ...(promotion === undefined ? {} : { promotion }),
    ...(isSendablePricing(s.pricing) ? { pricing: s.pricing } : {}),
  };
}

/** The frozen summary line shape (`buildRedactedTenderLinesSummary`). */
interface PersistedTenderLine {
  tender_type?: unknown;
  amount_applied_minor?: unknown;
  change_due_minor?: unknown;
  /** RTV-170 — kept unmasked on a wallet or InstaPay line only. */
  external_reference?: unknown;
  external_method?: unknown;
  /** RT-1331: the V-A redemption id frozen on an `internal_voucher` line. */
  voucher_authority_redemption_id?: unknown;
  /** RT-362: the line's stable identity, frozen with the summary. */
  tender_line_id?: unknown;
  /** RT-362: the line's frozen 1-based apply rank. */
  sequence?: unknown;
}

const TENDER_METHOD: Readonly<Record<string, CaptureSaleTender['method']>> = {
  cash: 'cash',
  external_card_terminal: 'card_external',
  internal_voucher: 'voucher',
};

/** The server's own rule for a wallet or InstaPay reference. */
const TRANSFER_REFERENCE = /^[A-Z0-9]{1,6}$/;

/** A V-A redemption id / POS tender line id is a UUID (`SaleTender`, format uuid). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * RFC 3339 instant with an EXPLICIT zone (`Z` or `+hh:mm`). `Date.parse` alone would also
 * accept date-only, zone-less (terminal-local) and locale formats, turning the gate on
 * for an unintended cutoff.
 */
const ISO_INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-](\d{2}):(\d{2}))$/;

/**
 * `Date.parse` silently rolls calendar-invalid fields over (Feb 30 -> Mar 2), so check
 * each field is in range before trusting it.
 */
function isCalendarValid(m: RegExpExecArray): boolean {
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const offsetOk = m[7] === undefined || (Number(m[7]) <= 23 && Number(m[8]) <= 59);
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    offsetOk
  );
}

/**
 * Parse a tenders cutoff instant (`POS_PULSE_FEATURE_SALE_TENDERS_SINCE`, which since RT-1379
 * only seeds the 0062 row, or the stored value). Unset, blank, not an explicit-zone ISO
 * instant, or unparseable -> null. A valid instant -> its canonical UTC ISO string.
 */
export function parseTendersSince(raw: string | undefined): string | null {
  const ms = instantMs(raw?.trim() ?? '');
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * RT-540: parse `POS_PULSE_FEATURE_SALE_RECEIPT_SINCE` — the same explicit-zone grammar
 * and fail-safe as the tenders cutoff, but a separate switch: the receipt rollout is tied
 * to the Backend-Core RT-539 deploy, not to the tender switch.
 */
export function parseReceiptSince(raw: string | undefined): string | null {
  return parseTendersSince(raw);
}

/**
 * RT-363: parse `POS_PULSE_FEATURE_SALE_TENDER_REFS_SINCE`, the cutoff for one-tender-per-line
 * capture bodies. Same explicit-zone grammar and fail-safe as the tenders cutoff; a separate
 * switch because it is tied to the Backend-Core same-method flag, not to the tender switch.
 */
export function parseTenderRefsSince(raw: string | undefined): string | null {
  return parseTendersSince(raw);
}

function isSafeNonNegativeInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
}

/** Read the frozen summary into a list of lines; `null` stands for an empty (tender-unknown) one. */
function parseTenderLines(sale: SaleRow): PersistedTenderLine[] | null {
  let lines: unknown;
  try {
    lines = JSON.parse(sale.tender_lines_summary_json);
  } catch {
    throw new TenderNotSendableError('unreadable tender summary');
  }
  if (!Array.isArray(lines)) throw new TenderNotSendableError('tender summary is not a list');
  if (lines.length === 0) return null; // tender-unknown (RT-10 D8): nothing to reconcile
  if ((lines as unknown[]).some((raw) => typeof raw !== 'object' || raw === null)) {
    throw new TenderNotSendableError('malformed tender line');
  }
  return lines as PersistedTenderLine[];
}

/** The contract method of one summary line; undefined when this till does not know it. */
function methodOf(line: PersistedTenderLine): CaptureSaleTender['method'] | undefined {
  const method = typeof line.tender_type === 'string' ? TENDER_METHOD[line.tender_type] : undefined;
  if (line.external_method === undefined) return method;
  // RTV-170: an unknown method, or one on another tender type, is never sent as a card.
  return method === 'card_external' && isExternalMethod(line.external_method)
    ? line.external_method
    : undefined;
}

/** RTV-170 — a wallet or InstaPay reference (`SaleTender.reference`); a card's is never sent. */
function referenceOf(line: PersistedTenderLine): { reference?: string } {
  const reference = line.external_reference;
  if (!isExternalMethod(line.external_method) || reference === undefined || reference === '') {
    return {};
  }
  if (typeof reference !== 'string' || !TRANSFER_REFERENCE.test(reference)) {
    throw new TenderNotSendableError(`invalid ${line.external_method} reference`);
  }
  return { reference };
}

/** One summary line, validated: its method and its amount applied / change due (minor units). */
function readTenderLine(line: PersistedTenderLine): {
  method: CaptureSaleTender['method'];
  applied: number;
  change: number;
} {
  const method = methodOf(line);
  if (method === undefined) {
    throw new TenderNotSendableError(
      `unsupported tender type ${String(line.external_method ?? line.tender_type)}`,
    );
  }
  const applied = line.amount_applied_minor;
  const change = line.change_due_minor ?? 0;
  if (!isSafeNonNegativeInt(applied) || !isSafeNonNegativeInt(change) || change > applied) {
    throw new TenderNotSendableError(`invalid ${method} amount`);
  }
  return { method, applied, change };
}

/** One `internal_voucher` line, validated; it becomes exactly one `voucher` entry. */
interface VoucherLine {
  amountMinor: number;
  redemptionId: string;
  tenderLineId: unknown;
}

function voucherLineOf(line: PersistedTenderLine, applied: number, change: number): VoucherLine {
  const redemptionId = line.voucher_authority_redemption_id;
  if (typeof redemptionId !== 'string' || !UUID.test(redemptionId)) {
    throw new TenderNotSendableError('voucher tender has no redemption id');
  }
  // A voucher pays at full price: no change, and an amount of exactly what was redeemed.
  if (change !== 0 || applied === 0) throw new TenderNotSendableError('invalid voucher amount');
  return { amountMinor: applied, redemptionId, tenderLineId: line.tender_line_id };
}

/**
 * RT-1331: one `voucher` entry per voucher line, in line order. `tenderRef` goes on every
 * voucher entry only when the method repeats (`SaleTender`, RT-360), so a repeat needs each
 * line's frozen identity; a redemption id may appear once per sale.
 */
function voucherTenders(vouchers: readonly VoucherLine[]): CaptureSaleTender[] {
  // UUID matches case-insensitively, so compare lower-cased: `3F1C…` and `3f1c…` are one redemption.
  if (new Set(vouchers.map((v) => v.redemptionId.toLowerCase())).size !== vouchers.length) {
    throw new TenderNotSendableError('voucher redemption id repeated');
  }
  const repeated = vouchers.length > 1;
  return vouchers.map((v) => {
    if (!repeated) {
      return { method: 'voucher', amountMinor: v.amountMinor, redemptionId: v.redemptionId };
    }
    if (typeof v.tenderLineId !== 'string' || !UUID.test(v.tenderLineId)) {
      throw new TenderNotSendableError('repeated voucher tender has no line identity');
    }
    return {
      method: 'voucher',
      amountMinor: v.amountMinor,
      redemptionId: v.redemptionId,
      tenderRef: v.tenderLineId,
    };
  });
}

/**
 * Frozen `tender_lines_summary_json` -> contract tenders: cash NET of change,
 * `external_card_terminal` -> `card_external` (reference deliberately omitted), one
 * entry per method in first-seen order, zero-net entries dropped. RT-1331: each
 * `internal_voucher` line is its own `voucher` entry, after the cash and card ones.
 * Throws `TenderNotSendableError` for anything that cannot be sent faithfully.
 */
function buildTenders(sale: SaleRow): CaptureSaleTender[] {
  const lines = parseTenderLines(sale);
  if (lines === null) return [];

  const net = new Map<Exclude<CaptureSaleTender['method'], 'voucher'>, number>();
  const references = new Map<CaptureSaleTender['method'], { reference?: string }>();
  const vouchers: VoucherLine[] = [];
  for (const line of lines) {
    const { method, applied, change } = readTenderLine(line);
    if (method === 'voucher') vouchers.push(voucherLineOf(line, applied, change));
    else {
      // RTV-170: one entry holds one reference, so payments merged into one entry send none.
      references.set(method, net.has(method) ? {} : referenceOf(line));
      net.set(method, (net.get(method) ?? 0) + (applied - change));
    }
  }
  const sum =
    [...net.values()].reduce((a, b) => a + b, 0) + vouchers.reduce((a, v) => a + v.amountMinor, 0);
  if (sum !== sale.subtotal_minor) {
    throw new TenderNotSendableError(
      `tenders sum ${String(sum)} != sale total ${String(sale.subtotal_minor)}`,
    );
  }
  const fungible = [...net]
    .filter(([, amountMinor]) => amountMinor > 0)
    .map(
      ([method, amountMinor]): CaptureSaleTender => ({
        method,
        amountMinor,
        ...references.get(method),
      }),
    );
  return [...fungible, ...voucherTenders(vouchers)];
}

/** The most tenders one captured sale may carry (`CaptureSaleRequest.tenders.maxItems`, RT-1051). */
const MAX_CAPTURE_TENDERS = 16;
/** `SaleTender.sequence` is bounded by its SMALLINT column on the server. */
const MAX_TENDER_SEQUENCE = 32767;

interface LineIdentity {
  tenderRef: string;
  sequence: number;
}

/**
 * RT-362 froze `tender_line_id` and `sequence` on every line, or on none. The identities of a
 * sale's lines, or null when they cannot ALL be sent as is (a missing or non-uuid id, a missing,
 * non-integer or out-of-range sequence, a repeat of either): such a sale keeps the merged body.
 */
function lineIdentities(lines: readonly PersistedTenderLine[]): LineIdentity[] | null {
  const identities: LineIdentity[] = [];
  for (const line of lines) {
    const id = line.tender_line_id;
    const sequence = line.sequence;
    if (typeof id !== 'string' || !UUID.test(id)) return null;
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence)) return null;
    if (sequence < 1 || sequence > MAX_TENDER_SEQUENCE) return null;
    identities.push({ tenderRef: id, sequence });
  }
  // A uuid is case-insensitive: the same id in another case is the same tender line.
  if (new Set(identities.map((i) => i.tenderRef.toLowerCase())).size !== identities.length) {
    return null;
  }
  if (new Set(identities.map((i) => i.sequence)).size !== identities.length) return null;
  return identities;
}

/**
 * RT-363 (G1): one tender per applied line, each with its `tenderRef` and `sequence`, in
 * `sequence` order. Amounts are NET of change; a zero-net line is dropped as in the merged body
 * (the other lines keep their frozen sequence); the sum and fail-closed checks are the merged
 * body's. Returns null when the merged body must be sent instead: an empty or unidentified
 * summary, or more entries than the contract allows (RT-1052).
 */
function perLineTenders(sale: SaleRow): CaptureSaleTender[] | null {
  const lines = parseTenderLines(sale);
  if (lines === null) return null;
  const identities = lineIdentities(lines);
  if (identities === null) return null;

  const entries: CaptureSaleTender[] = [];
  const redemptions = new Set<string>();
  let sum = 0;
  lines.forEach((line, index) => {
    const { method, applied, change } = readTenderLine(line);
    const identity = identities[index] as LineIdentity;
    if (method === 'voucher') {
      const voucher = voucherLineOf(line, applied, change);
      // UUID matches case-insensitively, so compare lower-cased (as the merged path does).
      const redemption = voucher.redemptionId.toLowerCase();
      if (redemptions.has(redemption)) {
        throw new TenderNotSendableError('voucher redemption id repeated');
      }
      redemptions.add(redemption);
      sum += voucher.amountMinor;
      entries.push({
        method,
        amountMinor: voucher.amountMinor,
        redemptionId: voucher.redemptionId,
        ...identity,
      });
      return;
    }
    sum += applied - change;
    if (applied - change > 0) {
      entries.push({
        method,
        amountMinor: applied - change,
        ...referenceOf(line),
        ...identity,
      });
    }
  });
  if (sum !== sale.subtotal_minor) {
    throw new TenderNotSendableError(
      `tenders sum ${String(sum)} != sale total ${String(sale.subtotal_minor)}`,
    );
  }
  if (entries.length > MAX_CAPTURE_TENDERS) return null;
  return entries.sort((a, b) => (a.sequence as number) - (b.sequence as number));
}

/**
 * The sale's tenders: its frozen summary (one per line when `perLine`, RT-363), or the RT-858
 * zero-total tender when that is empty.
 */
function tendersOf(sale: SaleRow, perLine: boolean): CaptureSaleTender[] {
  const tenders = (perLine ? perLineTenders(sale) : null) ?? buildTenders(sale);
  return tenders.length > 0 ? tenders : zeroTotalTenders(sale);
}

/**
 * RT-858 (doc 28 OZ-1 = Z-A): a discounted sale with total 0 (every line free)
 * sends one `cash` tender of 0, so Backend-Core records a zero-total sale
 * rather than a tender-unknown one. Only a discounted sale: those were all held
 * until RT-858, so no body already POSTed changes. Any other sale: none.
 */
function zeroTotalTenders(sale: SaleRow): CaptureSaleTender[] {
  return sale.subtotal_minor === 0 && (saleHasLineDiscount(sale) || saleHasLinePromotion(sale))
    ? [{ method: 'cash', amountMinor: 0 }]
    : [];
}

/** RT-1339: a 100%-off offer can also make the total 0; such a sale records a zero cash tender too. */
function saleHasLinePromotion(sale: Pick<SaleRow, 'lines_json'>): boolean {
  try {
    const lines = JSON.parse(sale.lines_json) as PersistedLineSnapshot[];
    return lines.some((l) => l.promotion !== undefined && l.promotion !== null);
  } catch {
    return false;
  }
}

/** A rollout cutoff is on and the sale was finalized at/after it. */
function finalizedAtOrAfter(sale: SaleRow, cutoff: string | null | undefined): boolean {
  if (cutoff === null || cutoff === undefined) return false;
  const finalized = Date.parse(sale.finalized_at);
  return !Number.isNaN(finalized) && finalized >= Date.parse(cutoff);
}

/**
 * The required text facts of a `CaptureSaleReceipt` and their `sales.yaml` 1.9.0-draft
 * bounds: sendable text is 1..max characters (UTF-16 length is never below the contract's
 * code-point length, so a value within these bounds is within the contract's).
 */
const RECEIPT_TEXT_FACTS = [
  { column: 'sale_number', max: 96 },
  { column: 'terminal_label', max: 64 },
  { column: 'branch_name', max: 256 },
  { column: 'branch_address', max: 512 },
  { column: 'tenant_tax_registration_id', max: 64 },
] as const;
const RECEIPT_NUMBER_MAX = 96;

/**
 * The contract says the operator name is never an email address (OD-534-6) but not how the
 * server tells; any '@' is dropped rather than risk a 400 on an email-shaped name.
 */
function looksLikeEmail(name: string): boolean {
  return name.includes('@');
}

function withinBound(value: string, max: number): boolean {
  return value.trim() !== '' && value.length <= max;
}

/** The receipt number to send: only when it differs from the sale number (else omitted). */
function distinctReceiptNumber(sale: SaleRow): string | undefined {
  return sale.receipt_number !== '' && sale.receipt_number !== sale.sale_number
    ? sale.receipt_number
    : undefined;
}

/** Every fact the receipt needs is present and inside the contract's bounds. */
function receiptFactsSendable(sale: SaleRow): boolean {
  const operatorName = sale.selling_operator_display_name.trim();
  const receiptNumber = distinctReceiptNumber(sale);
  return (
    RECEIPT_TEXT_FACTS.every(({ column, max }) => withinBound(sale[column], max)) &&
    operatorName !== '' &&
    !looksLikeEmail(operatorName) &&
    instantMs(sale.settled_at) !== null &&
    (receiptNumber === undefined || withinBound(receiptNumber, RECEIPT_NUMBER_MAX)) &&
    isSafeNonNegativeInt(sale.total_change_due_minor)
  );
}

/**
 * RT-540: the sale's `receipt` snapshot, or undefined when the rollout cutoff is off, the
 * sale is older than it, or ANY required fact is missing or outside the contract's bounds
 * (an older row can carry '' for the address or tax id). The whole receipt or none: a
 * value the contract would refuse is a 400 — a dead-lettered sale — so it is never sent;
 * the sale itself still captures as today. Pure, from the immutable Sale row only, so
 * every retry under the same Idempotency-Key sends the same body.
 */
function deriveReceipt(
  sale: SaleRow,
  receiptSince: string | null | undefined,
): CaptureSaleReceipt | undefined {
  if (!finalizedAtOrAfter(sale, receiptSince) || !receiptFactsSendable(sale)) return undefined;
  const receiptNumber = distinctReceiptNumber(sale);
  const change = sale.total_change_due_minor;
  return {
    saleNumber: sale.sale_number,
    ...(receiptNumber === undefined ? {} : { receiptNumber }),
    terminalLabel: sale.terminal_label,
    operatorDisplayName: sale.selling_operator_display_name,
    settledAt: sale.settled_at,
    branchName: sale.branch_name,
    branchAddress: sale.branch_address,
    taxRegistrationId: sale.tenant_tax_registration_id,
    ...(change > 0 ? { changeGivenMinor: change } : {}),
  };
}

/** RT-225: `admissionCheckAt` is sent only when the finalize lag is MORE than this. */
export const ADMISSION_CHECK_MIN_GAP_MS = 5_000;
/** RT-225 (owner decision, 7-day cap): and only when it is AT MOST this (server: else 400). */
export const ADMISSION_CHECK_MAX_GAP_MS = 7 * 24 * 60 * 60 * 1_000;

/** An explicit-zone, calendar-valid RFC 3339 instant in ms; null otherwise. */
function instantMs(value: string): number | null {
  const match = ISO_INSTANT.exec(value);
  if (match === null || !isCalendarValid(match)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * RT-225 — the sale's `admissionCheckAt`: its `settled_at` (the moment the
 * cashier settled it, under the admission live then) when the sale was finalized
 * more than 5 s and at most 7 days later — typically by boot recovery, which
 * stamps `finalized_at` at boot. Otherwise null: an ordinary sale keeps exactly
 * today's body, and a value the server would refuse (later than `occurredAt`, or
 * more than 7 days before it) is never sent. An unreadable instant is null too
 * (fail safe). Pure: a function of the immutable Sale row only.
 */
export function deriveAdmissionCheckAt(sale: SaleRow): string | null {
  const settled = instantMs(sale.settled_at);
  const finalized = instantMs(sale.finalized_at);
  if (settled === null || finalized === null) return null;
  const gap = finalized - settled;
  return gap > ADMISSION_CHECK_MIN_GAP_MS && gap <= ADMISSION_CHECK_MAX_GAP_MS
    ? sale.settled_at
    : null;
}

/**
 * Deterministic external id from the sale. The handoff action id is 008's
 * one-Sale-per-handoff idempotency anchor (unique index), so it is a stable,
 * collision-free basis. Namespaced to make the POS origin explicit on the wire.
 */
export function deriveExternalId(sale: Pick<SaleRow, 'envelope_handoff_action_id'>): string {
  return `pos-pulse:${sale.envelope_handoff_action_id}`;
}

export function buildCapturePayload(
  sale: SaleRow,
  options: BuildCapturePayloadOptions = {},
): CaptureSalePayload {
  const snapshots = JSON.parse(sale.lines_json) as PersistedLineSnapshot[];
  const resolved = options.resolvedRoles ?? NO_RESOLVED_ROLES;
  const lines: CaptureSaleLine[] = snapshots.map((s) => captureLine(s, resolved));

  const tenders = finalizedAtOrAfter(sale, options.tendersSince)
    ? tendersOf(sale, finalizedAtOrAfter(sale, options.tenderRefsSince))
    : [];
  const admissionCheckAt = deriveAdmissionCheckAt(sale);
  const receipt = deriveReceipt(sale, options.receiptSince);
  const pricingContext = derivePricingContext(sale, lines);

  return {
    externalId: deriveExternalId(sale),
    sourceSystem: SOURCE_SYSTEM,
    tenantId: sale.tenant_id,
    branchId: sale.branch_id,
    terminalId: sale.terminal_id,
    operatorId: sale.selling_operator_id,
    occurredAt: sale.finalized_at,
    totalMinor: sale.subtotal_minor,
    lines,
    ...(tenders.length > 0 ? { tenders } : {}),
    ...(admissionCheckAt === null ? {} : { admissionCheckAt }),
    ...(receipt === undefined ? {} : { receipt }),
    ...(pricingContext === undefined ? {} : { pricingContext }),
  };
}
