/**
 * Arabic number agreement: 1 and 2 take the noun alone (singular, dual), 3 to 10 take the plural,
 * 11 and up take the singular again. Past 100 the last two digits decide (103 دقائق, 111 دقيقة).
 * Index 0..3 = one, two, few (3-10), many (11+).
 */
export function arForm(n: number): 0 | 1 | 2 | 3 {
  if (n === 1) return 0;
  if (n === 2) return 1;
  const r = n % 100;
  return r >= 3 && r <= 10 ? 2 : 3;
}

/** "after منذ/قبل" (genitive): دقيقة واحدة, دقيقتين, 3 دقائق, 11 دقيقة. */
export function arMinutes(m: number): string {
  const f = arForm(m);
  return f === 0 ? "دقيقة واحدة" : f === 1 ? "دقيقتين" : f === 2 ? `${m} دقائق` : `${m} دقيقة`;
}
