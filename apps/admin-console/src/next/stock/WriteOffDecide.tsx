import { compareCodeUnits } from "@/lib/compare";
import { useRateLimit } from "@/lib/useRateLimit";
import type { WriteOffRequest } from "@/lib/write-off-queries";
import type { KeyedWrite, WriteOffAnswer, useWriteOffDecisions } from "@/stock-core/useWriteOffs";
import { REASON_MAX, batchShortfalls, committedOverlaps } from "@/stock-core/writeOffLogic";
import { useEffect, useId, useState } from "react";
import { Mono } from "../panel/Mono";
import { SavedToast, useToast } from "../panel/Toast";
import { useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { fmtQty } from "../quantity";
import { ConfirmDialog, Field, TextInput } from "../ui";
import { AnswerLine, Overlaps, ProductName } from "./writeOffParts";
import type { WriteOffsCopy } from "./writeOffsCopy";

/**
 * RTV-30 decide one waiting request: approve (with one tick when something else may already count
 * the loss, sending exactly the ids shown), reject with a reason, or cancel. A lost answer is said
 * on the page; doing it again sends the same key.
 */
export type DecisionKind = "approve" | "reject" | "cancel";

type Writes = ReturnType<typeof useWriteOffDecisions>;

function ApproveDialog({
  c,
  request,
  write,
  onClose,
  onDone,
}: Readonly<{
  c: WriteOffsCopy;
  request: WriteOffRequest;
  write: KeyedWrite<string[]>;
  onClose: () => void;
  onDone: () => void;
}>) {
  const committed = committedOverlaps(request);
  const ids = [...new Set(committed.map((o) => o.id))].sort(compareCodeUnits);
  // The tick is for the list that was on screen: a new list needs a new one.
  const [ticked, setTicked] = useState("");
  const checked = ticked === ids.join(",") && ids.length > 0;
  const waiting = useRateLimit().active;
  const short = batchShortfalls([request]);

  async function approve(): Promise<void> {
    const answer = await write.submit(() => (checked ? ids : []));
    if (!answer) return;
    if (answer.kind === "done") onDone();
    // Something new to check stays in the dialog; anything else is said on the page.
    if (answer.kind !== "refused" || answer.code !== "adjustment_overlap_unconfirmed") onClose();
  }

  return (
    <ConfirmDialog
      title={c.approveTitle}
      body={
        <div className="d-wo-confirm">
          <p>{c.approveBody}</p>
          <ul className="d-wo-products">
            {request.lines.map((l) => (
              <li key={l.lineNo}>
                <ProductName c={c} line={l} />{" "}
                <Mono value={`${fmtQty(l.quantity)} ${l.stockingUnit}`} />
                {short.has(`${request.id}:${l.lineNo}`) ? (
                  <span className="d-wo-flag">{c.batchShort}</span>
                ) : null}
              </li>
            ))}
          </ul>
          {request.overlaps.length > 0 ? (
            <>
              <p className="d-wo-flag">{c.overlaps}</p>
              <Overlaps c={c} request={request} />
            </>
          ) : null}
          {ids.length > 0 ? (
            <label className="d-check">
              <input
                type="checkbox"
                checked={checked}
                onChange={(e) => setTicked(e.target.checked ? ids.join(",") : "")}
              />
              <span>{c.tick}</span>
            </label>
          ) : null}
          <AnswerLine c={c} answer={write.answer} />
        </div>
      }
      confirmLabel={c.approve}
      cancelLabel={c.cancel}
      busy={write.pending}
      confirmDisabled={waiting || (ids.length > 0 && !checked)}
      onConfirm={() => void approve()}
      onCancel={() => {
        if (!write.pending) onClose();
      }}
    />
  );
}

function ReasonForm({
  c,
  title,
  label,
  required,
  submitLabel,
  write,
  send,
  onClose,
  onDone,
}: Readonly<{
  c: WriteOffsCopy;
  title: string;
  label: string;
  required: boolean;
  submitLabel: string;
  write: { pending: boolean; answer: WriteOffAnswer | null };
  send: (reason: string) => Promise<WriteOffAnswer | undefined>;
  onClose: () => void;
  onDone: () => void;
}>) {
  const formId = useId();
  const draft = useState(() => ({ current: null }))[0];
  const form = useDraftForm<string>(draft, formId);
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const waiting = useRateLimit().active;
  const focusInvalid = useFocusFirstInvalid(formId);
  const trimmed = reason.trim();
  const missing = required && !trimmed;
  form.sync(reason, trimmed !== "");

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (write.pending || waiting) return;
    setSubmitted(true);
    if (missing || trimmed.length > REASON_MAX) {
      focusInvalid();
      return;
    }
    const answer = await send(trimmed);
    if (!answer) return;
    if (answer.kind === "done") onDone();
    if (answer.kind === "done" || answer.kind === "refused") {
      form.settle();
      onClose();
    }
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={trimmed !== ""}
      busy={write.pending}
      onClose={onClose}
      title={title}
      initialFocus="input"
      formId={formId}
      submitLabel={submitLabel}
      submitDisabled={waiting}
      submitVariant="danger"
    >
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate>
        <Field
          label={label}
          required={required}
          optionalLabel={required ? undefined : c.optional}
          hint={c.maxHint(REASON_MAX)}
          error={
            submitted && missing
              ? c.errors.rejectReason
              : submitted && trimmed.length > REASON_MAX
                ? c.errors.tooLong(REASON_MAX)
                : undefined
          }
        >
          {(f) => (
            <TextInput
              id={f.id}
              aria-describedby={f.describedBy}
              invalid={f.invalid}
              dir="auto"
              value={reason}
              disabled={write.pending}
              onChange={(e) => setReason(e.target.value)}
            />
          )}
        </Field>
      </form>
      <AnswerLine c={c} answer={write.answer} />
    </FormSheet>
  );
}

export function WriteOffDecide({
  c,
  request,
  writes,
  asked,
  onClose,
}: Readonly<{
  c: WriteOffsCopy;
  request: WriteOffRequest;
  writes: Writes;
  asked: DecisionKind | null;
  onClose: () => void;
}>): React.JSX.Element {
  const toast = useToast();
  const all = [writes.approve, writes.reject, writes.cancel];
  const last = all.find((w) => w.answer) ?? all.find((w) => w.unknown);
  const waitingOn = request.state === "pending" || request.state === "expired";
  // Once the request is seen to be decided, a missing answer no longer matters.
  useEffect(() => {
    if (waitingOn) return;
    for (const w of [writes.approve, writes.reject, writes.cancel]) {
      if (w.unknown && !w.pending) w.discard();
    }
  }, [waitingOn, writes]);
  return (
    <>
      {/* A refusal stays; a lost answer stays until the request is seen to be decided. */}
      {asked === null && last && (waitingOn || last.answer?.kind === "refused") ? (
        <AnswerLine c={c} answer={last.answer} unknown={Boolean(last.unknown)} />
      ) : null}
      {asked === "approve" ? (
        <ApproveDialog
          c={c}
          request={request}
          write={writes.approve}
          onClose={onClose}
          onDone={() => toast.note(c.doneApproved)}
        />
      ) : null}
      {asked === "reject" ? (
        <ReasonForm
          c={c}
          title={c.rejectTitle}
          label={c.rejectReason}
          required
          submitLabel={c.reject}
          write={writes.reject}
          send={(reason) => writes.reject.submit(() => reason)}
          onClose={onClose}
          onDone={() => toast.note(c.doneRejected)}
        />
      ) : null}
      {asked === "cancel" ? (
        <ReasonForm
          c={c}
          title={c.cancelTitle}
          label={c.cancelReason}
          required={false}
          submitLabel={c.cancelRequest}
          write={writes.cancel}
          send={(reason) => writes.cancel.submit(() => ({ reason: reason || null }))}
          onClose={onClose}
          onDone={() => toast.note(c.doneCancelled)}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}
