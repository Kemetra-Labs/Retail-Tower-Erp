import type { ApiResult } from "@/lib/backend-envelope";
/**
 * RT-455 the governed tracking commands as one hook per form. One POST per
 * submit. The Idempotency-Key is held while the command is unchanged, so a
 * retry after no answer cannot record it twice; a recorded command, an edit or
 * a key conflict starts a new key. A recorded command invalidates the tracking
 * and inventory reads, so what the screen shows next is the server's answer,
 * never an optimistic edit. A thrown request (no response) is "failed": the
 * outcome is unknown, never success.
 */
import {
  type BindResolutionCommand,
  type CorrectExpiryCommand,
  type CreateInventoryRecallCommand,
  type PlaceQualityHoldCommand,
  type ReleaseTrackingHoldCommand,
  bindTrackingResolution,
  correctTrackingIdentityExpiry,
  createInventoryRecall,
  placeQualityHold,
  releaseTrackingHold,
} from "@/lib/tracking-queries";
import { WriteAttempts, withoutRefusal } from "@/lib/write-attempts";
import { WRITE_TIMEOUT_MS, withTimeout } from "@/lib/writeTimeout";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { type KeyedCommand, type WriteOutcome, classifyWrite, keyFor } from "./writeLogic";

// RT-1752 the write timeout lives in lib, shared with the transfer writes and VNext Stock.
export { WRITE_TIMEOUT_MS } from "@/lib/writeTimeout";

export interface GovernedWrite<C> {
  outcome: WriteOutcome | null;
  pending: boolean;
  /** Sends the command; resolves to the outcome it also stores. */
  submit: (command: C) => Promise<WriteOutcome>;
  /** Whether `command` is the one whose result is unknown: only then is a resend the same command. */
  holds: (command: C) => boolean;
  /** Clears a refusal. An unknown result stays: the command may have been recorded. */
  reset: () => void;
}

function useGovernedWrite<C>(
  send: (command: C, key: string, signal: AbortSignal) => Promise<ApiResult<unknown>>,
): GovernedWrite<C> {
  const qc = useQueryClient();
  const attempts = useRef(new WriteAttempts<KeyedCommand>());
  const [outcome, setOutcome] = useState<WriteOutcome | null>(null);
  const [pending, setPending] = useState(false);
  const submit = useCallback(
    async (command: C): Promise<WriteOutcome> => {
      const { key } = attempts.current.next(JSON.stringify(command), () => keyFor(null, command));
      setPending(true);
      setOutcome(null);
      let result: WriteOutcome;
      try {
        result = classifyWrite(
          await withTimeout((signal) => send(command, key, signal), WRITE_TIMEOUT_MS),
        );
      } catch {
        result = { kind: "failed" };
      }
      result = attempts.current.settle(result);
      setPending(false);
      setOutcome(result);
      if (result.kind !== "rejected") {
        // Recorded, or maybe recorded: the screens that would show it are read again. Not the
        // summary: no command here changes it, and the page waits for it, which would close this
        // form before its answer is read.
        void qc.invalidateQueries({
          predicate: ({ queryKey: k }) => k[0] === "tracking" && k[2] !== "summary",
        });
        void qc.invalidateQueries({ queryKey: ["inventory"] });
      }
      return result;
    },
    [qc, send],
  );
  const holds = useCallback((command: C) => attempts.current.holds(JSON.stringify(command)), []);
  const reset = useCallback(() => setOutcome(withoutRefusal), []);
  return { outcome, pending, submit, holds, reset };
}

const sendHold = (command: PlaceQualityHoldCommand, key: string, signal: AbortSignal) =>
  placeQualityHold(command, key, signal);
const sendRecall = (command: CreateInventoryRecallCommand, key: string, signal: AbortSignal) =>
  createInventoryRecall(command, key, signal);

export function usePlaceHold(): GovernedWrite<PlaceQualityHoldCommand> {
  return useGovernedWrite(sendHold);
}

export function useCreateRecall(): GovernedWrite<CreateInventoryRecallCommand> {
  return useGovernedWrite(sendRecall);
}

/** Release takes no key: releasing a released hold answers the recorded release. */
export function useReleaseHold(holdId: string): GovernedWrite<ReleaseTrackingHoldCommand> {
  const send = useCallback(
    (command: ReleaseTrackingHoldCommand, _key: string, signal: AbortSignal) =>
      releaseTrackingHold(holdId, command, signal),
    [holdId],
  );
  return useGovernedWrite(send);
}

export function useCorrectExpiry(identityId: string): GovernedWrite<CorrectExpiryCommand> {
  const send = useCallback(
    (command: CorrectExpiryCommand, key: string, signal: AbortSignal) =>
      correctTrackingIdentityExpiry(identityId, command, key, signal),
    [identityId],
  );
  return useGovernedWrite(send);
}

/** RT-455 part 2: bind existing identities to a sale's unresolved lines (owner only, one POST per submit). */
export function useBindResolution(saleId: string): GovernedWrite<BindResolutionCommand> {
  const send = useCallback(
    (command: BindResolutionCommand, key: string, signal: AbortSignal) =>
      bindTrackingResolution(saleId, command, key, signal),
    [saleId],
  );
  return useGovernedWrite(send);
}
