/**
 * RTV-111: whether this release may send drawer cash facts to ERPNext at all. Injected, so the specs can run the finished
 * rules; not an environment variable, so no deployment can switch it on. `false` everywhere, the lab included, until the
 * accounts are confirmed by an accountant and a rejected entry can be sent again (RTV-111 slices A5 and A6).
 *
 * It decides new shifts only: a shift already stored as posting keeps posting, so its facts are never split.
 */
export const DRAWER_CASH_POSTING = Symbol("DRAWER_CASH_POSTING");
export const DRAWER_CASH_POSTING_DEFAULT = false;
