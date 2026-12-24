/**
 * RTV-101 — how much void cash one shift close can state (`pos-shifts.openapi.yaml`:
 * `cashVoidPayouts` and `cashVoidExceptions`). The till refuses to START a payout, or to record an
 * exception, past these limits: a close over them could never be sent.
 */
export const CASH_VOID_PAYOUTS_MAX = 500;
export const CASH_VOID_EXCEPTIONS_MAX = 50;
