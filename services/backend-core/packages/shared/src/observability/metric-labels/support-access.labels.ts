/**
 * Support access: RTV-58. REPORT-ONLY: one count per platform staff request
 * admitted in a tenant while the mode is `report`. `class` is the closed set of
 * support access classes; `route` is the route template;
 * `grant` is `held`, `none`, `unknown` or `not_checked`. NEVER a user, tenant,
 * store or concrete path label.
 *
 * The notice counter is the worker's: one per notice handled, by `outcome`
 * (`sent`, `failed`, `skipped`).
 */
export const METRIC_LABELS: Readonly<Record<string, readonly string[]>> = {
  support_access_request_total: ["class", "route", "grant"],
  support_access_notice_total: ["outcome"],
};
