/**
 * RTV-30 approve several: one approve call per request, one after another, each with its own key
 * (the same one its page would use). One failure does not stop the rest; a 401 does. A long wait
 * pauses, "Stop" ends after the current one, and leaving the page stops before the next call.
 */
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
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
/** How often one request is put off (429, 425) before the run stops waiting for it. */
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
  transfer_changed: "blocked",
  return_no_longer_possible: "blocked",
  adjustment_overlap_unconfirmed: "overlap",
};
const BY_STATUS: Readonly<Record<number, ApproveOutcome>> = { 403: "notAllowed", 404: "notFound" };

function outcomeOf(answer: Exclude<WriteOffAnswer, { kind: "wait" }>): ApproveOutcome {
  if (answer.kind === "done") return "approved";
  if (answer.kind === "notKnown") return "notKnown";
  return BY_CODE[answer.code ?? ""] ?? BY_STATUS[answer.status] ?? "refused";
}

type Sent =
  | { pause: number }
  /** Told to stop before this one was looked at: it stays "not sent". */
  | { halted: true }
  /** `wait`: the server also asked for this many seconds before anything else. */
  | { answer: Exclude<WriteOffAnswer, { kind: "wait" }>; wait?: number };

/** Sits out the server's wait, leaving early when told to stop. */
async function sitOut(seconds: number, halted: () => boolean): Promise<void> {
  const until = Date.now() + seconds * 1000;
  while (!halted() && Date.now() < until) {
    await new Promise((done) => setTimeout(done, Math.min(200, until - Date.now())));
  }
}

/** A send put off again: what is left to say about it, or null to send it once more. */
function givenUp(seconds: number, waits: number, mayBeSaved: boolean): Sent | null {
  if (seconds <= AUTO_WAIT_SECONDS && waits <= MAX_WAITS) return null;
  if (!mayBeSaved) return { pause: seconds };
  const wait = seconds > AUTO_WAIT_SECONDS ? seconds : undefined;
  return { answer: { kind: "notKnown" }, wait };
}

/**
 * One request to its end: a short wait is sat out, a lost answer is sent once more. Nothing is
 * sent after being told to stop; a row the server may already have is then "not known".
 */
async function sendOne(
  send: () => Promise<WriteOffAnswer>,
  halted: () => boolean,
  /** An earlier send of this command got no answer (here or from the request's own page). */
  unanswered: boolean,
): Promise<Sent> {
  let waits = 0;
  let mayBeSaved = unanswered;
  let resent = false;
  for (;;) {
    const answer = await send();
    if (answer.kind === "wait") {
      mayBeSaved ||= Boolean(answer.busy);
      const seconds = answer.retryAfter ?? 0;
      waits += 1;
      const end = givenUp(seconds, waits, mayBeSaved);
      if (end) return end;
      await sitOut(seconds, halted);
    } else if (answer.kind === "notKnown" && !resent && !answer.signedOut) {
      resent = true;
      mayBeSaved = true;
    } else {
      return { answer };
    }
    if (halted()) return mayBeSaved ? { answer: { kind: "notKnown" } } : { halted: true };
  }
}

/** One row's approval, with whatever an earlier try of the same command left unanswered. */
function sendRow(
  qc: QueryClient,
  slot: string,
  { request, ids }: ApproveItem,
  halted: () => boolean,
): Promise<Sent> {
  const ref = { storeId: request.storeId, requestId: request.id };
  const store = storeOf(qc);
  return sendOne(
    () => sendKeyed(store, slot, sendApprove(ref), () => ids),
    halted,
    Boolean(store.held.get(slot)?.unknown),
  );
}

/** Where the run goes after a row. `more`: others are still to be sent. */
function nextStep(sent: Sent, more: boolean): "next" | "stop" | number {
  if ("pause" in sent) return sent.pause;
  if ("halted" in sent || signedOut(sent.answer)) return "stop";
  // With nothing left to send there is nothing to pause for.
  return sent.wait && more ? sent.wait : "next";
}

const signedOut = (answer: WriteOffAnswer): boolean =>
  (answer.kind === "refused" && answer.status === 401) ||
  (answer.kind === "notKnown" && Boolean(answer.signedOut));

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
  /** The rows of the run in hand, so "Continue" sends those and no others. */
  const queue = useRef<number[]>([]);
  // A layout effect: its cleanup runs as the page is removed. A plain effect's runs a task later,
  // and an answer that arrived in between would send the next approval from a page already left.
  useLayoutEffect(() => {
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
    queue.current = indices;
    const halted = () => stopped.current || left.current;
    setRun((r) => ({ rows: r?.rows ?? rows, phase: "running" }));
    let paused: number | undefined;
    try {
      paused = await inTurn(indices, halted, async (index) => {
        const row = rows[index];
        if (!row) return "stop";
        const sent = await sendRow(qc, approveSlot(tenantId, userId, row.request.id), row, halted);
        if ("answer" in sent) {
          const { answer } = sent;
          const requestId = answer.kind === "refused" ? answer.requestId : undefined;
          set(index, { outcome: outcomeOf(answer), requestId });
        }
        return nextStep(sent, indices.indexOf(index) < indices.length - 1);
      });
    } finally {
      busy.current = false;
      setRun((r) => (r ? { ...r, phase: paused ? "paused" : "done", wait: paused } : r));
      invalidateAfterWrite(qc);
    }
  }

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
      if (run) {
        void go(
          run.rows,
          queue.current.filter((i) => !run.rows[i]?.outcome),
        );
      }
    },
    retry: (index: number) => {
      if (!run) return;
      set(index, { outcome: undefined });
      const rows = run.rows.map((row, i) => (i === index ? { ...row, outcome: undefined } : row));
      void go(rows, [index]);
    },
    close: () => setRun(null),
  };
}
