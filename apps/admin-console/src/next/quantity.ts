import { trimQuantity } from "@/attention/lowStockLogic";

/**
 * RT-1803: a served quantity, shown without padding zeros. Backend-Core sends exact decimal strings
 * at the column's scale ("8.0000", "-2.5000"); the value is the same with the trailing fractional
 * zeros dropped ("8", "-2.5"), so this changes only how it reads, never the number. It reuses the
 * Low-stock trim and adds the null pass-through and a signless zero. Anything that is not a plain
 * decimal string is returned untouched.
 */
export function fmtQty(value: string): string;
export function fmtQty(value: string | null): string | null;
export function fmtQty(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = trimQuantity(value);
  return trimmed === "-0" ? "0" : trimmed;
}
