import { useT } from "@/i18n";
import {
  type CountSession,
  cancelCountSession,
  submitCountSession,
  takeCountCut,
} from "@/lib/count-session-queries";
import type { KeyedAttempt } from "@/lib/write-outcome";
import { type CountOutcome, canCancel } from "@/stock-core/countLogic";
import { useKeyedCountCommand } from "@/stock-core/useCounts";
import { useEffect, useRef, useState } from "react";
import type { DraftRef } from "../panel/draft";
import { Panel } from "../today/parts";
import { Button, ConfirmDialog } from "../ui";
import { ReasonSheet } from "./ReasonSheet";
import { CountOutcomeLine } from "./countParts";
import type { CountsCopy } from "./countsCopy";

/**
 * RT-1753 (W1) a session's commands, on the classic commands (RT-1425): take the Count Cut (open),
 * submit for review (cut taken), cancel (until approval). Each asks first, naming the store, the
 * product count and that it cannot be undone. One Idempotency-Key per intended action: a lost
 * answer, a 429 or a 5xx keeps it, so the next confirm replays the same write; a terminal answer
 * takes a new one. A refusal reads by its code from the classic catalog (a cut that is not ready
 * names the devices and warehouses the server listed). The confirm is disabled while its write is
 * in flight, so a double click sends one request.
 */

export interface Step {
  action: string;
  failed: string;
  title: string;
  body: string;
  saved: string;
  send: (key: string) => Promise<{ status: number; error?: unknown; retryAfter?: number }>;
}

/** A confirmed command (cut, submit, approve): the button, its confirm, and what a refusal says. */
export function ConfirmedStep({
  c,
  step,
  fingerprint,
  waiting,
  onSaved,
  onOutcome,
}: Readonly<{
  c: CountsCopy;
  step: Step;
  fingerprint: string;
  /** The button waits (another write is in flight, or the step is not ready yet). */
  waiting: boolean;
  onSaved: (text: string) => void;
  /** Every settled answer, e.g. to re-read lines after a stale refusal. */
  onOutcome?: (outcome: CountOutcome) => void;
}>): React.JSX.Element {
  const run = useKeyedCountCommand();
  const [asking, setAsking] = useState(false);
  // What the dialog names stopped being true (e.g. a re-read changed a line): close it, ask again.
  useEffect(() => {
    if (waiting && !run.isPending) setAsking(false);
  }, [waiting, run.isPending]);
  const confirm = async () => {
    if (run.running() || waiting) return;
    const result = await run.go(fingerprint, step.send);
    if (result === null) return;
    setAsking(false);
    onOutcome?.(result);
    if (result.kind === "ok") onSaved(step.saved);
  };
  return (
    <div className="d-count-step">
      <CountOutcomeLine outcome={run.outcome} title={step.failed} />
      <Button
        variant="primary"
        disabled={waiting || run.isPending}
        aria-busy={run.isPending || undefined}
        onClick={() => setAsking(true)}
      >
        {step.action}
      </Button>
      {asking ? (
        <ConfirmDialog
          title={step.title}
          body={<p>{step.body}</p>}
          confirmLabel={step.action}
          cancelLabel={c.keep}
          busy={run.isPending}
          onConfirm={() => void confirm()}
          onCancel={() => {
            if (!run.isPending) setAsking(false);
          }}
        />
      ) : null}
    </div>
  );
}

const ACTIONS_H = "d-count-actions-h";

/**
 * A cut or submit that succeeded unmounts its own button when the state moves; focus would fall to
 * the page body, so it goes to the actions heading (or, past them, the status heading).
 */
function useFocusAfterStep(state: string): void {
  const was = useRef(state);
  useEffect(() => {
    const moved = was.current !== state;
    was.current = state;
    if (!moved || (document.activeElement && document.activeElement !== document.body)) return;
    const target =
      document.getElementById(ACTIONS_H) ?? document.getElementById("d-count-status-h");
    target?.setAttribute("tabindex", "-1");
    target?.focus({ preventScroll: true });
  }, [state]);
}

export function CountCommands({
  c,
  session,
  storeName,
  captureBusy,
  onSaved,
  onCancel,
}: Readonly<{
  c: CountsCopy;
  session: CountSession;
  storeName: string;
  /** A capture write is in flight: the cut and the submit wait for it. */
  captureBusy: boolean;
  onSaved: (text: string) => void;
  onCancel: () => void;
}>): React.JSX.Element | null {
  const t = useT();
  useFocusAfterStep(session.state);
  if (!canCancel(session.state)) return null;
  const n = session.scope.productIds.length;
  const { storeId, id } = session;
  return (
    <Panel id={ACTIONS_H} title={t("counts.actions.title")}>
      <div className="d-count-body">
        {session.state === "open" ? (
          <>
            <p className="d-muted">{t("counts.cut.sub")}</p>
            <ConfirmedStep
              c={c}
              fingerprint="cut"
              waiting={captureBusy}
              onSaved={onSaved}
              step={{
                action: t("counts.cut.action"),
                failed: t("counts.cut.failed"),
                title: c.cutConfirmTitle,
                body: c.cutConfirmBody(storeName, n),
                saved: c.cutTaken,
                send: (key) => takeCountCut(storeId, id, key),
              }}
            />
          </>
        ) : null}
        {session.state === "cut_taken" ? (
          <>
            <p className="d-muted">{t("counts.submit.sub")}</p>
            <ConfirmedStep
              c={c}
              fingerprint="submit"
              waiting={captureBusy}
              onSaved={onSaved}
              step={{
                action: t("counts.submit.action"),
                failed: t("counts.submit.failed"),
                title: c.submitConfirmTitle,
                body: c.submitConfirmBody(storeName, n),
                saved: c.submitted,
                send: (key) => submitCountSession(storeId, id, key),
              }}
            />
          </>
        ) : null}
        <div className="d-count-step">
          <Button id="d-count-cancel" variant="danger" onClick={onCancel}>
            {t("counts.cancel.start")}
          </Button>
        </div>
      </div>
    </Panel>
  );
}

/**
 * Cancel a session (`?panel=count-cancel`): the consequence, a required reason (1 to 500
 * characters), and the store and product count with "cannot be undone". The reason is the
 * fingerprint, so a retry of the same reason replays the same cancel.
 */
export function CancelCountSheet({
  attempt,
  c,
  session,
  storeName,
  draft,
  panel,
  onClose,
  onCancelled,
}: Readonly<{
  c: CountsCopy;
  session: CountSession;
  storeName: string;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  onCancelled: () => void;
  /** The page's attempt: a draft restored after Back retries with the same key. */
  attempt: KeyedAttempt;
}>): React.JSX.Element {
  const t = useT();
  return (
    <ReasonSheet
      attempt={attempt}
      c={c}
      draft={draft}
      panel={panel}
      onClose={onClose}
      onDone={onCancelled}
      words={{
        title: t("counts.cancel.title"),
        subject: storeName,
        submit: t("counts.cancel.confirm"),
        label: t("counts.cancel.reason"),
        missing: t("counts.cancel.error.reason"),
        failed: t("counts.cancel.failed"),
      }}
      intro={
        <>
          <p>{t("counts.cancel.consequence")}</p>
          <p className="d-muted">{c.cancelBody(storeName, session.scope.productIds.length)}</p>
        </>
      }
      fingerprint={(reason) => reason}
      send={(reason, key) => cancelCountSession(session.storeId, session.id, reason, key)}
    />
  );
}
