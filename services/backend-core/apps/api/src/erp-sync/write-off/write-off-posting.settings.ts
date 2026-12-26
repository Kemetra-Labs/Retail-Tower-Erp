/**
 * RTV-32: whether this release may send hand write-offs to ERPNext at all. Injected, so the specs can run the finished
 * rules; not an environment variable, so no deployment can switch it on. `false` everywhere, the lab included, until an
 * accountant has named the account and what must go with the entry (RTV-31).
 *
 * It decides new movements only: one already recorded as waiting keeps posting.
 */
export const WRITE_OFF_POSTING = Symbol("WRITE_OFF_POSTING");
export const WRITE_OFF_POSTING_DEFAULT = false;
