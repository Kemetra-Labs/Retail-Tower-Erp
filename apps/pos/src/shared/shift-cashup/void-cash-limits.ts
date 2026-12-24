/**
 * RTV-101 — how much void cash one shift close can state (`pos-shifts.openapi.yaml`:
 * `cashVoidPayouts` and `cashVoidExceptions`). The till refuses to START a payout, or to record an
 * exception, past these limits: a close over them could never be sent.
 * An unsettled payout counts as an exception too: that may be the only way left to settle it, and
 * the shift cannot close before it is settled.
 */
export const CASH_VOID_PAYOUTS_MAX = 500;
export const CASH_VOID_EXCEPTIONS_MAX = 50;
