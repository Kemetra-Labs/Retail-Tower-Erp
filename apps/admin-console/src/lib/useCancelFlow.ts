/**
 * RT-372 — The cancel of a pending pairing code, as the page drives it: which code
 * is awaiting its confirm, and what the last cancel answered. Cancelling is
 * idempotent on the server (`already_cancelled` is a success); a used code can't
 * be cancelled, and a refusal never reads as success.
 *
 * RT-1316 "cancel and issue a new code" is the same cancel with a reissue intent:
 * only a cancel the server confirmed (`cancelled` or `already_cancelled`) hands
 * the code to `onReissue`, so a refused or unanswered cancel never opens a new
 * issue beside a code that is still live.
 */
import type { MessageKey } from "@/i18n";
import type { PairingCodeSummary } from "@/lib/device-queries";
import { useState } from "react";
import { classifyMutationFailure, requestIdOfFailure } from "./lifecycleFailure";
import { useCancelPairingCode } from "./usePairingCodes";

export interface CancelResult {
  key: MessageKey;
  variant: "success" | "warning" | "danger";
  requestId?: string;
  /** A confirmed cancel-and-reissue whose new-code form could not open (one was already open). */
  reissueUnfilled?: boolean;
}

const CANCEL_FAILURE_KEYS: Readonly<Record<string, MessageKey>> = {
  conflict: "devices.codes.error.used",
  "not-found": "devices.codes.error.notFound",
  session: "devices.list.sessionExpired",
};

/** What a refused cancel reads as: a used code is a warning, the rest are danger. */
function failureResult(res: Parameters<typeof classifyMutationFailure>[0]): CancelResult {
  const failure = classifyMutationFailure(res);
  return {
    key: CANCEL_FAILURE_KEYS[failure.kind] ?? "devices.codes.error.generic",
    variant: failure.kind === "conflict" ? "warning" : "danger",
    requestId: requestIdOfFailure(failure),
  };
}

function successResult(outcome: string): CancelResult {
  return {
    key:
      outcome === "already_cancelled"
        ? "devices.codes.alreadyCancelled"
        : "devices.codes.cancelled",
    variant: "success",
  };
}

export interface CancelFlow {
  confirming: PairingCodeSummary | null;
  /** The open confirm is for "cancel and issue a new code". */
  reissuing: boolean;
  /** The last confirm handed its code to `onReissue`: focus belongs to the issue drawer. */
  handedOff: boolean;
  result?: CancelResult;
  pending: boolean;
  ask: (code: PairingCodeSummary, reissue?: boolean) => void;
  keep: () => void;
  confirm: (code: PairingCodeSummary) => Promise<void>;
}

/**
 * `onReissue` may answer false: the new-code form did not open (RT-1799: VNext keeps a sheet that is
 * already open). The cancel then reads as a cancel only, and says the form was not filled in.
 */
export function useCancelFlow(onReissue?: (code: PairingCodeSummary) => unknown): CancelFlow {
  const cancel = useCancelPairingCode();
  const [confirming, setConfirming] = useState<PairingCodeSummary | null>(null);
  const [reissuing, setReissuing] = useState(false);
  const [handedOff, setHandedOff] = useState(false);
  const [result, setResult] = useState<CancelResult | undefined>();

  async function confirm(code: PairingCodeSummary): Promise<void> {
    setResult(undefined);
    let cancelled = false;
    try {
      const res = await cancel.mutateAsync(code.pairingCodeId);
      cancelled = res.status === 200 && Boolean(res.data);
      setResult(
        res.status === 200 && res.data ? successResult(res.data.outcome) : failureResult(res),
      );
    } catch {
      setResult({ key: "devices.codes.error.generic", variant: "danger" });
    }
    setConfirming(null);
    const opened = cancelled && reissuing && onReissue?.(code) !== false;
    setHandedOff(opened);
    if (cancelled && reissuing && !opened) {
      setResult((r) => (r ? { ...r, reissueUnfilled: true } : r));
    }
  }

  return {
    confirming,
    reissuing,
    handedOff,
    result,
    pending: cancel.isPending,
    ask: (code, reissue = false) => {
      setReissuing(reissue);
      setHandedOff(false);
      setConfirming(code);
    },
    // While the cancel is in flight the confirm stays (Keep and Escape do nothing): its answer
    // decides what follows, and a reissue must not open behind a closed confirm.
    keep: () => {
      if (!cancel.isPending) setConfirming(null);
    },
    confirm,
  };
}
