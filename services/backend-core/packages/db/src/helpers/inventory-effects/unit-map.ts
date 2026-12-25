/**
 * RTV-108: whether a Retail Tower unit and an ERPNext UOM name the same unit.
 *
 * The two systems name units independently. The Connector posts with an
 * operator-kept list (`each` → `Nos`; signed decision `mapping-uom.md` Option A)
 * and reports that list with each stock report, so the comparisons here use the
 * list the postings use. Equal names match, as they did before the list was
 * reported. Any other pair matches only when the list says so: no case folding,
 * no guess, and no list means equality alone.
 */

/** Retail Tower unit → ERPNext UOM, as the Connector reported it. */
export type UnitMap = Readonly<Record<string, string>>;

/** The stored shape of a reported list; undefined when the Connector sent none. */
export function unitMapOf(
  entries: ReadonlyArray<{ readonly retailUnit: string; readonly erpnextUom: string }> | undefined,
): UnitMap | undefined {
  return entries === undefined ? undefined : Object.fromEntries(entries.map((e) => [e.retailUnit, e.erpnextUom]));
}

/** Whether the list maps the unit to exactly this UOM (`Object.hasOwn`: a unit may be any text). */
export function listMapsUnit(unitMap: UnitMap | null | undefined, retailUnit: string, erpnextUom: string): boolean {
  return unitMap != null && Object.hasOwn(unitMap, retailUnit) && unitMap[retailUnit] === erpnextUom;
}

export function unitsMatch(retailUnit: string, erpnextUom: string, unitMap: UnitMap | null | undefined): boolean {
  return retailUnit === erpnextUom || listMapsUnit(unitMap, retailUnit, erpnextUom);
}

/** `unitsMatch` in SQL, over a jsonb list expression; NULL when either name is NULL. */
export const unitsMatchSql = (retailUnit: string, erpnextUom: string, unitMap: string): string =>
  `(${retailUnit} = ${erpnextUom} OR COALESCE((${unitMap}) ->> ${retailUnit} = ${erpnextUom}, false))`;
