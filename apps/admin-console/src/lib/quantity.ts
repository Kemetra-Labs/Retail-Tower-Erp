/** "12.5000" -> "12.5", "3.0000" -> "3"; a string that is not a decimal is returned as is. */
export function trimQuantity(value: string): string {
  return /^-?\d+\.\d+$/.test(value) ? value.replace(/\.?0+$/, "") : value;
}
