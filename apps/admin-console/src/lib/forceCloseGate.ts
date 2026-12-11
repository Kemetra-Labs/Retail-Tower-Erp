/**
 * RT-1440 (U1) the gates of the close-without-a-count next step, moved here by RT-1799 (N5b) so
 * VNext's device page can show the same classic link (D4) under the same rule. Pure, no React.
 * `canForceClose` only decides whether the control is SHOWN; the server decides everything else.
 */

const ALLOWED_ROLES: ReadonlySet<string> = new Set(["owner", "tenant_admin"]);

/**
 * `isPlatformAdmin` is required, not defaulted, so a caller cannot forget it and silently keep the
 * pre-RT-1462 rule.
 */
export function canForceClose(
  roleCode: string | null | undefined,
  inSupportSession: boolean,
  isPlatformAdmin: boolean,
): boolean {
  if (isPlatformAdmin) return true;
  return !inSupportSession && typeof roleCode === "string" && ALLOWED_ROLES.has(roleCode);
}

/** The impact block codes that clear when the shift is closed (the decision record, S2). */
const SHIFT_BLOCK_CODES: ReadonlySet<string> = new Set([
  "unresolved_cash_session",
  "unresolved_custody_exception",
]);

export function blockedByOpenShift(blockCode: string | null): boolean {
  return blockCode !== null && SHIFT_BLOCK_CODES.has(blockCode);
}
