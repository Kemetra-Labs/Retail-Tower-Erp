import { consoleOfferOpeningPartsAgain } from "@/lib/books-cutover-queries";
import { repairPosting } from "@/lib/erp-posting-repair-queries";
/**
 * RTV-91 hooks: the two things an owner can ask for on a failed opening batch.
 *
 * - `useOpeningLook`: asks for a supplier balance reading, which also lists the
 *   opening documents ERPNext holds, waits for it (every 5 seconds while one is
 *   open, one opened earlier included) and then reads the cutover again. The
 *   answer itself is only ever read from the cutover's `recovery`.
 * - `useOpeningPartRepair`: offers one failed part again (`repairPosting`), or
 *   every failed part at once (`consoleOfferOpeningPartsAgain`).
 *   Single-flight; the key is kept only to retry the same wish, unchanged since,
 *   after an unknown outcome, which a later refusal does not hide.
 */
import type { KeyedAttempt } from "@/lib/idempotency-key";
import { reuseOrNewKey } from "@/lib/idempotency-key";
import {
  type BalanceReading,
  getBalanceReading,
  requestBalanceReading,
} from "@/lib/purchasing-queries";
import { keepsWriteKey, leavesDoubt } from "@/lib/write-answer";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { BooksCutoverRead } from "./booksCutoverLogic";
import {
  type LookRequest,
  type PartAnswer,
  type PartSent,
  classifyLookRequest,
  classifyOfferAll,
  classifyPartAnswer,
  lookUnanswered,
} from "./openingRecovery";
import { cutoverKey } from "./useBooksCutover";

const LOOK_POLL_MS = 5_000;
const LOOK_RETRIES = 2;

export interface OpeningLook {
  ask: () => void;
  asking: boolean;
  /** When the check now awaited was asked for; undefined when none is. */
  awaited: string | undefined;
  /** A check is open, but whether it ended could not be read. */
  lost: boolean;
  /** The last check that ended here: when it was asked for, and whether it ended without an answer that counts. */
  ended: { requestedAt: string; missed: boolean } | undefined;
  /** The answer to the last press. */
  request: LookRequest | undefined;
}

export function useOpeningLook(tenantId: string): OpeningLook {
  const queryClient = useQueryClient();
  const attempt = useRef<KeyedAttempt | null>(null);
  const [ended, setEnded] = useState<OpeningLook["ended"]>();
  const lookKey = ["books-look", tenantId] as const;
  const query = useQuery({
    queryKey: lookKey,
    queryFn: async (): Promise<BalanceReading> => {
      const res = await getBalanceReading();
      if (res.status !== 200 || !res.data) throw new Error("opening-look");
      return res.data;
    },
    retry: LOOK_RETRIES,
    // A read that keeps failing ends the wait; pressing again picks an open check up.
    refetchInterval: ({ state }) =>
      state.status !== "error" && state.data?.requestedAt ? LOOK_POLL_MS : false,
  });
  const open = query.data?.requestedAt ?? undefined;
  const lost = query.isError && open !== undefined;
  const awaited = lost ? undefined : open;

  const before = useRef<string | undefined>(undefined);
  const presses = useRef(0);
  useEffect(() => {
    const was = before.current;
    before.current = open;
    if (was === undefined || was === open) return;
    // That check is over: the next press is a new wish, and the old key would only replay its answer.
    attempt.current = null;
    const pressed = presses.current;
    void queryClient.invalidateQueries({ queryKey: cutoverKey(tenantId) }).then(() => {
      // Pressed again meanwhile: that press has its own answer, which this one must not hide.
      if (presses.current !== pressed) return;
      // Judged once, here: a check that counted does not become a missed one when it expires.
      const read = queryClient.getQueryData<BooksCutoverRead>(cutoverKey(tenantId));
      const missed = read?.kind === "ok" && lookUnanswered(was, read.cutover);
      setEnded({ requestedAt: was, missed });
    });
  }, [open, queryClient, tenantId]);

  const mutation = useMutation({
    mutationFn: async (): Promise<LookRequest> => {
      const current = reuseOrNewKey(attempt.current, "look");
      attempt.current = current;
      let answer: LookRequest;
      try {
        const res = await requestBalanceReading(current.key);
        answer = classifyLookRequest(res);
        if (answer.kind === "asked" && res.data) queryClient.setQueryData(lookKey, res.data);
      } catch {
        answer = { kind: "failed" };
      }
      if (!keepsWriteKey(answer)) attempt.current = null;
      // Without an answer a check may be open all the same.
      if (answer.kind !== "asked") void queryClient.invalidateQueries({ queryKey: lookKey });
      return answer;
    },
  });
  return {
    ask: () => {
      presses.current += 1;
      setEnded(undefined);
      mutation.mutate();
    },
    asking: mutation.isPending,
    awaited,
    lost,
    ended,
    request: mutation.data,
  };
}

type PartPress = Omit<PartSent, "answer" | "earlierUnknown">;

/** The answers the server recorded: they settle an earlier press of the same part too. */
const RECORDED_KINDS: ReadonlySet<string> = new Set(["queued", "unchanged", "stillFailing"]);

export interface OpeningPartRepair {
  send: (press: PartPress) => void;
  /** What is being sent: a part, or `null` for every refused part. */
  pending: string | null | undefined;
  sent: PartSent | undefined;
}

/** `onAnswered` runs once the status that follows an answer is on screen. */
export function useOpeningPartRepair(tenantId: string, onAnswered: () => void): OpeningPartRepair {
  const queryClient = useQueryClient();
  const attempt = useRef<KeyedAttempt | null>(null);
  /** The presses whose result is still unknown. */
  const doubts = useRef(new Set<string>());
  // A ref, not state: a second click before the re-render must not send twice.
  const busy = useRef(false);
  const mutation = useMutation({
    mutationFn: async (press: PartPress): Promise<PartSent> => {
      const { workItemRef, batchId, lastChangedAt } = press;
      // A part refused once more is a new wish: the old key would only replay the old answer.
      const fingerprint = `${workItemRef ?? `all ${batchId}`}|${lastChangedAt}`;
      const current = reuseOrNewKey(attempt.current, fingerprint);
      attempt.current = current;
      let answer: PartAnswer;
      try {
        answer =
          workItemRef === null
            ? classifyOfferAll(
                await consoleOfferOpeningPartsAgain(tenantId, batchId ?? "", current.key),
              )
            : classifyPartAnswer(await repairPosting(workItemRef, current.key));
      } catch {
        answer = { kind: "failed" };
      }
      if (!keepsWriteKey(answer)) attempt.current = null;
      const recorded = RECORDED_KINDS.has(answer.kind);
      const earlierUnknown = !recorded && doubts.current.has(fingerprint);
      if (leavesDoubt(answer)) doubts.current.add(fingerprint);
      else if (recorded) doubts.current.delete(fingerprint);
      return { ...press, answer, earlierUnknown };
    },
    onSettled: () => {
      busy.current = false;
      void queryClient
        .invalidateQueries({ queryKey: cutoverKey(tenantId) })
        .then(() => requestAnimationFrame(onAnswered));
    },
  });
  return {
    send: (press) => {
      if (busy.current) return;
      busy.current = true;
      mutation.mutate(press);
    },
    pending: mutation.isPending ? mutation.variables.workItemRef : undefined,
    sent: mutation.data,
  };
}
