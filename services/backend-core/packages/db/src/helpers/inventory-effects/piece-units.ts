/**
 * RTV-107 — the names that mean "one piece": the one list for a till sale, the reorder advice made from till sales, and
 * the value of a write-off (prices are per piece).
 *
 * The till sends `unit` on every line, while a product's stocking unit is free text from the first receipt or from
 * ERPNext (`each`, `Nos`, ...). These names count as one unit, so the sale lowers the stock. Any other difference
 * (a carton, a kilogram, also `KG` against `kg`) is still a different unit: never converted, never guessed.
 *
 * A name added here also gives write-offs in that unit a known value, so under a tenant's limit they need no second
 * person (`write-off-limit.rules.ts`).
 */
const PIECE_UNIT_NAMES = ["each", "ea", "piece", "pcs", "pc", "unit", "nos", "قطعة", "قطعه"] as const;
const PIECE_UNITS: ReadonlySet<string> = new Set(PIECE_UNIT_NAMES);

/** Every name for one piece, as listed. RTV-147: the Connector is told that they are one unit. */
export function pieceUnitNames(): readonly string[] {
  return PIECE_UNIT_NAMES;
}

/** Whether the unit is a name for one piece, whatever its case or outer spaces. */
export function isPieceUnit(unit: string): boolean {
  return PIECE_UNITS.has(unit.trim().toLowerCase());
}

/** Whether a line sold in `soldUnit` moves stock kept in `stockingUnit` one for one. */
export function isSameSaleUnit(soldUnit: string, stockingUnit: string): boolean {
  return soldUnit === stockingUnit || (isPieceUnit(soldUnit) && isPieceUnit(stockingUnit));
}

/** {@link isSameSaleUnit} as SQL over two text expressions; NULL when either is NULL. */
export function sameSaleUnitSql(soldUnit: string, stockingUnit: string): string {
  const names = PIECE_UNIT_NAMES.map((name) => `'${name}'`).join(", ");
  const piece = (unit: string): string => `lower(btrim(${unit}, E' \\t\\n\\r\\u00a0')) IN (${names})`;
  return `(${soldUnit} = ${stockingUnit} OR (${piece(soldUnit)} AND ${piece(stockingUnit)}))`;
}
