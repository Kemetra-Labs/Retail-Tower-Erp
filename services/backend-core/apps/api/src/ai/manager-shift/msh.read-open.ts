/**
 * RT-1696 — the open-shifts source of `msh-pack/1` (T-S5, T-S6): the tenant summary and one store's
 * open shifts, read in process. The route admits these templates only for an owner or tenant_admin
 * with all-store access (the reads' own gate, SG-5); the match refuses anyone else before any read.
 *
 *   asOf = the read's own `evaluatedAt` (the server `now()` of its transaction). A server view: a shift
 *   already closed on an offline till still reads open until its close drains (`open_shift_server_view`).
 *
 * Copied: the counts as returned, `truncated`, the stale threshold, and per shift `openedAt` (POS
 * clock), `ageMinutes`, `source`, `stale`, `eligible`. NEVER copied: the cashier (id and display name),
 * the terminal (id and label), the blockers' detail.
 */
import { ConsoleStoreNotFoundError, type ConsoleForceActionsService } from "../../console-force-actions/console-force-actions.module";
import { markTruncated, putFact, type ReadCtx } from "./msh.built";
import { MSH_OPEN_ROWS, MSH_SUMMARY_STORES } from "./msh.constants";
import { refOf, TENANT } from "./msh.refs";

export type OpenShiftReads = Pick<ConsoleForceActionsService, "listOpenShifts" | "summarizeOpenShifts">;

/** T-S5: the tenant's open shifts by verdict, per store. */
export async function readOpenSummary(reads: OpenShiftReads, rc: ReadCtx): Promise<void> {
  const body = await reads.summarizeOpenShifts(rc.tenantId);
  const built = rc.built;
  built.sources.push({ ns: "oss", asOf: body.evaluatedAt, readAt: rc.now(), complete: !body.truncated, pagesRead: 1, rowsReturned: body.stores.length });
  const at = (scope: string, path: string): string => refOf("oss", scope, path);
  putFact(built, at(TENANT, "evaluatedAt"), { value: body.evaluatedAt, unit: "time" });
  putFact(built, at(TENANT, "staleThresholdMinutes"), { value: body.staleThresholdMinutes, unit: "count" });
  putFact(built, at(TENANT, "openShiftCount"), { value: body.openShiftCount, unit: "count" });
  putFact(built, at(TENANT, "staleShiftCount"), { value: body.staleShiftCount, unit: "count" });
  putFact(built, at(TENANT, "eligibleShiftCount"), { value: body.eligibleShiftCount, unit: "count" });
  putFact(built, at(TENANT, "truncated"), { value: String(body.truncated), unit: "state", enum: "flag" });
  for (const store of body.stores.slice(0, MSH_SUMMARY_STORES)) {
    putFact(built, at(store.storeId, "storeId"), { value: store.storeId, unit: "ref" });
    putFact(built, at(store.storeId, "openShiftCount"), { value: store.openShiftCount, unit: "count" });
    putFact(built, at(store.storeId, "staleShiftCount"), { value: store.staleShiftCount, unit: "count" });
    putFact(built, at(store.storeId, "eligibleShiftCount"), { value: store.eligibleShiftCount, unit: "count" });
  }
  if (body.truncated || body.stores.length > MSH_SUMMARY_STORES) markTruncated(built);
  built.notices.push("open_shift_server_view");
  built.gaps.push("SG-5");
}

/** T-S6: the open shifts of the one selected store. */
export async function readOpenStore(reads: OpenShiftReads, rc: ReadCtx): Promise<void> {
  const storeId = rc.request.storeIds[0];
  if (storeId === undefined || rc.request.storeIds.length !== 1) throw new Error("T-S6 needs exactly one store");
  let body;
  try {
    body = await reads.listOpenShifts(rc.tenantId, storeId);
  } catch (err) {
    if (err instanceof ConsoleStoreNotFoundError) rc.stop("not_found");
    throw err;
  }
  const built = rc.built;
  built.sources.push({ ns: "osl", asOf: body.evaluatedAt, readAt: rc.now(), complete: true, pagesRead: 1, rowsReturned: body.items.length });
  putFact(built, refOf("osl", storeId, "evaluatedAt"), { value: body.evaluatedAt, unit: "time" });
  putFact(built, refOf("osl", storeId, "staleThresholdMinutes"), { value: body.staleThresholdMinutes, unit: "count" });
  for (const shift of body.items.slice(0, MSH_OPEN_ROWS)) {
    const at = (path: string): string => refOf("osl", storeId, `${shift.shiftId}:${path}`);
    putFact(built, at("openedAt"), { value: shift.openedAt, unit: "time" });
    putFact(built, at("ageMinutes"), { value: shift.ageMinutes, unit: "count" });
    putFact(built, at("source"), { value: shift.source, unit: "state", enum: "shift_source" });
    putFact(built, at("verdict.stale"), { value: String(shift.verdict.stale), unit: "state", enum: "flag" });
    putFact(built, at("verdict.eligible"), { value: String(shift.verdict.eligible), unit: "state", enum: "flag" });
    if (shift.source === "legacy") built.notices.push("legacy_shift");
  }
  if (body.items.length > MSH_OPEN_ROWS) markTruncated(built);
  built.notices.push("open_shift_server_view", "pos_clock");
  built.gaps.push("SG-5");
}
