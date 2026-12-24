import { type MessageKey, useT } from "@/i18n";
import type { WriteState } from "@/lib/usePurchasing";
import { type ReactNode, useId, useRef, useState } from "react";
import { DateEcho } from "../DateEcho";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { ConfirmDialog, Field, Note, TextInput } from "../ui";
import { useCountsCopy } from "./countsCopy";

/**
 * RT-1759 (W6a) what both Purchasing create sheets share: the form state kept across Back, the check
 * then confirm then send flow (one send at a time, through the page's held write), the sheet with
 * its confirm, a plain text field, and the write's answer.
 */

interface Checked<B> {
  ok: boolean;
  body?: B;
  errors: Partial<Record<string, MessageKey>>;
}

/**
 * A create sheet's state: the values (restored after Back), the field errors of the last check, the
 * body waiting on its confirm, and `send`, which the confirm runs once however often it is clicked.
 */
export function useCreateForm<D, B, S = unknown>({
  write,
  draft,
  panel,
  blank,
  dirtyOf,
  onDone,
}: Readonly<{
  write: Pick<WriteState<S>, "pending"> & { submit: (body: B) => Promise<S | undefined> };
  draft: DraftRef;
  panel: string;
  blank: () => D;
  dirtyOf: (values: D) => boolean;
  /** `saved` is what the server answered. */
  onDone: (saved: S) => void;
}>) {
  const t = useT();
  const formId = useId();
  const form = useDraftForm<D>(draft, panel);
  const focusInvalid = useFocusFirstInvalid(formId);
  const [values, setValues] = useState<D>(() => form.restored ?? blank());
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const [asking, setAsking] = useState<B | null>(null);
  const running = useRef(false);
  const dirty = dirtyOf(values);
  form.sync(values, dirty);

  /** Show what the check found; with nothing to show, ask to confirm its body. */
  function check(built: Checked<B>): void {
    setErrors(Object.fromEntries(Object.entries(built.errors).map(([k, v]) => [k, v && t(v)])));
    if (!built.ok || !built.body) {
      focusInvalid();
      return;
    }
    setAsking(built.body);
  }

  async function send(body: B): Promise<void> {
    if (running.current) return;
    running.current = true;
    await form.track(
      async () => {
        const saved = await write.submit(body);
        setAsking(null);
        if (!saved) return false;
        form.settle();
        onDone(saved);
        return true;
      },
      () => setAsking(null),
    );
    running.current = false;
  }

  return {
    form,
    formId,
    values,
    edit: (patch: (v: D) => D) => setValues(patch),
    errors,
    asking,
    cancelAsk: () => {
      if (!write.pending) setAsking(null);
    },
    check,
    send,
    dirty,
  };
}

/** The sheet of a create, its footer submit, and the confirm once the check found nothing. */
export function CreateSheetFrame<D, B>({
  f,
  write,
  title,
  storeName,
  submitLabel,
  confirm,
  onClose,
  initialFocus = "select",
  children,
}: Readonly<{
  f: ReturnType<typeof useCreateForm<D, B>>;
  write: Pick<WriteState<unknown>, "pending" | "banner">;
  title: string;
  storeName: string;
  submitLabel: string;
  confirm: (body: B) => Omit<ConfirmProps, "store" | "busy" | "onConfirm" | "onCancel">;
  onClose: () => void;
  initialFocus?: string;
  children: ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const asking = f.asking;
  return (
    <>
      <FormSheet
        c={c}
        form={f.form}
        dirty={f.dirty}
        busy={write.pending}
        onClose={onClose}
        title={title}
        productName={storeName}
        initialFocus={initialFocus}
        formId={f.formId}
        submitLabel={
          write.banner?.variant === "warning" ? t("purchasing.v.sendAgain") : submitLabel
        }
        submitDisabled={false}
      >
        {children}
      </FormSheet>
      {asking ? (
        <CreateConfirm
          {...confirm(asking)}
          store={storeName}
          busy={write.pending}
          onConfirm={() => void f.send(asking)}
          onCancel={f.cancelAsk}
        />
      ) : null}
    </>
  );
}

/** What every create sheet gets from its section: the held write, the draft and the two exits. */
export interface CreateSheetProps<W> {
  storeName: string;
  /** The section's write: its held key outlives the sheet (Back, then a restored draft). */
  write: W;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  onDone: () => void;
}

/** The document's date (required) and its optional note, the last two fields of both sheets. */
export function DateNoteFields<D extends { businessDate: string; note: string }>({
  f,
  disabled,
}: Readonly<{
  f: Pick<ReturnType<typeof useCreateForm<D, unknown>>, "values" | "edit" | "errors">;
  disabled: boolean;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  return (
    <>
      <TextField
        label={t("purchasing.field.businessDate")}
        error={f.errors.businessDate}
        required
        type="date"
        value={f.values.businessDate}
        disabled={disabled}
        onChange={(businessDate) => f.edit((v) => ({ ...v, businessDate }))}
      />
      <DateEcho value={f.values.businessDate} />
      <TextField
        label={t("purchasing.field.note")}
        optionalLabel={c.optional}
        value={f.values.note}
        disabled={disabled}
        onChange={(note) => f.edit((v) => ({ ...v, note }))}
      />
    </>
  );
}

/** A labelled text, date or left-to-right input. */
export function TextField({
  label,
  error,
  required,
  optionalLabel,
  type,
  dir = "auto",
  value,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  error?: string;
  required?: boolean;
  optionalLabel?: string;
  type?: "date";
  dir?: "ltr" | "auto";
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}>): React.JSX.Element {
  return (
    <Field label={label} error={error} required={required} optionalLabel={optionalLabel}>
      {(ids) => (
        <TextInput
          id={ids.id}
          aria-describedby={ids.describedBy}
          invalid={ids.invalid}
          type={type}
          dir={dir}
          autoComplete="off"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/**
 * What the last send answered, by its machine code (never the server's words): no clear answer
 * warns that the same details resend under the same key; a refusal says what to change.
 */
export function WriteBanner({
  write,
}: Readonly<{ write: Pick<WriteState<unknown>, "banner"> }>): React.JSX.Element | null {
  const t = useT();
  const b = write.banner;
  if (!b) return null;
  return (
    <div data-testid="purchasing-outcome">
      <Note kind={b.variant === "danger" ? "crit" : "warn"}>
        {t(b.messageKey)}
        {b.requestId ? ` (${b.requestId})` : null}
      </Note>
    </div>
  );
}

/**
 * Before a create is sent: what will be recorded (store, supplier, item count, the total as typed)
 * and its stock effect. The total is the operator's own figure; the server records the real one.
 */
interface ConfirmProps {
  title: string;
  store: string;
  supplier: string;
  count: number;
  total: string | null;
  effect: string;
  confirmLabel: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

function CreateConfirm({
  title,
  store,
  supplier,
  count,
  total,
  effect,
  confirmLabel,
  busy,
  onConfirm,
  onCancel,
}: Readonly<ConfirmProps>): React.JSX.Element {
  const t = useT();
  return (
    <ConfirmDialog
      title={title}
      body={
        <>
          <ul className="d-transfer-confirm" data-testid="purchasing-confirm">
            <li>{t("purchasing.confirm.store", { store })}</li>
            <li>{t("purchasing.confirm.supplier", { supplier })}</li>
            <li>{t("purchasing.confirm.lines", { count })}</li>
            {total === null ? null : (
              <li>
                {t.rich("purchasing.confirm.total", {
                  total: (
                    <bdi className="d-num" dir="ltr">
                      {total}
                    </bdi>
                  ),
                })}
              </li>
            )}
          </ul>
          <p className="d-muted">{t("purchasing.confirm.totalNote")}</p>
          <p>{effect}</p>
        </>
      }
      confirmLabel={confirmLabel}
      cancelLabel={t("purchasing.confirm.back")}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
