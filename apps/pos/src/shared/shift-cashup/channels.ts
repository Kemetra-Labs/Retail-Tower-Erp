/**
 * RT-17 slice 4 — `shiftCashup:*` IPC channel constants.
 *
 * The single source of truth for the preload bridge and the main-process
 * handlers. The handlers are registered only with
 * `POS_PULSE_FEATURE_SHIFT_CASHUP` on (default off). None of these channels is
 * on the locked-session allowlist (`src/main/ipc/session-lock-guard.ts`), so
 * every one is refused while the operator session is locked (default deny).
 */

export const SHIFT_CASHUP_IPC_CHANNELS = {
  OPEN: 'shiftCashup:open',
  PAY_IN: 'shiftCashup:payIn',
  PAY_OUT: 'shiftCashup:payOut',
  CLOSE: 'shiftCashup:close',
  STATUS: 'shiftCashup:status',
  // RT-17 slice 4 part 2: a signed-in manager sets their local PIN.
  ENROLL_MANAGER_PIN: 'shiftCashup:enrollManagerPin',
  // Review round 1: the approvers a close may name (handles and names only).
  LIST_ENROLLED_MANAGERS: 'shiftCashup:listEnrolledManagers',
  // RT-438: a signed-in manager revokes a manager PIN (their own or another's).
  REVOKE_MANAGER_PIN: 'shiftCashup:revokeManagerPin',
  // RT-1003: the cashier walked away from a blind count they had entered.
  ABANDON_COUNT: 'shiftCashup:abandonCount',
  // RTV-154: open the drawer to count the open shift's cash.
  OPEN_COUNT_DRAWER: 'shiftCashup:openCountDrawer',
  // RTV-155: print a shift slip.
  PRINT_SLIP: 'shiftCashup:printSlip',
} as const;

export type ShiftCashupIpcChannel =
  (typeof SHIFT_CASHUP_IPC_CHANNELS)[keyof typeof SHIFT_CASHUP_IPC_CHANNELS];
