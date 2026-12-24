import type { ApiResult } from "@/lib/backend-envelope";
/**
 * RT-455 the governed tracking commands as one hook per form. One POST per
 * submit. The Idempotency-Key is held while the command is unchanged, so a
 * retry after no answer cannot record it twice; a recorded command, an edit or
 * a key conflict starts a new key. A recorded command invalidates the tracking
 * and inventory reads, so what the screen shows next is the server's answer,
 * never an optimistic edit. A thrown request (no response) or a server failure
 * is "failed": the outcome is unknown, never success. Such a try is remembered
 * until a command is recorded (RTV-137), and the reads are refreshed so the
 * place the form says to check is current.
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
import {
  type Unconfirmed,
  type UnconfirmedTry,
  addUnconfirmed,
  unconfirmedOf,
} from "@/lib/write-outcome";
import { WRITE_TIMEOUT_MS, withTimeout } from "@/lib/writeTimeout";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import {
  type KeyedCommand,
  type WriteOutcome,
  classifyWrite,
  isKeyConflict,
  keyFor,
} from "./writeLogic";

// RT-1752 the write timeout lives in lib, shared with the transfer writes and VNext Stock.
export { WRITE_TIMEOUT_MS } from "@/lib/writeTimeout";

export interface GovernedWrite<C> {
  outcome: WriteOutcome | null;
  pending: boolean;
  /** Sends the command; resolves to the outcome it also stores. */
  submit: (command: C) => Promise<WriteOutcome>;
  /** RTV-137: the tries that may already be recorded, against the command now on screen. */
  unconfirmed: (command: C) => Unconfirmed | null;
  /** Clears the shown outcome; unconfirmed tries stay. */
  reset: () => void;
}

function useGovernedWrite<C>(
  send: (command: C, key: string, signal: AbortSignal) => Promise<ApiResult<unknown>>,
): GovernedWrite<C> {
  const qc = useQueryClient();
  const held = useRef<KeyedCommand | null>(null);
  const [outcome, setOutcome] = useState<WriteOutcome | null>(null);
  const [pending, setPending] = useState(false);
  const [tries, setTries] = useState<readonly UnconfirmedTry[]>([]);
  const submit = useCallback(
    async (command: C): Promise<WriteOutcome> => {
      held.current = keyFor(held.current, command);
      const key = held.current.key;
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
      setPending(false);
      setOutcome(result);
      if (result.kind === "recorded") {
        held.current = null;
        setTries([]);
      } else if (result.kind === "failed") {
        setTries((all) => addUnconfirmed(all, command, result.requestId));
      } else if (isKeyConflict(result)) {
        held.current = null;
      }
      if (result.kind !== "rejected") {
        void qc.invalidateQueries({ queryKey: ["tracking"] });
        void qc.invalidateQueries({ queryKey: ["inventory"] });
      }
      return result;
    },
    [qc, send],
  );
  const reset = useCallback(() => setOutcome(null), []);
  const unconfirmed = (command: C) => unconfirmedOf(tries, command);
  return { outcome, pending, submit, unconfirmed, reset };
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
