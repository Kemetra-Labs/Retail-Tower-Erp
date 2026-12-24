/**
 * RT-1691 (W10 I-10b): exact-decimal arithmetic of the purchasing documents, on scaled BigInts (never a float).
 *
 *   - A quantity is stored at numeric(19,4), the stock ledger's scale: the contract allows six fractional digits, but a
 *     quantity with more than four is refused (400) rather than silently rounded.
 *   - A unit cost is stored at numeric(19,6), as the contract allows.
 *   - A line cost is quantity x unit cost, rounded half up to the currency's two decimals (ERPNext rounds the row amount
 *     to the currency precision the same way); a document total is the sum of its line costs.
 */

export const QUANTITY_SCALE = 4;
export const COST_SCALE = 6;
export const CURRENCY_SCALE = 2;
/** The posting feed carries an amount at up to four decimals (posting-feed.yaml `NonNegativeDecimalAmount`). */
export const POSTED_COST_SCALE = 4;

const DECIMAL = /^(\d{1,13})(?:\.(\d+))?$/;

/** A non-negative decimal string as a BigInt at `scale`, or null when it has more fractional digits than `scale`. */
export function toScaled(value: string, scale: number): bigint | null {
  const m = DECIMAL.exec(value);
  if (!m) return null;
  const fraction = m[2] ?? '';
  if (fraction.length > scale) return null;
  return BigInt(m[1]! + fraction.padEnd(scale, '0'));
}

/** A scaled BigInt as a fixed-point string with exactly `scale` fractional digits. */
export function fromScaled(value: bigint, scale: number): string {
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  return `${negative ? '-' : ''}${whole}${scale > 0 ? `.${fraction}` : ''}`;
}

/** The same amount at a scale of at most `COST_SCALE`, or null when that would lose a digit. */
export function atScale(value: string, scale: number): string | null {
  const stored = toScaled(value, COST_SCALE);
  const divisor = 10n ** BigInt(COST_SCALE - scale);
  if (stored === null || stored % divisor !== 0n) return null;
  return fromScaled(stored / divisor, scale);
}

/** quantity (scale 4) x unit cost (scale 6), rounded half up to the currency scale (2). Both inputs are >= 0. */
export function lineCostOf(quantity: bigint, unitCost: bigint): bigint {
  const product = quantity * unitCost; // scale 10
  const divisor = 10n ** BigInt(QUANTITY_SCALE + COST_SCALE - CURRENCY_SCALE);
  return (product + divisor / 2n) / divisor;
}
