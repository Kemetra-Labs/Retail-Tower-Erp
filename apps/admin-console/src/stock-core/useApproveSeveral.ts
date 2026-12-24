/**
 * RTV-30 approve several: one approve call per request, one after another, each with its own key
 * (the same one its page would use). One failure does not stop the rest; a 401 does. A long wait
 * pauses, "Stop" ends after the current one, and leaving the page stops before the next call.
 */
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  type WriteOffAnswer,
  approveSlot,
  invalidateAfterWrite,
  sendApprove,
  sendKeyed,
  storeOf,
} from "./useWriteOffs";

/** Longest wait the run sits out on its own; a longer one pauses it. */
const AUTO_WAIT_SECONDS = 60;
/** How often one request is put off (429, 425) before it is called not known. */
const MAX_WAITS = 3;

export type ApproveOutcome =
  | "approved"
  | "already"
  | "blocked"
  | "overlap"
  | "notAllowed"
  | "notFound"
  | "notKnown"
  | "refused";

export interface ApproveItem {
  request: WriteOffRequest;
  /** The overlap ids the person ticked for this one. */
  ids: string[];
}

export interface ApproveRow extends ApproveItem {
  outcome?: ApproveOutcome;
  requestId?: string;
}

export interface ApproveRun {
  rows: ApproveRow[];
  phase: "running" | "paused" | "done";
  /** Seconds the server asked to wait, when paused. */
  wait?: number;
}

const BY_CODE: Readonly<Record<string, ApproveOutcome>> = {
  write_off_request_not_pending: "already",
  adjustment_superseded: "blocked",
  adjustment_overlap_unconfirmed: "overlap",
};
const BY_STATUS: Readonly<Record<number, ApproveOutcome>> = { 403: "notAllowed", 404: "notFound" };

function outcomeOf(answer: Exclude<WriteOffAnswer, { kind: "wait" }>): ApproveOutcome {
  if (answer.kind === "done") return "approved";
  if (answer.kind === "notKnown") return "notKnown";
  return BY_CODE[answer.code ?? ""] ?? BY_STATUS[answer.status] ?? "refused";
}

type Sent = { pause: number } | { answer: Exclude<WriteOffAnswer, { kind: "wait" }> };

/** One request to its end: a short wait is sat out, a lost answer is sent once more. */
async function sendOne(send: () => Promise<WriteOffAnswer>): Promise<Sent> {
  let waits = 0;
  let resent = false;
  for (;;) {
    const answer = await send();
    if (answer.kind === "wait") {
      const seconds = answer.retryAfter ?? 0;
      if (seconds > AUTO_WAIT_SECONDS) return { pause: seconds };
      waits += 1;
      if (waits > MAX_WAITS) return { answer: { kind: "notKnown" } };
      await new Promise((done) => setTimeout(done, seconds * 1000));
    } else if (answer.kind === "notKnown" && !resent) {
      resent = true;
    } else {
      return { answer };
    }
  }
}

/** One row after another until told to stop; the seconds to wait when the server asked for long. */
async function inTurn(
  indices: readonly number[],
  halted: () => boolean,
  one: (index: number) => Promise<"next" | "stop" | number>,
): Promise<number | undefined> {
  for (const index of indices) {
    if (halted()) return undefined;
    const did = await one(index);
    if (did === "stop") return undefined;
    if (typeof did === "number") return did;
  }
  return undefined;
}

export function useApproveSeveral(tenantId: string | null, userId: string) {
  const qc = useQueryClient();
  const [run, setRun] = useState<ApproveRun | null>(null);
  const stopped = useRef(false);
  const left = useRef(false);
  const busy = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const set = (index: number, patch: Partial<ApproveRow>) =>
    setRun((r) =>
      r ? { ...r, rows: r.rows.map((row, i) => (i === index ? { ...row, ...patch } : row)) } : r,
    );

  /** Sends the rows at `indices` in order; the rest keep what they already say. */
  async function go(rows: ApproveRow[], indices: number[]): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    stopped.current = false;
    setRun((r) => ({ rows: r?.rows ?? rows, phase: "running" }));
    let paused: number | undefined;
    try {
      paused = await inTurn(
        indices,
        () => stopped.current || left.current,
        async (index) => {
          const row = rows[index];
          if (!row) return "stop";
          const { request, ids } = row;
          const ref = { storeId: request.storeId, requestId: request.id };
          const slot = approveSlot(tenantId, userId, request.id);
          const sent = await sendOne(() =>
            sendKeyed(storeOf(qc), slot, sendApprove(ref), () => ids),
          );
          if ("pause" in sent) return sent.pause;
          const { answer } = sent;
          const requestId = answer.kind === "refused" ? answer.requestId : undefined;
          set(index, { outcome: outcomeOf(answer), requestId });
          return answer.kind === "refused" && answer.status === 401 ? "stop" : "next";
        },
      );
    } finally {
      busy.current = false;
      setRun((r) => (r ? { ...r, phase: paused ? "paused" : "done", wait: paused } : r));
      invalidateAfterWrite(qc);
    }
  }

  const unsent = (rows: ApproveRow[]) => rows.flatMap((row, i) => (row.outcome ? [] : [i]));

  return {
    run,
    start: (items: ApproveItem[]) => {
      setRun({ rows: items, phase: "running" });
      void go(
        items,
        items.map((_, i) => i),
      );
    },
    stop: () => {
      stopped.current = true;
    },
    resume: () => {
      if (run) void go(run.rows, unsent(run.rows));
    },
    retry: (index: number) => {
      if (!run) return;
      set(index, { outcome: undefined });
      void go(run.rows, [index]);
    },
    close: () => setRun(null),
  };
}
