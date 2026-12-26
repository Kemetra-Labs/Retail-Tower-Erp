/**
 * audit-action-kinds.ts — the code-owned action-kind registry (RT-567 D-1,
 * RT-687).
 *
 * Every audit `action` has a `kind`:
 *   - `read`   — the audited request only returned data; no business or
 *                session state changed (list/read/pull requests).
 *   - `change` — anything else: a state change, a security or session event,
 *                a rejected attempt.
 *
 * The kind is DERIVED from `action` at read time and never stored, so
 * historical rows are classified without a migration or backfill.
 *
 * Rules
 * -----
 *   - D-2: an action not in `READ_ACTION_CODES` is `change`. Hiding an
 *     unclassified event from an audit view is the worse failure.
 *   - D-3: entries are never removed. Audit rows are append-only (0034), so a
 *     code whose route is gone still needs its kind for old rows. Move a
 *     retired code onto `RETIRED_READ_CODES` instead of deleting it.
 *
 * The drift guard (`test/audit/audit-action-kinds.drift.spec.ts`) sweeps the
 * real AppModule: every `GET` `@Auditable` code must be here, no non-`GET`
 * code may be, and every code here must be a live `GET` `@Auditable` code or
 * on `RETIRED_READ_CODES`.
 */

export const AUDIT_ACTION_KINDS = ["read", "change"] as const;
export type AuditActionKind = (typeof AUDIT_ACTION_KINDS)[number];

/** `read` codes whose `@Auditable` route still exists. Sorted. */
const LIVE_READ_CODES = [
  // RTV-144: the cash differences of the stores in scope.
  "cash_differences.read",
  "cash_variance_policy.device_read",
  "cash_variance_policy.store_read",
  "cash_variance_policy.store_revisions_listed",
  "cash_variance_policy.tenant_read",
  "cash_variance_policy.tenant_revisions_listed",
  // RT-1837: the console per-cashier exception summary.
  "cashier_exceptions.summary_read",
  // RTV-82: the stores whose last full day is out of pattern.
  "unusual_results.read",
  "catalog.deltas.read",
  "catalog.snapshot.read",
  // RTV-167: the console sales by product and payment type.
  "console_sales.by_product_read",
  // RT-1053: the console sales by store.
  "console_sales.by_store_read",
  "console_sales.change_read",
  "console_sales.detail_read",
  "console_sales.listed",
  // RT-649: the console sales summary.
  "console_sales.summary_read",
  // RT-719: the fleet baseline read.
  "devices.fleet_baseline_read",
  "devices.impact_read",
  "devices.listed",
  "devices.read",
  "erpnext.bin_view.pulled",
  "erpnext.postings.pulled",
  // RT-1288: the ERP-origin stock import feed. The pull returns the feed and
  // also opens and closes the import runs that back it (feed maintenance); it
  // changes no business data, which only the report does.
  "erpnext.stock_import.pulled",
  "erpnext_reconciliation.backlog.listed",
  "erpnext_reconciliation.expired_held.listed",
  "erpnext_sync_ops.posting_backlog.listed",
  "erpnext_sync_ops.reconciliation_runs.listed",
  "erpnext_sync_ops.summary.read",
  // RT-1577: the POS store-availability snapshot.
  "inventory_availability.snapshot.read",
  // RT-449 PR 2: the POS inventory safety feed.
  "inventory_safety.deltas.read",
  "inventory_safety.snapshot.read",
  // RT-1695: the Console lost-demand summary (the POS capture is a change).
  "lost_demand.summary_read",
  // RT-1337: the Console offer reads (the preview is a POST and is not a read).
  "offers.listed",
  "offers.read",
  "offers.versions_listed",
  "pairing_codes.listed",
  // RT-1063: the console people-name read (RT-968).
  "people.names_read",
  // RT-548 / RT-689: the POS readSale.
  "pos_sales.detail_read",
  // RT-787: the POS return reads (RT-490 R-8).
  "pos_sales.return_read",
  "pos_sales.returns_listed",
  "sale_history.detail_read",
  "sale_history.listed",
  "sale_sync_ops.audit_timeline.read",
  "sale_sync_ops.needs_repair.listed",
  // RT-1312 Phase 3(b): the Console quarantine list and read (the write-off is a change).
  "sale_sync_ops.quarantine.listed",
  "sale_sync_ops.quarantine.read",
  "sale_sync_ops.status.read",
  "settlement.payer_account.listed",
  "shift_closes.listed",
  "shift_closes.read",
  // RT-473 S2: the tenant logo reads (Console and POS).
  "tenant.branding.device_read",
  "tenant.logo.read",
  // RT-1702: the books cutover read.
  "books_cutover.read",
  // RTV-127: the open purchases from before the books start.
  "books_cutover.older_purchases_read",
  // RTV-81: the books start date read.
  "books_start.read",
  // RTV-166: the store's receipt details.
  "store_receipt_details.device_read",
  "store_receipt_details.store_read",
  // RT-1694: the tenant VAT registration switch.
  "tenant_vat_setting.read",
  "tenant_vat_setting.revisions_listed",
  // RT-451 S1: the POS lot lookup.
  "tracked_lots.listed",
  // RT-1108: the Console voucher reads.
  "vouchers.listed",
  "vouchers.read",
] as const;

/**
 * `read` codes whose route was removed (D-3). Kept so historical rows keep
 * their kind. Adding a code here is a review decision: the drift guard
 * accepts it without a live route.
 */
export const RETIRED_READ_CODES: readonly string[] = [
  // RT-422: the spec-035 receivable reads; the routes left with the A/R ledger.
  "settlement.receivable.listed",
  "settlement.receivable.read",
];

/** Every `read` code, live and retired. */
export const READ_ACTION_CODES: readonly string[] = [
  ...LIVE_READ_CODES,
  ...RETIRED_READ_CODES,
];

const READ_SET: ReadonlySet<string> = new Set(READ_ACTION_CODES);

/** The kind of `action`. Unregistered codes are `change` (D-2). */
export function kindOf(action: string): AuditActionKind {
  return READ_SET.has(action) ? "read" : "change";
}
