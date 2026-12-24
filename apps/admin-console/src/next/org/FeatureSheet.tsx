import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Ic } from "../icons";
import { SavedToast, useToast } from "../panel/Toast";
import { type DraftRef, usePanelDraft } from "../panel/draft";
import { FormSheet } from "../panel/formParts";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { useWriteSheet } from "../sales/writeParts";
import { Button, Field } from "../ui";
import { RereadLine, WriteLine } from "./parts";
import type { FeatureSwitch, SwitchAnswer } from "./useFeatureSwitches";
import { useOrgWriteCopy } from "./writeCopy";

/**
 * RT-1793 (O5) one switch's confirm Sheet (`?panel=feature:<id>`): what the change does, who it
 * applies to, the conditions not met now (while switching on), and a reason when the switch asks
 * for one (self-approval when allowing it; RT-1795 O4: the VAT registration, always, with the
 * accountant warning and the required confirmation box). The direction is fixed when the sheet opens (a
 * restored draft keeps it), so a re-read never turns "switch on" into "switch off" under the user:
 * once the read shows the switch already in that state, the sheet says so and sends nothing.
 * After any answer but saved, the setting is read again; without an answer, the sheet waits for that
 * read before it offers the switch again. While the read has failed, nothing is sent.
 */
export type FeatureId =
  | "tracked-selling"
  | "transfers"
  | "counts"
  | "self-approval"
  | "purchase-orders";

export function featurePanel(id: FeatureId): string {
  return `feature:${id}`;
}

interface Values {
  target: boolean;
  reason: string;
  confirmed: boolean;
}

/** A reason field: asked always, or only when switching on; its words and its limit. */
interface ReasonSpec {
  always: boolean;
  max: number;
  label: string;
  hint: string;
  error: string;
}

type Line = Exclude<SwitchAnswer, { kind: "saved" }>;

/** The required box; its error rides on the box, so the first-invalid focus lands here and reads it. */
function ConfirmBox({
  label,
  error,
  checked,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  error: string | undefined;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}>) {
  const errId = useId();
  return (
    <div className="d-field">
      <label className="d-check">
        <input
          type="checkbox"
          aria-required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errId : undefined}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span>{label}</span>
      </label>
      {error ? (
        <p className="err" id={errId} role="alert">
          <Ic name="alert" size="sm" /> {error}
        </p>
      ) : null}
    </div>
  );
}

/** The last answer, a failed re-read, or a switch already in the asked state. */
function Notices({
  line,
  readFailed,
  reread,
  already,
}: Readonly<{ line?: Line; readFailed: boolean; reread: () => void; already: boolean }>) {
  const c = useOrgWriteCopy();
  return (
    <>
      {line ? <WriteLine text={line.text} code={line.code} requestId={line.requestId} /> : null}
      {readFailed ? <RereadLine text={c.rereadFailed} retry={c.retry} onRetry={reread} /> : null}
      {already ? <output className="d-org-now">{c.switchAlready}</output> : null}
    </>
  );
}

/** What the values allow: whether a reason is asked, and what still blocks sending. */
function checkOf(values: Values, spec: ReasonSpec | undefined, box: boolean, warned: boolean) {
  const askReason = spec !== undefined && (spec.always || values.target);
  const reason = values.reason.trim();
  return {
    askReason,
    reason,
    reasonBad: askReason && (reason === "" || reason.length > (spec?.max ?? 0)),
    boxBad: box && !values.confirmed,
    dirty: (askReason && reason !== "") || values.confirmed,
    // The safe default focus: Cancel, unless the only thing to do is write the reason.
    focusFirst: askReason && !warned ? "textarea" : "[data-sheet-cancel]",
  };
}

/** The warning, what the change does and who it applies to, and what is not met yet. */
function Explain({
  target,
  tenantName,
  body,
  unmet,
  warning,
  now,
}: Readonly<{
  now?: string;
  target: boolean;
  tenantName: string;
  body: (on: boolean) => string;
  unmet: React.ReactNode;
  warning?: { title: string; body: string };
}>) {
  const c = useOrgWriteCopy();
  return (
    <>
      {warning ? (
        <div className="d-linebanner d-linebanner--warn d-org-confirm">
          <p>
            <strong>{warning.title}</strong>
          </p>
          <p>{warning.body}</p>
        </div>
      ) : null}
      <div className="d-org-confirm">
        {now ? (
          <p className="d-org-now">
            {c.nowCurrent} <strong>{now}</strong>
          </p>
        ) : null}
        <p>{body(target)}</p>
        <p className="d-muted">{c.switchRecorded(tenantName)}</p>
      </div>
      {target && unmet ? (
        <div className="d-org-confirm">
          {unmet}
          <p className="d-muted">{c.switchUnmet}</p>
        </div>
      ) : null}
    </>
  );
}

function ReasonField({
  spec,
  value,
  error,
  disabled,
  onChange,
}: Readonly<{
  spec: ReasonSpec;
  value: string;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}>) {
  return (
    <Field label={spec.label} hint={spec.hint} error={error} required>
      {(f) => (
        <span className="d-input d-prod-textarea">
          <textarea
            id={f.id}
            aria-describedby={f.describedBy}
            aria-invalid={f.invalid || undefined}
            aria-required
            dir="auto"
            rows={3}
            maxLength={spec.max}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          />
        </span>
      )}
    </Field>
  );
}

function FeatureSheet(
  p: Readonly<{
    panel: string;
    title: string;
    tenantName: string;
    /** The switch as last read. */
    enabled: boolean;
    /** The last read of the setting failed (cached values may still show). */
    readFailed: boolean;
    reread: () => void;
    /** The action's name for a direction ("Switch on stock transfers"). */
    label: (on: boolean) => string;
    /** What the change does, in the classic catalog's words. */
    body: (on: boolean) => string;
    /** The conditions not met now, as the row lists them (shown while switching on). */
    unmet: React.ReactNode;
    reason?: ReasonSpec;
    /** A warning above the form (the VAT accountant warning). */
    warning?: { title: string; body: string };
    /** The value as last read, in words (shown, so a re-read after a refusal is seen). */
    now?: string;
    /** A box that must be ticked before anything is sent. */
    confirmBox?: { label: string; error: string };
    /** The send button's words, when they differ from the opener's. */
    submit?: (on: boolean) => string;
    sw: FeatureSwitch;
    draft: DraftRef;
    onClose: () => void;
    onSaved: (note: string) => void;
  }>,
): React.JSX.Element {
  const c = useOrgWriteCopy();
  const qc = useQueryClient();
  const sheet = useWriteSheet<Values>(p.draft, p.panel);
  const { formId, form, pending } = sheet;
  const [values, setValues] = useState<Values>(
    // A restored draft never brings the confirmation back ticked: confirming is a fresh act.
    () =>
      form.restored
        ? { ...form.restored, confirmed: false }
        : { target: !p.enabled, reason: "", confirmed: false },
  );
  const [line, setLine] = useState<Line | undefined>();
  const [tried, setTried] = useState(false);
  const spec = p.reason;
  const { askReason, reason, reasonBad, boxBad, dirty, focusFirst } = checkOf(
    values,
    spec,
    p.confirmBox !== undefined,
    p.warning !== undefined,
  );
  form.sync(values, dirty);
  const already = !pending && p.enabled === values.target;
  const submitLabel = p.submit ?? p.label;
  const blocked = already || p.readFailed;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (sheet.blocked() || blocked) return;
    setTried(true);
    if (reasonBad || boxBad) {
      sheet.focusInvalid();
      return; // nothing is sent
    }
    setLine(undefined);
    await sheet.run(
      form,
      async () => {
        const answer = await p.sw.send(values.target, askReason ? reason : undefined);
        if (answer.kind === "saved") {
          form.settle();
          p.onSaved(answer.note);
          return true;
        }
        // Every refusal already reads the setting again (the switch hooks). Without an answer,
        // whether it changed is unknown: wait for that read before the switch is offered again.
        if (answer.kind === "unknown") {
          await qc.refetchQueries({ queryKey: p.sw.queryKey }, { cancelRefetch: false });
        }
        setLine(answer);
        return false;
      },
      () => setLine({ kind: "unknown", text: c.unknown }),
    );
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={pending}
      onClose={p.onClose}
      title={p.title}
      productName={p.tenantName}
      initialFocus={focusFirst}
      formId={formId}
      submitLabel={submitLabel(values.target)}
      submitDisabled={sheet.waiting || blocked}
    >
      <Notices line={line} readFailed={p.readFailed} reread={p.reread} already={already} />
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-org-form">
        <Explain
          target={values.target}
          tenantName={p.tenantName}
          body={p.body}
          unmet={p.unmet}
          warning={p.warning}
          now={p.now}
        />
        {askReason && spec ? (
          <ReasonField
            spec={spec}
            value={values.reason}
            error={tried && reasonBad ? spec.error : undefined}
            disabled={pending}
            onChange={(reason) => setValues((v) => ({ ...v, reason }))}
          />
        ) : null}
        {p.confirmBox ? (
          <ConfirmBox
            label={p.confirmBox.label}
            error={tried && boxBad ? p.confirmBox.error : undefined}
            checked={values.confirmed}
            disabled={pending}
            onChange={(confirmed) => setValues((v) => ({ ...v, confirmed }))}
          />
        ) : null}
      </form>
    </FormSheet>
  );
}

/** The open switch sheet, its draft and the saved toast, held by a view for every switch in it. */
export interface SwitchHost {
  allowed: Set<string>;
  current: string | null;
  open: (panel: string) => void;
  close: () => void;
  draft: DraftRef;
  saved: (note: string) => void;
  tenantName: string;
}

/** One panel, draft and toast for the switches `allowed` (panel values) of a view. */
export function useSwitchHost(
  focus: PanelFocus,
  allowed: Set<string>,
  tenantName: string,
): { host: SwitchHost; toast: React.JSX.Element } {
  const shows = (value: string) => allowed.has(value);
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();
  const host: SwitchHost = {
    allowed,
    current: panel.panel,
    open: panel.open,
    close: panel.close,
    draft,
    saved: (note) => {
      toast.note(note);
      panel.close();
    },
    tenantName,
  };
  return { host, toast: <SavedToast note={toast.toast} onDone={toast.clear} /> };
}

type SheetProps = Parameters<typeof FeatureSheet>[0];

/** A switch: its opener, and its sheet while open (kept open while its read is not ok). */
export function SwitchControl({
  host,
  openerId,
  opener = true,
  notReady = false,
  ...sheet
}: Readonly<
  Omit<SheetProps, "tenantName" | "draft" | "onClose" | "onSaved"> & {
    host: SwitchHost;
    openerId: string;
    /** False while the read is not ok: an open sheet stays, but nothing new is offered. */
    opener?: boolean;
    /** RT-1804: the read says the server would refuse switching on (its own readiness flag). */
    notReady?: boolean;
  }
>) {
  const c = useOrgWriteCopy();
  if (!host.allowed.has(sheet.panel)) return null;
  // RT-1804: switching on with conditions still unmet is refused by the server, so the button says
  // so instead of looking live: it stays focusable (aria-disabled) and points at its reason.
  const blocked = !sheet.enabled && notReady;
  const noteId = `${openerId}-blocked`;
  return (
    <>
      {opener ? (
        <div className="d-org-actions">
          <Button
            id={openerId}
            aria-disabled={blocked ? true : undefined}
            aria-describedby={blocked ? noteId : undefined}
            onClick={() => {
              if (!blocked) host.open(sheet.panel);
            }}
          >
            {sheet.label(!sheet.enabled)}
          </Button>
          {blocked ? (
            <p id={noteId} className="d-muted">
              {c.switchBlocked}
            </p>
          ) : null}
        </div>
      ) : null}
      {host.current === sheet.panel ? (
        <FeatureSheet
          {...sheet}
          tenantName={host.tenantName}
          draft={host.draft}
          onClose={host.close}
          onSaved={host.saved}
        />
      ) : null}
    </>
  );
}
