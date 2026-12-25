/**
 * The public surface of `pos-shifts` (RT-1453): the only file other api modules import (besides
 * `pos-shifts.module.ts`). Everything else in this directory is internal. Add an export here
 * when another module needs it; a port that touches the database takes the caller's `PoolClient`.
 * `tools/module-boundaries` enforces this.
 */
export { countStoreOpenShifts, listStoreOpenShifts, openShiftStoreIds, readStoreOpenShifts } from "./open-shifts";
export { ShiftCashUpError } from "./shift-cash-up.errors";
export { standingFinding } from "./shift-close-approver";
export { ShiftStoreUserReader } from "./shift-store-user";
export type { ApproverStanding } from "./shift-store-user";
export type { ShiftWriteResult } from "./shift-cash-up.service";
export { readMovementToPost, type DrawerCashFact } from "./drawer-cash-fact";
export { SHIFT_DRAWER_POSTINGS, type DrawerCashFactRef, type ShiftDrawerPostings } from "./shift-drawer-postings.port";
export { previewFingerprint, readForceCloseFacts } from "./shift-force-close.facts";
export type { ForceCloseFacts } from "./shift-force-close.facts";
export { ShiftForceCloseRepository, stuckBlockers } from "./shift-force-close.repository";
export type { StoreShiftRow, StuckVerdict } from "./shift-force-close.repository";
export { STUCK_THRESHOLD_MINUTES, ShiftForceCloseService } from "./shift-force-close.service";
export type { ConsoleForceClosedShiftProjection } from "./shift-force-close.service";
export { SHIFT_REFUND_SETTLEMENTS } from "./shift-refund-settlements.port";
export type {
  RefundSettlementRow,
  SettlementShift,
  ShiftRefundSettlementReader,
  VoidCashSaleRow,
} from "./shift-refund-settlements.port";
export { exceptionFindings, payoutFindings } from "./shift-void-cash";
export type { VoidCashFinding } from "./shift-void-cash";
export { readVoidCashLines, readVoidClaims, reusedApprovals, voidCashToCheckSql } from "./shift-void-cash.repository";
export type { VoidCashLineRow } from "./shift-void-cash.repository";
