/**
 * Arabic number agreement: 1 and 2 take the noun alone (singular, dual), 3 to 10 take the plural,
 * 11 to 99 take the accusative singular (11 متجرًا). Past 100 the last two digits decide (103 دقائق,
 * 111 دقيقة), and a hundred with 0, 1 or 2 after it takes the plain genitive singular (100 متجر).
 * Index 0..4 = one, two, few (3-10), many (11-99), other (0, 100, 101, 102, 200...).
 */
export function arForm(n: number): 0 | 1 | 2 | 3 | 4 {
  if (n === 0) return 4;
  if (n === 1) return 0;
  if (n === 2) return 1;
  const r = n % 100;
  if (r >= 3 && r <= 10) return 2;
  return r >= 11 || n < 100 ? 3 : 4;
}

/** "after منذ/قبل" (genitive): دقيقة واحدة, دقيقتين, 3 دقائق, 11 دقيقة. */
export function arMinutes(m: number): string {
  const f = arForm(m);
  return f === 0 ? "دقيقة واحدة" : f === 1 ? "دقيقتين" : f === 2 ? `${m} دقائق` : `${m} دقيقة`;
}
