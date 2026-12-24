/** Code-unit order, the same in every locale: for ids, ISO dates and currency codes, never for names. */
export function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
