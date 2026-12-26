/**
 * RT-1358 / RTV-162 — the locale of a new tenant: the one place that says an Egyptian shop uses EGP.
 * ERP provisioning sends it to ERPNext, and both tenant creation paths write its currency. The column
 * default of `tenants.default_currency_code` is still `USD` (migration 0007), so a creation path must
 * set the currency itself.
 */
export const LOCALE_V1 = { country: "EG", currency: "EGP", timezone: "Africa/Cairo" } as const;
