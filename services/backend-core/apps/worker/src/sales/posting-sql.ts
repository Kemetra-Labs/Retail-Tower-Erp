/**
 * RT-1551 — the worker's sale-table relations as SQL fragments, for the ERP sync statements that must stay ONE
 * statement: the posting consumer's `INSERT ... SELECT` writes (the posting row and the resolution freeze read what
 * they write from) and the posting intent re-drive's candidate reads (the evidence rule is a subquery of the same
 * statement). The API side has the same rule (`apps/api/src/sales/posting-sql.ts`, owner decisions RT-1463 comments
 * 18321 and 18345); the worker cannot import `apps/api`, so it keeps its own copy. Sales owns these tables
 * (module-map.json).
 *
 * The module-boundaries scanner cannot see a table named inside an interpolated fragment, so every use outside sales
 * is listed, and frozen, in `apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts`. The texts are pinned
 * in `apps/worker/test/module-ports/worker-sql-fragments.unit.spec.ts`.
 *
 * Arguments are SQL aliases written by the caller as code constants, never input.
 */

/** `sales <alias>`, or `sales` without an alias: the sale heads. */
export const salesRelationSql = (alias?: string): string => (alias === undefined ? "sales" : `sales ${alias}`);

/** `sale_lines <alias>`: the sale lines. */
export const saleLinesRelationSql = (alias: string): string => `sale_lines ${alias}`;

/** `sale_responsibilities <alias>`: a credit sale's payer responsibilities. */
export const saleResponsibilitiesRelationSql = (alias: string): string => `sale_responsibilities ${alias}`;

/** `sale_voids <alias>`: the voids, a `reversal` posting source. */
export const saleVoidsRelationSql = (alias: string): string => `sale_voids ${alias}`;

/** `sale_refunds <alias>`: the refunds, a `reversal` posting source. */
export const saleRefundsRelationSql = (alias: string): string => `sale_refunds ${alias}`;

/** `sale_returns <alias>`: the returns, a `reversal` posting source. */
export const saleReturnsRelationSql = (alias: string): string => `sale_returns ${alias}`;
