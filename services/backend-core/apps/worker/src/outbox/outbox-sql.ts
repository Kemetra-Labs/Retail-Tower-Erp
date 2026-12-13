/**
 * RT-1551 — the worker's `outbox_events` relation as a SQL fragment, for the ERP posting intent re-drive, whose
 * evidence rule (no live event, at least one dead-lettered) is a subquery of the statement that selects the sources
 * to re-emit. The outbox owns `outbox_events` (module-map.json); every use outside the outbox is listed in
 * `apps/api/test/catalog/sales/sql-fragment-inventory.unit.spec.ts`.
 */

/** `outbox_events <alias>`: the outbox, under the caller's tenant RLS. */
export const outboxEventsRelationSql = (alias: string): string => `outbox_events ${alias}`;
