import {
  type KeyedIntent,
  type LevelFormErrors,
  type LevelFormValues,
  type LevelTarget,
  type LevelWriteOp,
  type LevelWriteRender,
  buildSetBody,
  expectedUpdatedAtOf,
  hasErrors,
  intentFingerprint,
  isUnchanged,
  keepsKey,
  keyForIntent,
  levelOf,
  levelValuesOf,
  mergeLevelReload,
  validateLevelForm,
} from "@/catalog-core/stockLevelLogic";
import { useRetireStockLevel, useSetStockLevel } from "@/catalog-core/useStockLevels";
import { type MessageKey, useT } from "@/i18n";
import type {
  ProductStockLevels,
  StoreStockLevel,
  TenantStockLevel,
} from "@/lib/stock-level-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { Button, ConfirmDialog, Field, TextInput } from "../ui";
import { levelPanelOf } from "./StockLevels";
import type { ProductsCopy } from "./copy";

/**
 * RT-1757 (RT-1745 W4) set or remove ONE stock level of a product: the tenant level or one store's
 * level, which replaces the tenant level in that store as a pair (RT-1064 TH-3). The rules are the
 * classic drawer's, shared from catalog-core:
 *
 * - Values are exact decimal strings (TH-2), sent as typed (ends trimmed, Arabic digits as 0-9),
 *   never parsed or rounded; `critical <= reorder` is checked here and by the server, whose 422
 *   lands on the critical field.
 * - Every write sends `expectedUpdatedAt` (TH-4). A 409 `stale_write` reads the levels again at once
 *   and says so: a field the person changed keeps what they typed, the others take the fresh value.
 * - Set is keyed (TH-4): a retry of the same intent (same target and body, after an answer that may
 *   not have been final) reuses its Idempotency-Key. The key is held per query client by tenant,
 *   product and level, so closing the sheet and opening it again still retries with the same key.
 * - Remove asks first, unkeyed, with the level's `updatedAt` as read. A 404 means it was already
 *   gone: the levels are read again and the page says so.
 */

type Level = TenantStockLevel | StoreStockLevel | null;

/** The sheet's draft: what is typed, what it was typed over, and the level as last read. */
interface LevelDraft {
  values: LevelFormValues;
  base: LevelFormValues;
  seen: Level;
  /** Kept with the draft so a form brought back by Back stays locked. */
  locked?: boolean;
}

export type LevelOutcome = "saved" | "removed" | "gone";

const intentsByClient = new WeakMap<QueryClient, Map<string, KeyedIntent>>();

function heldIntents(qc: QueryClient): Map<string, KeyedIntent> {
  let held = intentsByClient.get(qc);
  if (!held) {
    held = new Map();
    intentsByClient.set(qc, held);
  }
  return held;
}

type Notice =
  | { kind: "render"; op: LevelWriteOp; render: LevelWriteRender }
  | { kind: "info"; messageKey: MessageKey };

const SERVER: LevelWriteRender = {
  kind: "banner",
  variant: "danger",
  messageKey: "catalog.write.error.server",
};

function messageOf(op: LevelWriteOp, render: LevelWriteRender): MessageKey {
  switch (render.kind) {
    case "banner":
      return render.messageKey;
    case "stale":
      return op === "retire"
        ? "catalog.stockLevels.error.staleRetire"
        : "catalog.stockLevels.error.stale";
    case "retired":
      return "catalog.stockLevels.error.retired";
    case "in-progress":
      return "catalog.stockLevels.error.inProgress";
    default:
      return "catalog.write.error.server";
  }
}

/** The level words on the shared write line (a failure is a banner, an info a status). */
function lineOf(notice: Notice): WriteNotice {
  if (notice.kind === "info") return notice;
  const { op, render } = notice;
  const requestId = "requestId" in render ? render.requestId : undefined;
  return {
    kind: "render",
    render: { kind: "banner", messageKey: messageOf(op, render), requestId },
  };
}

const fresh = (seen: Level): LevelDraft => {
  const base = levelValuesOf(seen);
  return { values: base, base, seen };
};

function LevelField({
  label,
  hint,
  value,
  error,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  hint: string;
  value: string;
  error: MessageKey | undefined;
  disabled: boolean;
  onChange: (value: string) => void;
}>) {
  const t = useT();
  return (
    <Field label={label} hint={hint} error={error ? t(error) : undefined}>
      {(ids) => (
        <TextInput
          id={ids.id}
          aria-describedby={ids.describedBy}
          invalid={ids.invalid}
          value={value}
          disabled={disabled}
          dir="ltr"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          className="d-mono"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

interface Props {
  c: ProductsCopy;
  target: LevelTarget;
  levels: ProductStockLevels;
  /** The store's name for a store level; unused for the tenant level. */
  storeName: string;
  tenantId: string;
  activeStoreId: string | null;
  productName: string;
  /** Read the levels again; `undefined` when the read failed. */
  reload: () => Promise<ProductStockLevels | undefined>;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  /** The write is over: the page says so and closes the panel. */
  onDone: (outcome: LevelOutcome) => void;
}

/** The sheet's writes: set (keyed) and remove (unkeyed), and what each answer does to the form. */
function useLevelWrites(p: Readonly<Props>, form: ReturnType<typeof useDraftForm<LevelDraft>>) {
  const qc = useQueryClient();
  const productId = p.levels.productId;
  const setLevel = useSetStockLevel(p.tenantId, p.activeStoreId, productId);
  const retire = useRetireStockLevel(p.tenantId, p.activeStoreId, productId);
  // The level as the server spells it, so a link in another case retries the same intent.
  const slot = `${p.tenantId}:${productId}:${levelPanelOf(p.target)}`;
  return {
    busy: setLevel.isPending || retire.isPending,
    set: async (draft: LevelDraft) => {
      const body = buildSetBody(draft.values, expectedUpdatedAtOf(draft.seen));
      const held = heldIntents(qc);
      const intent = keyForIntent(held.get(slot), intentFingerprint(p.target, body));
      held.set(slot, intent);
      const res = await setLevel.mutateAsync({
        target: p.target,
        body,
        idempotencyKey: intent.key,
      });
      // A throw above keeps the key: the request may have been written, so saving again retries it.
      if (res.ok || !keepsKey(res.status)) held.delete(slot);
      return res;
    },
    retire: (seen: NonNullable<Level>) =>
      retire.mutateAsync({ target: p.target, expectedUpdatedAt: seen.updatedAt }),
    track: form.track,
  };
}

/** Remove, under the form: what it does, then the confirm (the sheet asks first). */
function RemoveSection({
  formId,
  isTenant,
  store,
  busy,
  onStart,
}: Readonly<{
  formId: string;
  isTenant: boolean;
  store: React.ReactNode;
  busy: boolean;
  onStart: () => void;
}>) {
  const t = useT();
  return (
    <section className="d-prod-levelremove" aria-labelledby={`${formId}-rm`}>
      <h3 id={`${formId}-rm`}>{t("catalog.stockLevels.retire.title")}</h3>
      <p className="d-muted">
        {isTenant
          ? t("catalog.stockLevels.retire.tenantSub")
          : t.rich("catalog.stockLevels.retire.storeSub", { store })}
      </p>
      {/* Not disabled while a write runs (focus comes back here after a remove): it does nothing. */}
      <Button
        id={`${formId}-rmb`}
        aria-disabled={busy || undefined}
        size="sm"
        variant="danger"
        onClick={() => {
          if (!busy) onStart();
        }}
      >
        {t("catalog.stockLevels.retire.start")}
      </Button>
    </section>
  );
}

/**
 * After a remove that did not close the sheet, focus goes back to Remove; when Remove is gone, to
 * the first field; when the form is locked too (the product turned out retired), to the close button.
 */
function useRefocusAfterRemove(formId: string): () => void {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick === 0) return;
    const form = document.getElementById(formId);
    const field = form?.querySelector<HTMLElement>("input:enabled");
    const close = form
      ?.closest('[role="dialog"]')
      ?.querySelector<HTMLElement>("[data-drawer-close]");
    (document.getElementById(`${formId}-rmb`) ?? field ?? close)?.focus();
  }, [tick, formId]);
  return () => setTick((n) => n + 1);
}

export function LevelSheet(p: Readonly<Props>): React.JSX.Element {
  const { c, target } = p;
  const t = useT();
  const formId = useId();
  const waiting = useRateLimit().active;
  const form = useDraftForm<LevelDraft>(p.draft, p.panel);
  const [draft, setDraft] = useState<LevelDraft>(
    () => form.restored ?? fresh(levelOf(p.levels, target)),
  );
  const writes = useLevelWrites(p, form);
  const focusInvalid = useFocusFirstInvalid(formId);
  const [errors, setErrors] = useState<LevelFormErrors>({});
  // The item turned out to be retired: its levels are read-only from now on.
  // The product turned out retired: read-only from now on, also when Back brings the draft back.
  const [locked, setLocked] = useState(() => form.restored?.locked === true);
  // A write and what follows its answer (a stale re-read) hold the sheet: nothing closes meanwhile.
  const [working, setWorking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const refocus = useRefocusAfterRemove(formId);
  // Two quick confirms send one remove: the pending flag reaches the render a tick late.
  const removing = useRef(false);
  const [notice, setNotice] = useState<Notice | undefined>();
  const [reloadFailed, setReloadFailed] = useState(false);
  const { values, base, seen } = draft;
  const dirty = values.reorder !== base.reorder || values.critical !== base.critical;
  form.sync({ ...draft, locked }, dirty);
  const busy = writes.busy || working;
  const run = async (write: () => Promise<boolean>, thrown: () => void): Promise<void> => {
    setWorking(true);
    await writes.track(write, thrown);
    setWorking(false);
  };
  const store = <bdi>{p.storeName}</bdi>;
  const isTenant = target.kind === "tenant";

  function change(next: Partial<LevelFormValues>): void {
    const merged = { ...values, ...next };
    setDraft((d) => ({ ...d, values: merged }));
    // An error already shown clears as soon as the value is fixed.
    if (hasErrors(errors)) setErrors(validateLevelForm(merged));
  }

  /** After a stale write: read again, keep what was typed, take the fresh precondition. */
  async function reloadAfterStale(op: LevelWriteOp, requestId: string | undefined): Promise<void> {
    const levels = await p.reload();
    setNotice({ kind: "render", op, render: { kind: "stale", requestId } });
    setReloadFailed(!levels);
    if (!levels) return;
    const next = fresh(levelOf(levels, target));
    // What was typed is kept for a remove too; the untouched fields take the fresh values.
    setDraft((d) => ({ ...next, values: mergeLevelReload(d.base, d.values, next.base) }));
    setErrors({});
  }

  async function failed(op: LevelWriteOp, render: LevelWriteRender): Promise<void> {
    if (render.kind === "critical") {
      setErrors({ critical: "catalog.stockLevels.error.criticalAboveReorder" });
      focusInvalid();
    } else if (render.kind === "stale") {
      await reloadAfterStale(op, render.requestId);
    } else {
      if (render.kind === "retired") setLocked(true);
      setNotice({ kind: "render", op, render });
    }
  }

  function finish(outcome: LevelOutcome): boolean {
    form.settle();
    p.onDone(outcome);
    return true;
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || locked || waiting) return;
    setNotice(undefined);
    setReloadFailed(false);
    const found = validateLevelForm(values);
    setErrors(found);
    if (hasErrors(found)) {
      focusInvalid();
      return;
    }
    if (isUnchanged(seen, buildSetBody(values, expectedUpdatedAtOf(seen)))) {
      setNotice({ kind: "info", messageKey: "catalog.edit.noChanges" });
      return;
    }
    await run(
      async () => {
        const res = await writes.set(draft);
        if (res.ok) return finish("saved");
        await failed("set", res.render);
        return false;
      },
      () => setNotice({ kind: "render", op: "set", render: SERVER }),
    );
  }

  function confirmClosed(): void {
    setConfirming(false);
    refocus();
  }

  async function confirmRetire(): Promise<void> {
    if (seen === null || busy || waiting || removing.current) return;
    removing.current = true;
    setNotice(undefined);
    setReloadFailed(false);
    await run(
      async () => {
        const res = await writes.retire(seen);
        if (res.ok) return finish("removed");
        if (res.render.kind === "gone") {
          await p.reload();
          return finish("gone");
        }
        await failed("retire", res.render);
        confirmClosed();
        return false;
      },
      () => {
        confirmClosed();
        setNotice({ kind: "render", op: "retire", render: SERVER });
      },
    );
    removing.current = false;
  }

  return (
    <>
      <FormSheet
        c={c}
        form={form}
        dirty={dirty}
        busy={busy}
        onClose={p.onClose}
        title={
          isTenant
            ? t("catalog.stockLevels.drawer.tenantTitle")
            : t("catalog.stockLevels.drawer.storeTitle", { store: p.storeName })
        }
        productName={p.productName}
        initialFocus="input"
        formId={formId}
        submitLabel={t("catalog.stockLevels.save")}
        submitDisabled={locked || waiting}
      >
        <p className="d-muted">
          {isTenant
            ? t("catalog.stockLevels.drawer.tenantSub")
            : t.rich("catalog.stockLevels.drawer.storeSub", { store })}
        </p>
        {notice ? <WriteNoticeLine notice={lineOf(notice)} /> : null}
        {reloadFailed ? (
          <WriteNoticeLine
            notice={{ kind: "info", messageKey: "catalog.stockLevels.error.reloadFailed" }}
          />
        ) : null}
        <form
          id={formId}
          onSubmit={(e) => void onSubmit(e)}
          noValidate
          className="d-prod-editfields"
        >
          <LevelField
            label={t("catalog.stockLevels.field.reorder")}
            hint={t("catalog.stockLevels.field.reorderHint")}
            value={values.reorder}
            error={errors.reorder}
            disabled={locked || busy}
            onChange={(reorder) => change({ reorder })}
          />
          <LevelField
            label={t("catalog.stockLevels.field.critical")}
            hint={t("catalog.stockLevels.field.criticalHint")}
            value={values.critical}
            error={errors.critical}
            disabled={locked || busy}
            onChange={(critical) => change({ critical })}
          />
        </form>
        {seen !== null && !locked ? (
          <RemoveSection
            formId={formId}
            isTenant={isTenant}
            store={store}
            busy={busy}
            onStart={() => {
              setNotice(undefined);
              setConfirming(true);
            }}
          />
        ) : null}
      </FormSheet>
      {confirming ? (
        <ConfirmDialog
          title={t("catalog.stockLevels.retire.confirmLabel")}
          body={
            <p>
              {isTenant
                ? t("catalog.stockLevels.retire.tenantPrompt")
                : t.rich("catalog.stockLevels.retire.storePrompt", { store })}
            </p>
          }
          confirmLabel={t("catalog.stockLevels.retire.confirm")}
          cancelLabel={c.cancel}
          destructive
          busy={busy}
          confirmDisabled={waiting}
          onConfirm={() => void confirmRetire()}
          onCancel={() => {
            if (!busy) confirmClosed();
          }}
        />
      ) : null}
    </>
  );
}
