import type { ApiResult } from "@/lib/backend-envelope";
/**
 * RT-1515 (PR 2, PR 3) the shipment-Transfer write hooks. One POST per submit, with
 * the Idempotency-Key held while the operator's input is unchanged: a retry
 * after no answer reuses the key and the body, so it cannot record twice; a
 * recorded write, an edit or a key conflict starts a new key.
 *
 * A recorded write invalidates the Transfer and inventory reads, so what the
 * screen shows next is the server's answer, never an optimistic edit. A request
 * with no response (or no answer within the timeout, which also aborts it) is
 * "failed": whether it was recorded is unknown, never success.
 */
import {
  type ApproveShipmentTransferCommand,
  type CancelShipmentTransferCommand,
  type CloseShipmentTransferCommand,
  type CreateShipmentTransferCommand,
  type DispatchShipmentTransferCommand,
  type RecordShipmentTransferReceiptCommand,
  type RequestTransferShortCloseCommand,
  type ShipmentTransfer,
  approveShipmentTransfer,
  cancelShipmentTransfer,
  closeShipmentTransfer,
  createShipmentTransfer,
  dispatchShipmentTransfer,
  recordShipmentTransferReceipt,
  requestTransferShortClose,
} from "@/lib/inventory-queries";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import { WRITE_TIMEOUT_MS, withTimeout } from "@/lib/writeTimeout";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import {
  type HeldWrite,
  type WriteOutcome,
  classifyWrite,
  holdFor,
  isKeyConflict,
} from "./transferWriteLogic";
import { invalidateAfterWrite } from "./useWriteOffs";

interface TransferWriteResult<R> {
  outcome: WriteOutcome;
  /** What the server returned, on a recorded write: the Transfer, or the short-close request. */
  saved?: R;
}

export interface TransferWrite<C, R = ShipmentTransfer> {
  outcome: WriteOutcome | null;
  pending: boolean;
  /** `input` is what the operator chose (the key follows it); `build` makes the body. */
  submit: (input: unknown, build: () => C) => Promise<TransferWriteResult<R>>;
  /** Whether `input` is the request whose key is held: only then is a resend "the same request". */
  holds: (input: unknown) => boolean;
  /** On an edit: a refusal no longer describes the input, so it is cleared. "No answer" stays. */
  clearRefusal: () => void;
  reset: () => void;
}

type Send<C> = (command: C, key: string, signal: AbortSignal) => Promise<ApiResult<unknown>>;

interface Attempt<C> {
  input: unknown;
  build: () => C;
}

/** One POST under the held key. A request that gets no answer is "failed", never success. */
async function attempt<C, R>(
  held: React.MutableRefObject<HeldWrite<C> | null>,
  send: Send<C>,
  { input, build }: Attempt<C>,
): Promise<TransferWriteResult<R>> {
  held.current = holdFor(held.current, input, build);
  const { key, command } = held.current;
  try {
    const res = await withTimeout((signal) => send(command, key, signal), WRITE_TIMEOUT_MS);
    return { outcome: classifyWrite(res), saved: res.data as R };
  } catch {
    return { outcome: { kind: "failed" } };
  }
}

function useTransferWrite<C, R = ShipmentTransfer>(send: Send<C>): TransferWrite<C, R> {
  const qc = useQueryClient();
  const held = useRef<HeldWrite<C> | null>(null);
  const mutation = useMutation({
    mutationFn: (request: Attempt<C>) => attempt<C, R>(held, send, request),
    onSuccess: ({ outcome }) => {
      // A recorded write and a key conflict both end the held key; the reads follow the server.
      if (outcome.kind === "recorded" || isKeyConflict(outcome)) held.current = null;
      if (outcome.kind === "recorded") {
        // Also the waiting requests: goods that arrive stop a short-close request (RTV-46).
        invalidateAfterWrite(qc);
      }
    },
  });
  return {
    outcome: mutation.data?.outcome ?? null,
    pending: mutation.isPending,
    submit: (input, build) => mutation.mutateAsync({ input, build }),
    holds: (input) => held.current?.fingerprint === JSON.stringify(input),
    clearRefusal: () => {
      if (mutation.data?.outcome.kind === "rejected") mutation.reset();
    },
    reset: mutation.reset,
  };
}

const sendCreate: Send<CreateShipmentTransferCommand> = (command, key, signal) =>
  createShipmentTransfer(command, key, signal);

export function useCreateTransfer(): TransferWrite<CreateShipmentTransferCommand> {
  return useTransferWrite(sendCreate);
}

export interface TransferActionWrites {
  approve: TransferWrite<ApproveShipmentTransferCommand>;
  cancel: TransferWrite<CancelShipmentTransferCommand>;
  dispatch: TransferWrite<DispatchShipmentTransferCommand>;
  /** RT-1515 PR 3: record a receipt. */
  receive: TransferWrite<RecordShipmentTransferReceiptCommand>;
  /** RT-1515 PR 3: close a received Transfer. */
  close: TransferWrite<CloseShipmentTransferCommand>;
  /** RTV-46: ask to write off what never arrives; recorded at once, or waiting for approval. */
  shortClose: TransferWrite<RequestTransferShortCloseCommand, WriteOffRequest>;
  /** Any of the writes is awaiting its answer: the drawer must not close on it. */
  pending: boolean;
}

/** The actions of one Transfer, each with its own held key. */
export function useTransferActionWrites(transferId: string): TransferActionWrites {
  const approve = useTransferWrite<ApproveShipmentTransferCommand>((c, k, s) =>
    approveShipmentTransfer(transferId, c, k, s),
  );
  const cancel = useTransferWrite<CancelShipmentTransferCommand>((c, k, s) =>
    cancelShipmentTransfer(transferId, c, k, s),
  );
  const dispatch = useTransferWrite<DispatchShipmentTransferCommand>((c, k, s) =>
    dispatchShipmentTransfer(transferId, c, k, s),
  );
  const receive = useTransferWrite<RecordShipmentTransferReceiptCommand>((c, k, s) =>
    recordShipmentTransferReceipt(transferId, c, k, s),
  );
  const close = useTransferWrite<CloseShipmentTransferCommand>((c, k, s) =>
    closeShipmentTransfer(transferId, c, k, s),
  );
  const shortClose = useTransferWrite<RequestTransferShortCloseCommand, WriteOffRequest>(
    (c, k, s) => requestTransferShortClose(transferId, c, k, s),
  );
  const writes = { approve, cancel, dispatch, receive, close, shortClose };
  return { ...writes, pending: Object.values(writes).some((w) => w.pending) };
}
