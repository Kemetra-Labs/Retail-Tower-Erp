/** RTV-30 one write-off request as the RTV-28 API answers it, for the screen tests. */
export const CAIRO = "0190f000-0000-7000-8000-0000000007a1";
export const ALEX = "0190f000-0000-7000-8000-0000000007a2";
export const OIL = "0190f000-0000-7000-8000-0000000007c1";
export const MILK = "0190f000-0000-7000-8000-0000000007c2";
export const BATCH_A = "0190f000-0000-7000-8000-0000000007f1";
export const ME = "0190f000-0000-7000-8000-0000000000a1";
export const SAMI = "0190f000-0000-7000-8000-0000000000a2";
export const LOC_MAIN = "0190f000-0000-7000-8000-0000000007d1";
export const R1 = "0190f000-0000-7000-8000-00000000e001";
export const R_NEW = "0190f000-0000-7000-8000-00000000e0ff";
export const MOVE = "0190f000-0000-7000-8000-00000000f001";

export function requestLine(over: Record<string, unknown> = {}) {
  return {
    lineNo: 1,
    kind: "event",
    tenantProductRef: OIL,
    productName: "Olive oil",
    stockLocationId: LOC_MAIN,
    inventoryStatus: "sellable",
    trackingIdentityId: null,
    trackingCode: null,
    quantity: "2.5000",
    stockingUnit: "kg",
    reason: "Broken bottles",
    occurredAt: "2026-12-20T09:00:00Z",
    unitPrice: null,
    currencyCode: null,
    lineValue: null,
    unknownValueCause: "unit",
    ...over,
  };
}

export function writeOff(over: Record<string, unknown> = {}) {
  return {
    id: R1,
    storeId: CAIRO,
    state: "pending",
    note: null,
    createdBy: SAMI,
    createdAt: "2026-12-20T10:00:00Z",
    expiresAt: "2027-01-19T10:00:00Z",
    approvalCause: "unknown_value",
    limit: { mode: "limit", limitAmount: "0.0000" },
    lines: [requestLine()],
    totalValue: null,
    replacesRequestId: null,
    decidedBy: null,
    decidedAt: null,
    decisionReason: null,
    blocks: [],
    overlaps: [],
    confirmedOverlapIds: [],
    callerMayApprove: true,
    callerRefusal: null,
    someoneElseCanApprove: true,
    ...over,
  };
}

export const listOf = (items: unknown[], over: Record<string, unknown> = {}) => ({
  items,
  nextCursor: null,
  waitingCount: items.length,
  blockedCount: 0,
  oldestWaitingAt: null,
  ownExpiredCount: 0,
  ...over,
});
