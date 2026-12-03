/**
 * RT-1696 — the closes source of `msh-pack/1`: one close (`consoleGetShiftClose`, T-S1) and the
 * closes of a store-local day (`consoleListShiftCloses`, T-S2..T-S4), read in process with the
 * caller's own session context, so the reads apply the caller's store scope and RLS themselves.
 *
 *   one close  asOf = its `receivedAt` (server clock; the row is append-only). `closedAt` and
 *              `openedAt` are the POS clock (`pos_clock`).
 *   a day      per selected store: the store-local window (O-S4, `local_date_window`), then ONE page
 *              of at most 200 closes. asOf = the server instant read BEFORE the first page
 *              (`readStartedAt`, the interim rule O-S1: a lower bound, `includes_closes_received_by`).
 *              Another page, or more rows than an answer lists, is `truncated_list` and declines a
 *              conclusive reading. Rows are never counted, summed or compared (SG-6).
 *
 * Copied: the cash-up figures as recorded (exact-decimal text), the close kind, the server-derived
 * policy band and approval tri-states, the approver check status, the frozen policy value, movement
 * kind / reason / amount. NEVER copied (AI-10, G-S7): a user id, the free text `forcedReason` (only
 * whether one was recorded) and a movement `note`.
 */
import {
  ShiftCloseNotFoundError,
  StoreNotInScopeError,
  type ShiftCloseDetail,
  type ShiftCloseListFilters,
  type ShiftClosesReadService,
  type ShiftCloseSummary,
} from "../../shift-closes/shift-closes.module";
import { markTruncated, putFact, type Built, type ReadCtx } from "./msh.built";
import { MSH_CLOSES_PAGE_SIZE, MSH_LIST_ROWS, type MshTemplateId } from "./msh.constants";
import type { StoreDays } from "./msh.days";
import { varianceDirectionOf } from "./msh.pack";
import { refOf, type MshNs } from "./msh.refs";

export type ClosesReads = Pick<ShiftClosesReadService, "list" | "get">;

const MONEY_FIELDS = ["openingFloat", "cashSalesTotal", "cashRefundsTotal", "payInTotal", "payOutTotal", "expectedCash", "countedCash", "variance"] as const;

/** The notices a recorded close raises, whatever the template. */
function closeNotices(built: Built, close: ShiftCloseSummary): void {
  if (close.closeKind === "forced") built.notices.push("forced_close");
  if (close.frozenPolicy === null) built.notices.push("policy_unknown");
  else if (close.frozenPolicy.policyFlags.length > 0) built.notices.push("policy_flagged");
  if (close.approverCheck.reason === "check_unavailable") built.notices.push("approver_check_pending");
}

/** The allowlisted facts of one close under `<ns>:<store>:<shift>:`. */
function putClose(built: Built, ns: MshNs, close: ShiftCloseSummary, full: boolean): void {
  const at = (path: string): string => refOf(ns, close.storeId, `${close.shiftId}:${path}`);
  putFact(built, at("storeId"), { value: close.storeId, unit: "ref" });
  putFact(built, at("currencyCode"), { value: close.currencyCode, unit: "code" });
  putFact(built, at("closedAt"), { value: close.closedAt, unit: "time" });
  putFact(built, at("closeKind"), { value: close.closeKind, unit: "state", enum: "close_kind" });
  for (const field of full ? MONEY_FIELDS : (["expectedCash", "countedCash", "variance"] as const)) {
    putFact(built, at(field), { value: close[field], unit: "money" });
  }
  // The direction is READ from the sign of the recorded string, never computed from the amounts.
  putFact(built, at("varianceDirection"), { value: varianceDirectionOf(close.variance), unit: "state", enum: "variance_direction" });
  putFact(built, at("approvalRequiredByPolicy"), { value: close.approvalRequiredByPolicy, unit: "state", enum: "tri_state" });
  putFact(built, at("approvalMissing"), { value: close.approvalMissing, unit: "state", enum: "tri_state" });
  closeNotices(built, close);
  if (!full) return;
  putFact(built, at("saleCount"), { value: close.saleCount, unit: "count" });
  putFact(built, at("receivedAt"), { value: close.receivedAt, unit: "time" });
  putFact(built, at("approverCheck.status"), { value: close.approverCheck.status, unit: "state", enum: "approver_check" });
  putFact(built, at("forcedReasonRecorded"), { value: String(close.forcedReason !== null), unit: "state", enum: "flag" });
  const policy = close.frozenPolicy?.policyValue;
  if (policy !== undefined) {
    putFact(built, at("frozenPolicy.policyValue.mode"), { value: policy.mode, unit: "state", enum: "policy_mode" });
    if (policy.mode === "limit") {
      putFact(built, at("frozenPolicy.policyValue.limitAmount"), { value: policy.limitAmount, unit: "money" });
      putFact(built, at("frozenPolicy.policyValue.currencyCode"), { value: policy.currencyCode, unit: "code" });
    }
  }
}

function putMovements(built: Built, close: ShiftCloseDetail): void {
  close.cashMovements.forEach((m, i) => {
    const at = (path: string): string => refOf("shd", close.storeId, `${close.shiftId}:movement:${String(i)}:${path}`);
    putFact(built, at("kind"), { value: m.kind, unit: "state", enum: "movement_kind" });
    putFact(built, at("reasonCode"), { value: m.reasonCode, unit: "state", enum: "reason_code" });
    putFact(built, at("amount"), { value: m.amount, unit: "money" });
  });
}

/** T-S1: the one close of the page. Absent, foreign, out of scope or outside the selected stores is the 404. */
export async function readClose(reads: ClosesReads, rc: ReadCtx): Promise<void> {
  const shiftId = rc.request.shiftId;
  if (shiftId === undefined) throw new Error("T-S1 needs the shift of the page");
  let close: ShiftCloseDetail;
  try {
    close = await reads.get({ tenantId: rc.tenantId, context: rc.context }, shiftId);
  } catch (err) {
    if (err instanceof ShiftCloseNotFoundError || err instanceof StoreNotInScopeError) rc.stop("not_found");
    throw err;
  }
  // Refuse, never narrow (RT-1538): a selected store list must hold the shift's store.
  if (rc.request.storeIds.length > 0 && !rc.request.storeIds.includes(close.storeId)) rc.stop("not_found");
  const built = rc.built;
  built.sources.push({ ns: "shd", asOf: close.receivedAt, readAt: rc.now(), complete: true, pagesRead: 1, rowsReturned: null });
  putClose(built, "shd", close, true);
  putFact(built, refOf("shd", close.storeId, `${close.shiftId}:openedAt`), { value: close.openedAt, unit: "time" });
  putMovements(built, close);
  built.notices.push("received_only", "pos_clock");
  built.gaps.push("SG-1", "SG-3");
}

function filtersOf(templateId: MshTemplateId): Pick<ShiftCloseListFilters, "approvalRequired" | "closeKind"> {
  if (templateId === "T-S3") return { approvalRequired: "yes" };
  if (templateId === "T-S4") return { closeKind: "forced" };
  return {};
}

/** T-S2..T-S4: the closes of the store-local day at each selected store (one page each). */
export async function readCloses(reads: ClosesReads, days: StoreDays, rc: ReadCtx, templateId: MshTemplateId): Promise<void> {
  const { dateRef, storeIds } = rc.request;
  if (dateRef === undefined || storeIds.length === 0) throw new Error("a closes list needs a day and a store");
  const built = rc.built;
  const started: string[] = [];
  const currencies = new Set<string>();
  let complete = true;
  let rows = 0;
  for (const storeId of storeIds) {
    // sequential: each read is its own tenant transaction, in the order the stores were selected.
    const day = await days.windowOf(rc.tenantId, storeId, dateRef);
    if (day === null) rc.stop("not_found");
    started.push(rc.now());
    let page;
    try {
      page = await reads.list({
        tenantId: rc.tenantId,
        context: rc.context,
        filters: { storeId, closedFrom: day.from, closedTo: day.to, ...filtersOf(templateId) },
        cursor: null,
        limit: MSH_CLOSES_PAGE_SIZE,
      });
    } catch (err) {
      if (err instanceof StoreNotInScopeError) rc.stop("not_found");
      throw err;
    }
    putFact(built, refOf("shc", storeId, "window:localDate"), { value: day.localDate, unit: "date" });
    putFact(built, refOf("shc", storeId, "window:from"), { value: day.from, unit: "time" });
    putFact(built, refOf("shc", storeId, "window:to"), { value: day.to, unit: "time" });
    rows += page.items.length;
    if (page.nextCursor !== null || page.items.length > MSH_LIST_ROWS) {
      complete = complete && page.nextCursor === null;
      markTruncated(built);
    }
    for (const close of page.items.slice(0, MSH_LIST_ROWS)) {
      putClose(built, "shc", close, false);
      currencies.add(close.currencyCode);
    }
  }
  built.sources.push({ ns: "shc", asOf: [...started].sort()[0] ?? null, readAt: rc.now(), complete, pagesRead: storeIds.length, rowsReturned: rows });
  built.notices.push("received_only", "close_may_be_pending", "local_date_window", "pos_clock", "includes_closes_received_by");
  if (currencies.size > 1) built.notices.push("multi_currency");
  built.gaps.push("SG-1", "SG-4", "SG-6", "SG-7");
}
