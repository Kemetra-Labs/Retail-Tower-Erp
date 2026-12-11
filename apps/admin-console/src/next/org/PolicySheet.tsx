import { type MessageKey, useT } from "@/i18n";
import type {
  CashVariancePolicyValue,
  TenantCashVariancePolicy,
} from "@/lib/cash-variance-policy-queries";
import {
  POLICY_CURRENCY,
  type PolicyDraft,
  type PolicyMode,
  amountForInput,
  buildTenantBody,
  validateDraft,
} from "@/lib/cashPolicyLogic";
import { useRateLimit } from "@/lib/useRateLimit";
import { useId, useRef, useState } from "react";
import { Ic } from "../icons";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { ConfirmDialog, Field, TextInput } from "../ui";
import { CopyRef, PolicyValue } from "./parts";
import { type PublishAnswer, usePolicyPublish } from "./usePolicyPublish";
import type { OrgWriteCopy } from "./writeCopy";

/**
 * RT-1792 (O3) Organization > Shift variance policy: change the tenant default
 * (`?panel=policy-publish`, owner and tenant admin). The fields and their checks are classic
 * (`validateDraft`, `buildTenantBody`): the policy type, the limit in EGP, and a reason. Review asks
 * once, naming the organization and the change, then sends the classic publish (D10-A,
 * `usePolicyPublish`). A 409 stale keeps what was typed, reads the policy again and shows the
 * default as it is now; the next Send goes against that newer revision (if that read fails, nothing
 * is sent until it is read again). Nothing is sent on its own.
 *
 * Unlike classic (which sends the read's revision at submit time), the change is made against the
 * revision the sheet opened with: a background re-read that brings a newer one is answered by a
 * 409, never applied over unseen.
 */
export const POLICY_PANEL = "policy-publish";

type Fields = Pick<PolicyDraft, "mode" | "limitAmount" | "reason">;

/** What a settled publish leaves on the form: a line above it, and whether the read was stale. */
interface Settled {
  line?: { text: string; requestId?: string };
  stale?: boolean;
}

function settledOf(answer: PublishAnswer, c: OrgWriteCopy, t: (k: MessageKey) => string): Settled {
  switch (answer.kind) {
    case "saved":
    case "regenerate-key":
      return {};
    case "rate-limited":
      return { line: { text: c.publishRateLimited } };
    case "unknown":
      return { line: { text: c.unknown, requestId: answer.requestId } };
    case "in-progress":
      return { line: { text: t(answer.messageKey) } };
    case "stale":
      return { line: { text: c.conflict, requestId: answer.requestId }, stale: true };
    default:
      return { line: { text: t(answer.messageKey), requestId: answer.requestId } };
  }
}

function Line({ line }: Readonly<{ line: NonNullable<Settled["line"]> }>) {
  return (
    <div className="d-linebanner d-linebanner--warn" role="alert">
      <Ic name="alert" size="sm" />
      <span className="sp">
        {line.text}
        {line.requestId ? (
          <>
            {" "}
            <CopyRef value={line.requestId} />
          </>
        ) : null}
      </span>
    </div>
  );
}

function policyValueOf(fields: Fields): CashVariancePolicyValue {
  return fields.mode === "limit"
    ? { mode: "limit", limitAmount: fields.limitAmount.trim(), currencyCode: POLICY_CURRENCY }
    : { mode: "none" };
}

function ModeChoice({
  name,
  mode,
  disabled,
  onChange,
}: Readonly<{
  name: string;
  mode: PolicyMode;
  disabled: boolean;
  onChange: (mode: PolicyMode) => void;
}>) {
  const t = useT();
  const options: ReadonlyArray<readonly [PolicyMode, MessageKey]> = [
    ["none", "cashPolicy.form.modeNone"],
    ["limit", "cashPolicy.form.modeLimit"],
  ];
  return (
    <fieldset className="d-org-choices" disabled={disabled}>
      <legend>{t("cashPolicy.form.mode")}</legend>
      {options.map(([value, key]) => (
        <label key={value} className="d-check">
          <input
            type="radio"
            name={name}
            checked={mode === value}
            onChange={() => onChange(value)}
          />
          <span>{t(key)}</span>
        </label>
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
  c: OrgWriteCopy;
  tenantName: string;
  before: CashVariancePolicyValue;
  after: CashVariancePolicyValue;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}>) {
  const t = useT();
  return (
    <ConfirmDialog
      title={c.publishTitle}
      body={
        <div className="d-org-confirm">
          <p>{c.publishBody(tenantName)}</p>
          <dl className="d-org-kvs">
            <div className="d-org-kv">
              <dt>{c.from}</dt>
              <dd>
                <PolicyValue value={before} />
              </dd>
            </div>
            <div className="d-org-kv">
              <dt>{c.to}</dt>
              <dd>
                <PolicyValue value={after} />
              </dd>
            </div>
          </dl>
          <p>{c.publishScope}</p>
          <p className="d-muted">{t("cashPolicy.form.applyNowHint")}</p>
          <p className="d-muted">{c.publishUndo}</p>
        </div>
      }
      confirmLabel={t("cashPolicy.form.applyNow")}
      cancelLabel={c.cancel}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

export function PolicySheet(
  p: Readonly<{
    c: OrgWriteCopy;
    tenantId: string;
    tenantName: string;
    /** The last policy read that succeeded (the sheet keeps it through a failed re-read). */
    policy: TenantCashVariancePolicy;
    /** The policy read is running (after a stale answer, it brings the newer revision). */
    reading: boolean;
    /** The latest policy read failed: after a stale answer, nothing is sent until it is read. */
    readFailed: boolean;
    reread: () => void;
    draft: DraftRef;
    onClose: () => void;
    onSaved: () => void;
  }>,
): React.JSX.Element {
  const { c, policy } = p;
  const t = useT();
  const formId = useId();
  const publish = usePolicyPublish(p.tenantId);
  const waiting = useRateLimit().active;
  const form = useDraftForm<Fields>(p.draft, POLICY_PANEL);
  const [initial] = useState<Fields>(() => ({
    mode: policy.tenantDefault.policyValue.mode,
    limitAmount: amountForInput(policy.tenantDefault.policyValue.limitAmount),
    reason: "",
  }));
  const [fields, setFields] = useState<Fields>(() => form.restored ?? initial);
  const [submitted, setSubmitted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [settled, setSettled] = useState<Settled>({});
  // The revision this change is made against: the policy as the sheet opened it. A background
  // re-read never moves it; only a stale answer does, once the policy has been read again.
  const [expected, setExpected] = useState(policy.latestRevisionId);
  if (settled.stale && !p.reading && policy.latestRevisionId !== expected) {
    setExpected(policy.latestRevisionId);
  }
  const reloading = settled.stale === true && p.reading;
  const unread = settled.stale === true && !p.reading && p.readFailed;
  const dirty =
    fields.mode !== initial.mode ||
    fields.limitAmount !== initial.limitAmount ||
    fields.reason !== initial.reason;
  form.sync(fields, dirty);
  const busy = publish.pending;
  const errors = submitted
    ? validateDraft({ ...fields, expiry: "" }, { requireExpiry: false })
    : {};
  const focusInvalid = useFocusFirstInvalid(formId);
  const set = (patch: Partial<Fields>) => setFields((f) => ({ ...f, ...patch }));
  const ids = (name: string) => `${formId}-${name}`;

  function review(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (busy || waiting || reloading || unread) return;
    setSubmitted(true);
    const found = validateDraft({ ...fields, expiry: "" }, { requireExpiry: false });
    if (Object.keys(found).length > 0) {
      focusInvalid();
      return;
    }
    setConfirming(true);
  }

  // A second confirm lands before `busy` re-renders: it must not run (or settle) a second track.
  const sending = useRef(false);
  async function send(): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setSettled({});
    await form.track(
      async () => {
        const body = buildTenantBody({ ...fields, expiry: "" }, expected);
        const answer = await publish.submit(body);
        if (!answer) return false;
        setConfirming(false);
        if (answer.kind === "saved") {
          form.settle();
          p.onSaved();
          return true;
        }
        const next = settledOf(answer, c, t);
        setSettled(next);
        if (next.stale) p.reread();
        return false;
      },
      () => {
        setConfirming(false);
        setSettled({ line: { text: c.unknown } });
      },
    );
    sending.current = false;
  }

  const error = (key: MessageKey | undefined) => (key ? t(key) : undefined);
  return (
    <>
      <FormSheet
        c={c}
        form={form}
        dirty={dirty}
        busy={busy}
        onClose={p.onClose}
        title={t("cashPolicy.form.tenantTitle")}
        productName={p.tenantName}
        initialFocus="input:checked"
        formId={formId}
        submitLabel={c.review}
        submitDisabled={waiting || reloading || unread}
      >
        {settled.line ? <Line line={settled.line} /> : null}
        {unread ? (
          <div className="d-linebanner d-linebanner--warn" role="alert">
            <Ic name="alert" size="sm" />
            <span className="sp">{c.rereadFailed}</span>
            <button type="button" className="d-btn d-btn--sm" onClick={p.reread}>
              {c.retry}
            </button>
          </div>
        ) : null}
        {settled.stale && !reloading && !unread ? (
          <p className="d-org-now">
            {c.nowCurrent} <PolicyValue value={policy.tenantDefault.policyValue} />
          </p>
        ) : null}
        <form id={formId} onSubmit={review} noValidate className="d-org-form">
          <ModeChoice
            name={ids("mode")}
            mode={fields.mode}
            disabled={busy}
            onChange={(mode) => set({ mode })}
          />
          {fields.mode === "limit" ? (
            <Field
              label={t("cashPolicy.form.limitAmount")}
              hint={`${t("cashPolicy.form.currency")}: ${POLICY_CURRENCY}. ${t("cashPolicy.form.limitHint")}`}
              error={error(errors.limitAmount)}
            >
              {(f) => (
                <TextInput
                  id={f.id}
                  aria-describedby={f.describedBy}
                  invalid={f.invalid}
                  value={fields.limitAmount}
                  disabled={busy}
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  onChange={(e) => set({ limitAmount: e.target.value })}
                />
              )}
            </Field>
          ) : null}
          <Field
            label={t("cashPolicy.form.reason")}
            hint={t("cashPolicy.form.reasonHint")}
            error={error(errors.reason)}
          >
            {(f) => (
              <TextInput
                id={f.id}
                aria-describedby={f.describedBy}
                invalid={f.invalid}
                value={fields.reason}
                disabled={busy}
                dir="auto"
                autoComplete="off"
                onChange={(e) => set({ reason: e.target.value })}
              />
            )}
          </Field>
        </form>
      </FormSheet>
      {confirming ? (
        <Confirm
          c={c}
          tenantName={p.tenantName}
          before={policy.tenantDefault.policyValue}
          after={policyValueOf(fields)}
          busy={busy}
          onConfirm={() => void send()}
          onCancel={() => {
            if (!busy) setConfirming(false);
          }}
        />
      ) : null}
    </>
  );
}
