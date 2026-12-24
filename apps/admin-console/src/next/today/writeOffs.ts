/** RTV-30 the write-off read as Today's two "Needs you" sources. No React, no fetch. */
import { pageCount } from "@/attention/overviewLogic";
import type { WriteOffsFound } from "@/attention/todayPanels";
import type { PanelState } from "@/attention/usePanelQuery";
import { daysBetween } from "@/stock-core/writeOffLogic";
import type { Reading } from "./queue";

export function writeOffReadings(
  state: PanelState<WriteOffsFound>,
  nowMs: number,
): { writeoffs: Reading; writeoffsExpired: Reading } {
  if (state.status !== "ready") {
    const both: Reading =
      state.status === "error"
        ? { status: "error", requestId: state.requestId, retry: state.retry }
        : { status: state.status };
    return { writeoffs: both, writeoffsExpired: both };
  }
  const f = state.data;
  const days = f.oldestAt ? daysBetween(new Date(f.oldestAt).getTime(), nowMs) : undefined;
  return {
    writeoffs: {
      status: "ready",
      count: f.count,
      storeIds: f.storeIds,
      partial: f.partial,
      waiting: { days, blocked: f.blocked },
    },
    // The read names no store for the expired ones, unless it was made for one.
    writeoffsExpired: {
      status: "ready",
      count: pageCount(f.ownExpired, null),
      storeIds: f.ownExpired > 0 && f.readStoreId ? [f.readStoreId] : [],
      partial: f.ownExpired > 0 && !f.readStoreId,
    },
  };
}
