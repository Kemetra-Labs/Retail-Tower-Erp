import type { ShiftStatusView } from '../../../../shared/shift-cashup/types';

/** Proof fixtures: nothing in flight at the drawer. */
export const NO_DRAWER_ACTIVITY: ShiftStatusView['pendingDrawerActivity'] = {
  refundPayouts: 0,
  voidPayouts: 0,
  unfinalizedSales: 0,
  heldPayments: 0,
  heldCashMinor: 0,
};
