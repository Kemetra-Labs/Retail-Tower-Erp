/**
 * RTV-107 — the names that mean "one piece", for a till sale and the reorder advice made from till sales.
 *
 * The till sends `unit` on every line, while a product's stocking unit is free text from the first receipt or from
 * ERPNext (`each`, `Nos`, ...). These names count as one unit, so the sale lowers the stock. Any other difference
 * (a carton, a kilogram, also `KG` against `kg`) is still a different unit: never converted, never guessed.
 *
 * NOT the list that values a write-off (`PIECE_UNITS` in the API's `write-off-limit.rules.ts`), and the two must not be
 * merged: a name added there gives small write-offs in that unit a value, so they stop needing a second person. The
 * Arabic names are here only (coordinator's decision under the owner's delegation, 2026-12-24).
 */
const PIECE_UNIT_NAMES = ["each", "ea", "piece", "pcs", "pc", "unit", "nos", "قطعة", "قطعه"] as const;
const PIECE_UNITS: ReadonlySet<string> = new Set(PIECE_UNIT_NAMES);

const isPiece = (unit: string): boolean => PIECE_UNITS.has(unit.trim().toLowerCase());

/** Whether a line sold in `soldUnit` moves stock kept in `stockingUnit` one for one. */
export function isSameSaleUnit(soldUnit: string, stockingUnit: string): boolean {
  return soldUnit === stockingUnit || (isPiece(soldUnit) && isPiece(stockingUnit));
}

/** {@link isSameSaleUnit} as SQL over two text expressions; NULL when either is NULL. */
export function sameSaleUnitSql(soldUnit: string, stockingUnit: string): string {
  const names = PIECE_UNIT_NAMES.map((name) => `'${name}'`).join(", ");
  const piece = (unit: string): string => `lower(btrim(${unit})) IN (${names})`;
  return `(${soldUnit} = ${stockingUnit} OR (${piece(soldUnit)} AND ${piece(stockingUnit)}))`;
}
