/**
 * RT-455 / RT-1752 the fixed reason list of the governed tracking commands (`SafetyReasonCodeInput`,
 * TR-5); reads keep a pattern. Moved from `tracking/trackingLogic.ts`, which re-exports it.
 */
export const REASON_CODES = [
  "supplier_notice",
  "authority_notice",
  "label_misprint",
  "other",
] as const;
