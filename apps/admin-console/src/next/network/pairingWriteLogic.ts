import type { MessageKey } from "@/i18n";
import {
  type WrapperFailure,
  classifyMutationFailure,
  isReDecided,
  noticeKeyFor,
  pointsAtCodes,
  requestIdOfFailure,
} from "@/lib/lifecycleFailure";
import type { IssueDraft } from "@/lib/pairingLogic";

/**
 * RT-1798 (N5a) the pairing-code writes of the Stores & team workspace (RT-1747 plan section 4):
 * issue a plain pairing code (`?panel=pairing-issue`) and cancel a pending one, on the classic
 * commands (`useIssuePairingCode`, `useCancelFlow`). Pure parts only.
 */

export const PAIRING_ISSUE = "pairing-issue";

/** The opener takes focus back when the sheet closes; the Pairing codes heading if it is gone. */
export const PAIRING_OPENERS = {
  [PAIRING_ISSUE]: { opener: "d-net-issue", fallback: "d-net-codes-h" },
} as const;

/** What "cancel and issue a new code" carries into the sheet: never the receipt details. */
export type IssuePrefill = Pick<IssueDraft, "storeId" | "terminalLabel">;

/** A refused or unanswered issue, as the line above the form shows it. */
export interface IssueNotice {
  messageKey: MessageKey;
  variant: "danger" | "warning";
  requestId?: string;
  /** The outcome may be unknown, or a stray code may exist: point at the pending codes. */
  codesLink: boolean;
}

/**
 * The classic reading of an issue answer that is not a 201 (`PairDrawer` with `noticeOf(…, "pair")`):
 * a gateway error or timeout may come after the server made the code, so it is "no answer"; a 404
 * names the store. Nothing here retries: an issue key is never sent twice.
 */
export function issueNotice(res: WrapperFailure | null): IssueNotice {
  const unanswered = res === null || res.status >= 500 || res.status === 0;
  const failure = unanswered ? ({ kind: "no-answer" } as const) : classifyMutationFailure(res);
  return {
    messageKey:
      failure.kind === "not-found" ? "devices.issue.error.storeNotFound" : noticeKeyFor(failure),
    variant: failure.kind === "conflict" && isReDecided(failure) ? "warning" : "danger",
    requestId: requestIdOfFailure(failure),
    codesLink: pointsAtCodes(failure),
  };
}

/** The bars of a Code 128 module string as one SVG path, after a quiet zone of `quiet` modules. */
export function barPath(modules: string, quiet: number, height: number): string {
  let d = "";
  for (const run of modules.matchAll(/1+/g)) {
    d += `M${(run.index ?? 0) + quiet} 0h${run[0].length}v${height}h-${run[0].length}z`;
  }
  return d;
}
