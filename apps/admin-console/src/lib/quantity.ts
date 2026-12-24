/** "500" -> "5", "000" -> "". A plain scan: `/0+$/` backtracks quadratically on long runs (RT-510). */
export function trimTrailingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return digits.slice(0, end);
}

/** "12.5000" -> "12.5", "3.0000" -> "3"; a string that is not a decimal is returned as is. */
export function trimQuantity(value: string): string {
  if (!/^-?\d+\.\d+$/.test(value)) return value;
  const trimmed = trimTrailingZeros(value);
  return trimmed.endsWith(".") ? trimmed.slice(0, -1) : trimmed;
}
