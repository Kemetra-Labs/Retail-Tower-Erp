/** RT-372 shared test data: impact previews and lifecycle results. */
import { DEVICE_1, SHIFT_OPEN, USER_A } from "./device-fixtures";

export const NOW = "2026-10-17T10:00:00Z";

/** An impact preview for an active device with nothing in the way (verdict allowed). */
export function impact(over: Record<string, unknown> = {}) {
  return {
    deviceId: DEVICE_1,
    action: "revoke",
    revokeReason: "lost",
    trustState: "active",
    verdict: "allowed",
    blockCode: null,
    requires: [],
    openShift: null,
    custodyExceptionShiftId: null,
    cascade: { operatorSessionCount: 2, pendingPairingCodeCount: 1 },
    replacesDeviceId: null,
    replacedByDeviceId: null,
    evaluatedAt: NOW,
    ...over,
  };
}

/** The open shift block of a preview, `cash_up` with received facts by default. */
export function openShift(over: Record<string, unknown> = {}) {
  return {
    shiftId: SHIFT_OPEN,
    source: "cash_up",
    openedAt: "2026-10-17T07:30:00Z",
    openingCashierUserId: USER_A,
    cashFacts: {
      view: "server_received",
      receivedCount: 3,
      lastReceivedAt: "2026-10-17T09:40:00Z",
    },
    ...over,
  };
}
