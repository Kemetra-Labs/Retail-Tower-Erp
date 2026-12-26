/**
 * RT-15 S2 — fail-closed correspondence checks on the server answers the
 * return flow trusts (Codex P2 on 50b591a + the trusted-field sweep).
 *
 * readSale (before any line is exposed or priced):
 *   • `saleRef` is the one requested (case-insensitive);
 *   • the sale is in the terminal's capture currency, and every line is in
 *     the sale's currency;
 *   • `lineRef`s are unique;
 *   • the lines correspond one-to-one to the till's frozen snapshot
 *     (`sales.lines_json`) on whole quantity, unit price and line amount in
 *     minor units, order-independent. RT-858: a discounted line's amount is its
 *     net (`line_subtotal_minor − discount.amount_minor`), as the capture sent
 *     it and Backend-Core stores it (RT-740 C-A); a malformed frozen discount
 *     matches nothing (fail closed).
 * Why the snapshot match is exact (Backend-Core main 1e7c5b2): capture inserts
 * one `sale_lines` row per request line, values verbatim
 * (`apps/api/src/catalog/sales/sales.service.ts:342-364`; the pipe only
 * `schema.parse`s, `dto/capture-sale-request.pipe.ts:19-24`), into
 * `numeric(19,4)` / `numeric(19,6)` columns (`packages/db/drizzle/0012_sales.sql:150-161`),
 * and `readSale` serves those columns as-is (`sales.service.ts:451-462`,
 * projection `:773-784`) — only the decimal scale ("15.00" → "15.0000",
 * "3" → "3.000000") and the order (`ORDER BY sl.line_name`) differ, which the
 * minor-unit, order-independent comparison absorbs. The POS sends exactly the
 * snapshot (`capture-payload.ts` `buildCapturePayload` → `toWireBody`), with a
 * discounted line at its net (RT-858).
 *
 * recordReturn confirmation: exactly the lines the journal asked to return,
 * with the same whole quantities, none twice (in `returns-dispatch`).
 */
import { compareCodeUnits } from '../../shared/compare-code-units.js';
import {
  computeManualDiscount,
  type ManualDiscountKind,
} from '../../shared/cart/manual-discount.js';
import { exponentFor } from '../sales-sync/create-sale-sync-client.js';
import { amount4ToMinor, parseAmount4, parseWholeQuantity } from './returns-money.js';
import type { JournalLine } from './returns-repository.js';
import type { WireReturnLine, WireSale, WireSaleLine } from './returns-wire.js';

/** One frozen local line as `sales.lines_json` stores it (008 T028a). */
interface SnapshotLine {
  readonly quantity?: unknown;
  readonly unit_price_minor?: unknown;
  readonly line_subtotal_minor?: unknown;
  /** RT-856: the frozen manual discount, when the line has one. */
  readonly discount?: unknown;
  /** RT-1339: the frozen automatic-offer fact, when the line took part in an offer. */
  readonly promotion?: unknown;
}

/**
 * RT-858: the line amount the capture sent — the gross, or for a discounted
 * line the net. The frozen discount must hold as the capture checks it: its
 * kind and value give its `amount_minor` on the gross by the RT-699 math.
 * Anything else is null, which never equals a server amount (fail closed).
 */
function snapshotLineAmount(line: SnapshotLine): unknown {
  const { discount, promotion, line_subtotal_minor: gross } = line;
  if (promotion !== undefined && promotion !== null) return promotedNet(gross, discount, promotion);
  if (discount === undefined || discount === null) return gross;
  if (typeof discount !== 'object' || typeof gross !== 'number') return null;
  return frozenNet(gross, discount as Record<string, unknown>);
}

/**
 * RT-1339: the net the capture sent for a line with an automatic offer: the gross less the frozen
 * `promotion.discount_minor`. An offer beside a manual discount (OD-5), or one that does not hold on
 * the gross, is null, which never equals a server amount (fail closed).
 */
function promotedNet(gross: unknown, discount: unknown, promotion: unknown): number | null {
  if (discount !== undefined && discount !== null) return null;
  if (typeof promotion !== 'object' || typeof gross !== 'number') return null;
  const off = (promotion as Record<string, unknown>)['discount_minor'];
  const valid = typeof off === 'number' && Number.isSafeInteger(off) && off >= 0 && off <= gross;
  return valid ? gross - off : null;
}

function isDiscountKind(kind: unknown): kind is ManualDiscountKind {
  return kind === 'percent' || kind === 'amount';
}

/** The net a frozen discount gives on the gross, or null when it does not hold. */
function frozenNet(gross: number, frozen: Record<string, unknown>): number | null {
  const { kind, value, amount_minor } = frozen;
  if (!isDiscountKind(kind) || typeof value !== 'number') return null;
  const priced = computeManualDiscount(gross, { kind, value });
  return priced !== null && priced.amount_minor === amount_minor ? priced.net_minor : null;
}

function lineKey(parts: readonly unknown[]): string {
  return parts.map(String).join('|');
}

/** A contract amount string → integer minor units, or null. */
function toMinor(value: string, exponent: number): number | null {
  const amount4 = parseAmount4(value);
  return amount4 === null ? null : amount4ToMinor(amount4, exponent);
}

function isAllNumbers(values: readonly (number | null)[]): values is readonly number[] {
  return values.every((v) => v !== null);
}

function serverLineKey(line: WireSaleLine, exponent: number): string | null {
  const parts = [
    parseWholeQuantity(line.quantity),
    toMinor(line.unitPrice, exponent),
    toMinor(line.lineAmount, exponent),
  ];
  return isAllNumbers(parts) ? lineKey(parts) : null;
}

function snapshotKeys(linesJson: string): string[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(linesJson);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return (parsed as SnapshotLine[]).map((l) =>
    lineKey([l.quantity, l.unit_price_minor, snapshotLineAmount(l)]),
  );
}

function sameMultiset(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedB = [...b].sort(compareCodeUnits);
  return [...a].sort(compareCodeUnits).every((key, i) => key === sortedB[i]);
}

function hasUniqueRefs(refs: readonly string[]): boolean {
  return new Set(refs.map((r) => r.toLowerCase())).size === refs.length;
}

/** The server lines are this sale's frozen lines (exact, order-independent). */
function matchesSnapshot(sale: WireSale, linesJson: string): boolean {
  const exponent = exponentFor(sale.currencyCode);
  const server = sale.lines.map((l) => serverLineKey(l, exponent));
  const local = snapshotKeys(linesJson);
  if (local === null || server.includes(null)) return false;
  return sameMultiset(server as string[], local);
}

export interface ExpectedSale {
  /** The saleRef that was requested. */
  readonly saleRef: string;
  /** The terminal's capture currency (the sale-sync capture's own source). */
  readonly currencyCode: string;
  /**
   * The till's frozen `sales.lines_json`; null for a sale another till made (RTV-152), which this
   * till has no record of: the server's lines are then the only record.
   */
  readonly linesJson: string | null;
}

/** True when the live `readSale` answer is the sale the till asked for. */
export function isExpectedSale(sale: WireSale, expected: ExpectedSale): boolean {
  if (sale.saleRef.toLowerCase() !== expected.saleRef.toLowerCase()) return false;
  if (sale.currencyCode !== expected.currencyCode) return false;
  if (sale.lines.some((l) => l.currencyCode !== sale.currencyCode)) return false;
  if (!hasUniqueRefs(sale.lines.map((l) => l.lineRef))) return false;
  return expected.linesJson === null || matchesSnapshot(sale, expected.linesJson);
}

/**
 * The confirmation covers EXACTLY the requested lines: same count, none twice,
 * every requested lineRef with the same whole quantity. Backend-Core always
 * returns them (SaleReturn.lines is required; both the fresh 201 and the
 * provenance replay re-project the stored return_lines, and a same-key replay
 * serves the stored 201 body).
 */
export function returnedLinesMatch(
  requested: readonly JournalLine[],
  returned: readonly WireReturnLine[],
): boolean {
  if (returned.length !== requested.length) return false;
  if (!hasUniqueRefs(returned.map((l) => l.lineRef))) return false;
  const asked = new Map(requested.map((l) => [l.lineRef.toLowerCase(), l.quantity]));
  return returned.every(
    (l) => asked.get(l.lineRef.toLowerCase()) === parseWholeQuantity(l.quantity),
  );
}
