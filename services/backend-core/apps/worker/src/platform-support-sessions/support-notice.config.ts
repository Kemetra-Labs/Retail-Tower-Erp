/** RTV-58 — the support notice sweep's limits. Its switch is `supportNoticesEnabled` in `@data-pulse-2/shared`. */
export const SUPPORT_NOTICE_INTERVAL_MS = 60 * 1000;
/** Per tenant and tick, so one tenant's backlog cannot hold up the others. */
export const SUPPORT_NOTICE_MAX_PER_TENANT = 50;
/** No new send starts after this long in one tick; the rest is still due on the next one. */
export const SUPPORT_NOTICE_TICK_BUDGET_MS = 45 * 1000;
