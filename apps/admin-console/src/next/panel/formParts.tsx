import { type ReactNode, useEffect, useState } from "react";
import { Button, ConfirmDialog, Field } from "../ui";
import { Sheet } from "./Sheet";
import type { PanelCopy } from "./copy";
import type { useDraftForm } from "./draft";

/**
 * RT-1741 / RT-1752 what a VNext panel's forms share (the product edit sheet, a store's values, a
 * new code, a brand): the discard question, focus on the first field in error, and the form sheet.
 */

/** Unsaved changes are never dropped silently: the one question every form asks before leaving. */
export function DiscardDialog({
  c,
  onDiscard,
  onKeep,
}: Readonly<{ c: PanelCopy; onDiscard: () => void; onKeep: () => void }>): React.JSX.Element {
  return (
    <ConfirmDialog
      title={c.discardTitle}
      body={<p>{c.discardBody}</p>}
      confirmLabel={c.discard}
      cancelLabel={c.keepEditing}
      destructive
      onConfirm={onDiscard}
      onCancel={onKeep}
    />
  );
}

/**
 * The first field in error takes focus after a blocked submit (AC7): call the returned function.
 * It searches the form's sheet in page order (RT-1759): a sheet with its own product search keeps
 * some fields outside the form, because forms do not nest. Another form's fields are skipped.
 */
export function useFocusFirstInvalid(formId: string): () => void {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick === 0) return;
    const form = document.getElementById(formId);
    const scope = form?.closest<HTMLElement>('[role="dialog"]') ?? form;
    const fields = scope?.querySelectorAll<HTMLElement>('[aria-invalid="true"]') ?? [];
    // In page order, skipping another form's fields (a sheet that hosts more than one form).
    const own = (el: HTMLElement) => {
      const owner = el.closest("form");
      return owner === null || owner === form;
    };
    Array.from(fields).find(own)?.focus();
  }, [tick, formId]);
  return () => setTick((n) => n + 1);
}

/** What a sheet form needs of its draft (`useDraftForm`) to close safely. */
type SheetDraft = Pick<ReturnType<typeof useDraftForm>, "ask" | "setAsk" | "settle">;

/**
 * How a sheet form closes: nothing while a write is in flight or the question is up; the discard
 * question when it has changes; else it settles its draft and closes. `discard` is the dialog.
 */
export function sheetCloser(
  c: PanelCopy,
  form: SheetDraft,
  dirty: boolean,
  busy: boolean,
  onClose: () => void,
): { requestClose: () => void; discard: ReactNode } {
  function leave(): void {
    form.settle();
    onClose();
  }
  return {
    requestClose: () => {
      if (form.ask || busy) return;
      if (dirty) form.setAsk(true);
      else leave();
    },
    discard: form.ask ? (
      <DiscardDialog c={c} onDiscard={leave} onKeep={() => form.setAsk(false)} />
    ) : null,
  };
}

/**
 * A form in the side sheet (a new code, a brand): Cancel and the submit in the footer, and the
 * discard question before unsaved changes are dropped. Close (the button, Esc, the backdrop,
 * Cancel) does nothing while a write is in flight, and asks first when the form has changes.
 */
export function FormSheet({
  c,
  form,
  dirty,
  busy,
  onClose,
  title,
  productName,
  initialFocus,
  formId,
  submitLabel,
  submitDisabled,
  submitVariant = "primary",
  children,
}: Readonly<{
  c: PanelCopy;
  form: SheetDraft;
  dirty: boolean;
  busy: boolean;
  onClose: () => void;
  title: string;
  productName?: string;
  initialFocus: string;
  formId: string;
  submitLabel: string;
  /** Besides `busy`: a locked form or the shared rate-limit window. */
  submitDisabled: boolean;
  /** A destructive step (cancel, short-close) submits as danger. */
  submitVariant?: "primary" | "danger";
  children: ReactNode;
}>): React.JSX.Element {
  const { requestClose, discard } = sheetCloser(c, form, dirty, busy, onClose);
  return (
    <>
      <Sheet
        title={title}
        productName={productName}
        closeLabel={c.close}
        initialFocus={initialFocus}
        onClose={requestClose}
        footer={
          <>
            <Button onClick={requestClose} disabled={busy} data-sheet-cancel>
              {c.cancel}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant={submitVariant}
              disabled={busy || submitDisabled}
              aria-busy={busy || undefined}
            >
              {submitLabel}
            </Button>
          </>
        }
      >
        {children}
      </Sheet>
      {discard}
    </>
  );
}

type Pairs = ReadonlyArray<readonly [string, string]>;

const optionsOf = (pairs: Pairs) =>
  pairs.map(([v, text]) => (
    <option key={v} value={v}>
      {text}
    </option>
  ));

/**
 * A select over a list a form reads (categories, brands, a count's products and locations), as
 * `[value, text]` pairs. Moved from the product edit fields (RT-1753). `groups`, when given, are
 * shown as labelled option groups after `options` (a store's time zone: common, then all others).
 */
export function RefSelect({
  label,
  hint,
  error,
  required,
  value,
  options,
  groups,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  value: string;
  options: Pairs;
  groups?: ReadonlyArray<{ label: string; options: Pairs }>;
  disabled: boolean;
  onChange: (id: string) => void;
}>) {
  return (
    <Field label={label} error={error} hint={hint} required={required}>
      {(ids) => (
        <span className="d-input">
          <select
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid || undefined}
            aria-required={ids.required || undefined}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          >
            {optionsOf(options)}
            {groups?.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {optionsOf(g.options)}
              </optgroup>
            ))}
          </select>
        </span>
      )}
    </Field>
  );
}
