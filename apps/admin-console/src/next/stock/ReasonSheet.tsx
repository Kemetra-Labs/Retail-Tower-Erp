import type { KeyedAttempt } from "@/lib/write-outcome";
import { REASON_MAX } from "@/stock-core/countLogic";
import { useKeyedCountCommand } from "@/stock-core/useCounts";
import { type ReactNode, useId, useState } from "react";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { Field } from "../ui";
import { CountOutcomeLine } from "./countParts";
import type { CountsCopy } from "./countsCopy";

/**
 * RT-1753/RT-1754 a count command that needs a written reason (cancel, recount), in a Sheet at
 * `?panel=`: what it does, a required reason (1 to 500 characters), keyed on the classic command.
 * The fingerprint is what the reviewer intends (the reason, plus the products for a recount), so a
 * retry of the same intent replays the same key; the page holds the attempt, so a draft restored
 * after Back keeps it too.
 */
export function ReasonSheet({
  attempt,
  c,
  draft,
  panel,
  words,
  intro,
  fingerprint,
  send,
  onClose,
  onDone,
}: Readonly<{
  attempt: KeyedAttempt;
  c: CountsCopy;
  draft: DraftRef;
  panel: string;
  words: Readonly<{
    title: string;
    /** The record the sheet acts on (the store), under the title. */
    subject: string;
    submit: string;
    label: string;
    missing: string;
    failed: string;
  }>;
  intro: ReactNode;
  fingerprint: (reason: string) => string;
  send: (
    reason: string,
    key: string,
  ) => Promise<{ status: number; error?: unknown; retryAfter?: number }>;
  onClose: () => void;
  onDone: () => void;
}>): React.JSX.Element {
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
        const result = await run.go(fingerprint(trimmed), (key) => send(trimmed, key));
        if (result?.kind !== "ok") return false;
        form.settle();
        onDone();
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
      title={words.title}
      productName={words.subject}
      initialFocus="textarea"
      formId={formId}
      submitLabel={words.submit}
      submitDisabled={false}
    >
      {intro}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <Field label={words.label} required error={missing ? words.missing : undefined}>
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
        <CountOutcomeLine outcome={run.outcome} title={words.failed} />
      </form>
    </FormSheet>
  );
}
