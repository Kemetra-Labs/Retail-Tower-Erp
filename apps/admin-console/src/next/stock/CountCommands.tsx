import { useT } from "@/i18n";
import {
  type CountSession,
  cancelCountSession,
  submitCountSession,
  takeCountCut,
} from "@/lib/count-session-queries";
import type { KeyedAttempt } from "@/lib/write-outcome";
import { REASON_MAX, canCancel } from "@/stock-core/countLogic";
import { useKeyedCountCommand } from "@/stock-core/useCounts";
import { useEffect, useId, useRef, useState } from "react";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { Panel } from "../today/parts";
import { Button, ConfirmDialog, Field } from "../ui";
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

interface Step {
  action: string;
  failed: string;
  title: string;
  body: string;
  saved: string;
  send: (key: string) => Promise<{ status: number; error?: unknown; retryAfter?: number }>;
}

/** The cut or the submit: the button, its confirm, and what a refusal says. */
function ConfirmedStep({
  c,
  step,
  fingerprint,
  waiting,
  onSaved,
}: Readonly<{
  c: CountsCopy;
  step: Step;
  fingerprint: string;
  waiting: boolean;
  onSaved: (text: string) => void;
}>): React.JSX.Element {
  const run = useKeyedCountCommand();
  const [asking, setAsking] = useState(false);
  const confirm = async () => {
    if (run.running()) return;
    const result = await run.go(fingerprint, step.send);
    if (result === null) return;
    setAsking(false);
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
  const formId = useId();
  const form = useDraftForm<string>(draft, panel);
  const [reason, setReason] = useState(() => form.restored ?? "");
  const [missing, setMissing] = useState(false);
  const run = useKeyedCountCommand(attempt);
  const focusInvalid = useFocusFirstInvalid(formId);
  const dirty = reason.trim() !== "";
  form.sync(reason, dirty);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (run.running()) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setMissing(true);
      focusInvalid();
      return;
    }
    setMissing(false);
    await form.track(
      async () => {
        const result = await run.go(trimmed, (key) =>
          cancelCountSession(session.storeId, session.id, trimmed, key),
        );
        if (result?.kind !== "ok") return false;
        form.settle();
        onCancelled();
        return true;
      },
      () => undefined,
    );
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={run.isPending}
      onClose={onClose}
      title={t("counts.cancel.title")}
      productName={storeName}
      initialFocus="textarea"
      formId={formId}
      submitLabel={t("counts.cancel.confirm")}
      submitDisabled={false}
    >
      <p>{t("counts.cancel.consequence")}</p>
      <p className="d-muted">{c.cancelBody(storeName, session.scope.productIds.length)}</p>
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <Field
          label={t("counts.cancel.reason")}
          required
          error={missing ? t("counts.cancel.error.reason") : undefined}
        >
          {(ids) => (
            <span className="d-input d-prod-textarea">
              <textarea
                id={ids.id}
                aria-describedby={ids.describedBy}
                aria-invalid={ids.invalid || undefined}
                aria-required="true"
                rows={3}
                maxLength={REASON_MAX}
                dir="auto"
                value={reason}
                disabled={run.isPending}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (missing) setMissing(false);
                }}
              />
            </span>
          )}
        </Field>
        <CountOutcomeLine outcome={run.outcome} title={t("counts.cancel.failed")} />
      </form>
    </FormSheet>
  );
}
