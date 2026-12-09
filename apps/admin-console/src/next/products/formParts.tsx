import type { MessageKey } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { type ReactNode, useEffect, useState } from "react";
import { Button, ConfirmDialog } from "../ui";
import { Sheet } from "./Sheet";
import type { WriteNotice } from "./WriteNotice";
import type { ProductsCopy } from "./copy";
import type { useDraftForm } from "./draft";

/**
 * RT-1741 what the product page's forms share (the edit sheet, a store's values, a new code): the
 * discard question, focus on the first field in error, and Reload after a stale write.
 */

/** Unsaved changes are never dropped silently: the one question every form asks before leaving. */
export function DiscardDialog({
  c,
  onDiscard,
  onKeep,
}: Readonly<{ c: ProductsCopy; onDiscard: () => void; onKeep: () => void }>): React.JSX.Element {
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

/** The first field in error takes focus after a blocked submit (AC7): call the returned function. */
export function useFocusFirstInvalid(formId: string): () => void {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick === 0) return;
    document.getElementById(formId)?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [tick, formId]);
  return () => setTick((n) => n + 1);
}

/**
 * Reload after a stale write: read the product again and hand it to `apply` (which merges what was
 * typed). The notice says what came back; a product retired meanwhile locks the form.
 */
export function useReloadWrite(
  reload: () => Promise<CatalogProductDetail | undefined>,
  reloadedKey: MessageKey,
  setNotice: (notice: WriteNotice) => void,
  setLocked: (locked: boolean) => void,
): { reloading: boolean; run: (apply: (fresh: CatalogProductDetail) => void) => Promise<void> } {
  const [reloading, setReloading] = useState(false);
  async function run(apply: (fresh: CatalogProductDetail) => void): Promise<void> {
    setReloading(true);
    const fresh = await reload();
    setReloading(false);
    if (!fresh) {
      setNotice({ kind: "info", messageKey: "catalog.edit.reloadFailed" });
      return;
    }
    apply(fresh);
    const retired = fresh.summary.status === "retired";
    setLocked(retired);
    setNotice(
      retired
        ? { kind: "render", render: { kind: "retired" } }
        : { kind: "info", messageKey: reloadedKey },
    );
  }
  return { reloading, run };
}

/** What a sheet form needs of its draft (`useDraftForm`) to close safely. */
type SheetDraft = Pick<ReturnType<typeof useDraftForm>, "ask" | "setAsk" | "settle">;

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
  children,
}: Readonly<{
  c: ProductsCopy;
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
  children: ReactNode;
}>): React.JSX.Element {
  function leave(): void {
    form.settle();
    onClose();
  }
  function requestClose(): void {
    if (form.ask || busy) return;
    if (dirty) form.setAsk(true);
    else leave();
  }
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
            <Button onClick={requestClose} disabled={busy}>
              {c.cancel}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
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
      {form.ask ? (
        <DiscardDialog c={c} onDiscard={leave} onKeep={() => form.setAsk(false)} />
      ) : null}
    </>
  );
}
