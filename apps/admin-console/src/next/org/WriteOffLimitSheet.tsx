import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { POLICY_CURRENCY } from "@/lib/cashPolicyLogic";
import { useRateLimit } from "@/lib/useRateLimit";
import type { WriteOffLimitSetting, WriteOffLimitValue } from "@/lib/write-off-queries";
import {
  type LimitAnswer,
  useSetWriteOffLimit,
  useWriteOffLimit,
} from "@/stock-core/useWriteOffLimit";
import {
  LIMIT_REASON_MAX,
  type LimitChoice,
  type LimitDraft,
  type LimitErrors,
  draftOf,
  limitChanged,
  limitCommand,
  savesNothing,
  validateLimit,
  valueOfDraft,
} from "@/stock-core/writeOffLimitLogic";
import { useId, useRef, useState } from "react";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { ConfirmDialog } from "../ui";
import { LimitWords } from "./WriteOffLimitWords";
import { RereadLine, SheetText, WriteLine } from "./parts";
import type { WriteOffLimitCopy } from "./writeOffLimitCopy";

/**
 * RTV-30 change the write-off limit (`?panel=writeoff-limit`, owner). Three choices and a reason.
 * Review reads the setting again first: if it changed meanwhile, the new one is shown and nothing
 * is sent until it is reviewed against that.
 */
export const LIMIT_PANEL = "writeoff-limit";

interface Said {
  text: string;
  code?: string;
  requestId?: string;
}

function saidOf(answer: LimitAnswer, c: WriteOffLimitCopy): Said | null {
  switch (answer.kind) {
    case "saved":
      return null;
    case "alreadySet":
      return { text: c.alreadySet };
    case "notSaved":
      return { text: c.notSaved };
    case "unknown":
      return { text: c.unknown };
    case "ownerOnly":
      return { text: c.ownerOnly };
    case "sessionExpired":
      return { text: c.sessionExpired };
    case "rateLimited":
      return { text: c.rateLimited };
    default:
      return { text: c.rejected, code: answer.code, requestId: answer.requestId };
  }
}

function amountText(c: WriteOffLimitCopy, error: LimitErrors["amount"]): string | undefined {
  if (!error) return undefined;
  if (error === "required") return c.errors.amountRequired;
  return error === "zero" ? c.errors.amountZero : c.errors.amountInvalid;
}

function reasonText(c: WriteOffLimitCopy, error: LimitErrors["reason"]): string | undefined {
  if (!error) return undefined;
  return error === "required" ? c.errors.reasonRequired : c.errors.reasonTooLong(LIMIT_REASON_MAX);
}

function Choices({
  c,
  name,
  choice,
  disabled,
  onChange,
}: Readonly<{
  c: WriteOffLimitCopy;
  name: string;
  choice: LimitChoice;
  disabled: boolean;
  onChange: (choice: LimitChoice) => void;
}>) {
  const options: ReadonlyArray<readonly [LimitChoice, string, string]> = [
    ["every", c.every, c.everyHint],
    ["amount", c.above, c.amountHint(POLICY_CURRENCY)],
    ["none", c.none, c.noneHint],
  ];
  return (
    <fieldset className="d-org-choices" disabled={disabled}>
      <legend>{c.rule}</legend>
      {options.map(([value, label, hint]) => (
        <div key={value}>
          <label className="d-check">
            <input
              type="radio"
              name={name}
              checked={choice === value}
              aria-describedby={`${name}-${value}`}
              onChange={() => onChange(value)}
            />
            <span>{label}</span>
          </label>
          <p id={`${name}-${value}`} className="d-muted">
            {hint}
          </p>
        </div>
      ))}
    </fieldset>
  );
}

function Confirm({
  c,
  tenantName,
  before,
  after,
  busy,
  onConfirm,
  onCancel,
}: Readonly<{
  c: WriteOffLimitCopy;
  tenantName: string;
  before: WriteOffLimitValue;
  after: WriteOffLimitValue;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}>) {
  return (
    <ConfirmDialog
      title={c.confirmTitle}
      body={
        <div className="d-org-confirm">
          <p>
            <bdi>{tenantName}</bdi>
          </p>
          <dl className="d-org-kvs">
            <div className="d-org-kv">
              <dt>{c.from}</dt>
              <dd>
                <LimitWords c={c} value={before} />
              </dd>
            </div>
            <div className="d-org-kv">
              <dt>{c.to}</dt>
              <dd>
                <LimitWords c={c} value={after} />
              </dd>
            </div>
          </dl>
          {after.mode === "none" ? <p>{c.noneHint}</p> : null}
          <p className="d-muted">{c.waitingKept}</p>
        </div>
      }
      confirmLabel={c.confirm}
      cancelLabel={c.cancel}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

export function WriteOffLimitSheet(
  p: Readonly<{
    c: WriteOffLimitCopy;
    tenantId: string;
    tenantName: string;
    setting: WriteOffLimitSetting;
    draft: DraftRef;
    onClose: () => void;
    onSaved: () => void;
  }>,
): React.JSX.Element {
  const { c } = p;
  const formId = useId();
  const context = useActiveContextValue();
  const read = useWriteOffLimit(p.tenantId);
  const write = useSetWriteOffLimit(p.tenantId);
  const waiting = useRateLimit().active;
  const form = useDraftForm<LimitDraft>(p.draft, LIMIT_PANEL);
  // The setting this change is made against: as the sheet opened it, or as Review found it.
  const [seen, setSeen] = useState(p.setting);
  const [initial] = useState(() => draftOf(p.setting));
  const [fields, setFields] = useState<LimitDraft>(() => form.restored ?? initial);
  const [submitted, setSubmitted] = useState(false);
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const [unread, setUnread] = useState(false);
  const dirty =
    fields.choice !== initial.choice ||
    fields.amount !== initial.amount ||
    fields.reason !== initial.reason;
  form.sync(fields, dirty);
  const busy = write.pending || checking;
  const errors: LimitErrors = submitted ? validateLimit(fields) : {};
  // Against the rule under review and the newest one read: an old sheet must not block a change.
  const same = savesNothing(seen, fields) && savesNothing(p.setting, fields);
  const focusInvalid = useFocusFirstInvalid(formId);
  const set = (patch: Partial<LimitDraft>) => setFields((f) => ({ ...f, ...patch }));

  // A second submit lands before `busy` re-renders: only one check runs.
  const reviewing = useRef(false);
  async function review(): Promise<void> {
    if (reviewing.current) return;
    setSubmitted(true);
    if (Object.keys(validateLimit(fields)).length > 0) {
      focusInvalid();
      return;
    }
    reviewing.current = true;
    setChecking(true);
    setSaid(null);
    const now = await read.refetch();
    reviewing.current = false;
    setChecking(false);
    if (now?.kind !== "ok") {
      setUnread(true);
      return;
    }
    setUnread(false);
    setSeen(now.data);
    if (limitChanged(seen, now.data)) setSaid({ text: c.changedMeanwhile });
    else setConfirming(true);
  }

  function keepEditing(): void {
    if (!busy) setConfirming(false);
  }
  const sending = useRef(false);
  async function send(): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    await form.track(
      async () => {
        const answer = await write.submit(limitCommand(fields));
        if (!answer) return false;
        setConfirming(false);
        if (answer.kind === "saved") {
          form.settle();
          p.onSaved();
          return true;
        }
        if ("setting" in answer) setSeen(answer.setting);
        // The server says this caller is not the owner: read the membership again.
        if (answer.kind === "ownerOnly") void context.refresh();
        setSaid(saidOf(answer, c));
        return false;
      },
      () => {
        setConfirming(false);
        setSaid({ text: c.unknown });
      },
    );
    sending.current = false;
  }

  return (
    <>
      <FormSheet
        c={c}
        form={form}
        dirty={dirty}
        busy={busy}
        onClose={p.onClose}
        title={c.change}
        productName={p.tenantName}
        initialFocus="input:checked"
        formId={formId}
        submitLabel={c.review}
        submitDisabled={waiting || same}
      >
        {said ? <WriteLine {...said} /> : null}
        {unread ? (
          <RereadLine text={c.rereadFailed} retry={c.retry} onRetry={() => void review()} />
        ) : null}
        <p className="d-org-now">
          {c.from}: <LimitWords c={c} value={seen} />
        </p>
        <form
          id={formId}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && !waiting && !same) void review();
          }}
          noValidate
          className="d-org-form"
        >
          <Choices
            c={c}
            name={`${formId}-choice`}
            choice={fields.choice}
            disabled={busy}
            onChange={(choice) => set({ choice })}
          />
          {fields.choice === "amount" ? (
            <SheetText
              label={`${c.amount} (${POLICY_CURRENCY})`}
              error={amountText(c, errors.amount)}
              value={fields.amount}
              disabled={busy}
              decimal
              onChange={(amount) => set({ amount })}
            />
          ) : null}
          <SheetText
            label={c.reason}
            hint={c.reasonHint(LIMIT_REASON_MAX)}
            error={reasonText(c, errors.reason)}
            value={fields.reason}
            disabled={busy}
            onChange={(reason) => set({ reason })}
          />
          {same ? <p className="d-muted">{c.sameChoice}</p> : null}
        </form>
      </FormSheet>
      {confirming ? (
        <Confirm
          c={c}
          tenantName={p.tenantName}
          before={seen}
          after={valueOfDraft(fields)}
          busy={busy}
          onConfirm={() => void send()}
          onCancel={keepEditing}
        />
      ) : null}
    </>
  );
}
