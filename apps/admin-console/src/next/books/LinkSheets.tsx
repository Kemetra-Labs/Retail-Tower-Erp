import { useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { cleanRef } from "@/lib/erpMappingLogic";
import { useRateLimit } from "@/lib/useRateLimit";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Mono } from "../panel/Mono";
import { AddResults, SearchRow } from "../panel/ProductFind";
import { Sheet } from "../panel/Sheet";
import { RefSelect } from "../panel/formParts";
import type { ScopeStoreRow } from "../types";
import { Button, Field, TextInput } from "../ui";
import { type LinkWrite, isFinal, linkShown } from "./LinkWrites";
import { SheetForm, WriteSheetFooter, useFocusSheetClose } from "./Writes";
import type { BooksCopy } from "./copy";

/**
 * RT-1789 (Books W2) the three link Sheets (RT-1746 plan 2.2): suggest an item link
 * (`?panel=link-item`, the product from the catalog picker, never a typed id), link a store's
 * warehouse (`?panel=link-store`, only stores with no stock warehouse yet) and set the transit
 * warehouse (`?panel=link-transit`). What is typed lives in the view, so Back or Close loses
 * nothing; it is cleared after a success. An empty reference is never sent. The Sheet is held while
 * its write is in flight, and once the answer is final it offers only Close.
 */

export const LINK_ITEM = "link-item";
export const LINK_STORE = "link-store";
export const LINK_TRANSIT = "link-transit";

interface SheetBase<V> {
  c: BooksCopy;
  write: LinkWrite<V>;
  /** The write started or settled: the panel is held while it is in flight. */
  onWrite: (busy: boolean) => void;
  /** The write was applied: the view clears what was typed. */
  onSaved: () => void;
  onClose: () => void;
}

export function LinkSheet<V>({
  c,
  write,
  onWrite,
  onSaved,
  onClose,
  title,
  submit,
  done,
  initialFocus,
  build,
  children,
}: Readonly<
  SheetBase<V> & {
    title: string;
    submit: string;
    done: string;
    initialFocus: string;
    /** The values to send, or null when a field is missing (its error then shows). */
    build: () => V | null;
    children: ReactNode;
  }
>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const waiting = useRateLimit().active;
  const finished = isFinal(write.outcome);
  const shown = linkShown(c, t, write, done);
  useFocusSheetClose(finished);
  // A final answer belongs to this opening: once the Sheet goes (Close, Back), the next opening
  // starts from the form, also when it is reached through history or a link.
  const last = useRef({ finished, reset: write.reset });
  last.current = { finished, reset: write.reset };
  useEffect(
    () => () => {
      if (last.current.finished) last.current.reset();
    },
    [],
  );
  // After a blocked send the first field in error takes focus, once it has rendered as such.
  const [blocked, setBlocked] = useState(0);
  useEffect(() => {
    if (blocked === 0) return;
    document
      .getElementById(formId)
      ?.querySelector<HTMLElement>('[aria-invalid="true"], [data-books-invalid]')
      ?.focus();
  }, [blocked, formId]);
  const close = () => {
    if (!write.pending) onClose();
  };
  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (write.pending || waiting) return;
    const vars = build();
    if (vars === null) {
      setBlocked((n) => n + 1);
      return;
    }
    onWrite(true);
    try {
      const outcome = await write.send(vars);
      if (outcome?.ok) onSaved();
    } finally {
      onWrite(false);
    }
  }
  return (
    <Sheet
      title={title}
      closeLabel={c.close}
      initialFocus={initialFocus}
      onClose={close}
      footer={
        <WriteSheetFooter
          c={c}
          finished={finished}
          pending={write.pending}
          formId={formId}
          cancel={t("common.cancel")}
          submit={submit}
          onCancel={close}
          onClose={onClose}
        />
      }
    >
      <SheetForm shown={shown} finished={finished} formId={formId} onSubmit={onSubmit}>
        {children}
      </SheetForm>
    </Sheet>
  );
}

/** An ERPNext reference as typed, left to right; "required" shows once a send was tried. */
export function RefField({
  label,
  hint,
  value,
  missing,
  error,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  value: string;
  missing: boolean;
  /** Another error than "required" (a length bound). */
  error?: string;
  disabled: boolean;
  onChange: (v: string) => void;
}>) {
  const t = useT();
  return (
    <Field label={label} hint={hint} required error={missing ? t("erp.map.form.required") : error}>
      {(ids) => (
        <TextInput
          id={ids.id}
          aria-describedby={ids.describedBy}
          aria-required="true"
          invalid={ids.invalid}
          className="d-mono"
          dir="ltr"
          autoComplete="off"
          data-books-ref=""
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** The reference of a draft that holds one (an item or a store link). */
function DraftRefField<D extends { ref: string }>({
  label,
  hint,
  draft,
  setDraft,
  tried,
  pending,
}: Readonly<{
  label: string;
  hint?: string;
  draft: D;
  setDraft: (d: D) => void;
  tried: boolean;
  pending: boolean;
}>) {
  return (
    <RefField
      label={label}
      hint={hint}
      value={draft.ref}
      missing={tried && cleanRef(draft.ref) === ""}
      disabled={pending}
      onChange={(ref) => setDraft({ ...draft, ref })}
    />
  );
}

// --- Suggest an item link ----------------------------------------------------------------

export interface ItemDraft {
  product: CatalogProduct | null;
  ref: string;
}

export const EMPTY_ITEM: ItemDraft = { product: null, ref: "" };

export interface SuggestVars {
  tenant_product_id: string;
  erpnext_item_ref: string;
}

function ProductPick({
  c,
  tenantId,
  draft,
  setDraft,
  disabled,
}: Readonly<{
  c: BooksCopy;
  tenantId: string;
  draft: ItemDraft;
  setDraft: (d: ItemDraft) => void;
  disabled: boolean;
}>) {
  const t = useT();
  const [q, setQ] = useState<string | null>(null);
  if (draft.product) {
    return (
      <div className="d-books-chosen">
        <dl className="d-kv">
          <dt>{c.chosenProduct}</dt>
          <dd>
            <bdi dir="auto">{draft.product.name}</bdi> <Mono value={draft.product.productId} />
          </dd>
        </dl>
        <Button size="sm" disabled={disabled} onClick={() => setDraft({ ...draft, product: null })}>
          {t("erp.map.items.suggestNew.change")}
        </Button>
      </div>
    );
  }
  return (
    <>
      <p className="d-muted">{t("erp.map.items.suggestNew.choose")}</p>
      <SearchRow label={c.pickProduct} disabled={disabled} onSearch={setQ} />
      {q === null ? null : (
        <AddResults
          q={q}
          tenantId={tenantId}
          disabled={disabled}
          listLabel={c.productsFound}
          addLabel={c.chooseProduct}
          onAdd={(p) => setDraft({ ...draft, product: p })}
        />
      )}
    </>
  );
}

export function SuggestSheet({
  tenantId,
  draft,
  setDraft,
  ...base
}: Readonly<
  SheetBase<SuggestVars> & {
    tenantId: string;
    draft: ItemDraft;
    setDraft: (d: ItemDraft) => void;
  }
>): React.JSX.Element {
  const t = useT();
  // Fields say "required" only once a send was tried.
  const [tried, setTried] = useState(false);
  const { c } = base;
  return (
    <LinkSheet
      {...base}
      title={t("erp.map.items.suggestNew.label")}
      submit={t("erp.map.items.suggest.action")}
      done={t("erp.map.items.notice.suggested")}
      initialFocus="input"
      build={() => {
        setTried(true);
        const ref = cleanRef(draft.ref);
        if (!draft.product || ref === "") return null;
        return { tenant_product_id: draft.product.productId, erpnext_item_ref: ref };
      }}
    >
      <>
        <p>{c.wholeTenant}</p>
        <ProductPick
          c={c}
          tenantId={tenantId}
          draft={draft}
          setDraft={setDraft}
          disabled={base.write.pending}
        />
        {tried && !draft.product ? (
          <p className="d-books-err" role="alert" data-books-invalid="" tabIndex={-1}>
            {c.productRequired}
          </p>
        ) : null}
        <DraftRefField
          label={t("erp.map.items.suggest.ref")}
          hint={t("erp.map.items.suggest.note")}
          draft={draft}
          setDraft={setDraft}
          tried={tried}
          pending={base.write.pending}
        />
      </>
    </LinkSheet>
  );
}

// --- Link a store's warehouse ------------------------------------------------------------

export interface StoreDraft {
  storeId: string;
  ref: string;
}

export const EMPTY_STORE: StoreDraft = { storeId: "", ref: "" };

export interface StoreVars {
  store_id: string;
  erpnext_warehouse_ref: string;
}

export function StoreSheet({
  stores,
  draft,
  setDraft,
  ...base
}: Readonly<
  SheetBase<StoreVars> & {
    /** The caller's stores with no active stock warehouse yet. */
    stores: readonly ScopeStoreRow[];
    draft: StoreDraft;
    setDraft: (d: StoreDraft) => void;
  }
>): React.JSX.Element {
  const t = useT();
  // Fields say "required" only once a send was tried.
  const [tried, setTried] = useState(false);
  const { c } = base;
  // A store linked meanwhile (or never offered) is not sent: it must be chosen again.
  const storeId = stores.some((s) => s.id === draft.storeId) ? draft.storeId : "";
  return (
    <LinkSheet
      {...base}
      title={c.linkStore}
      submit={t("erp.map.wh.set.action")}
      done={t("erp.map.wh.notice.set")}
      initialFocus="select"
      build={() => {
        setTried(true);
        const ref = cleanRef(draft.ref);
        if (storeId === "" || ref === "") return null;
        return { store_id: storeId, erpnext_warehouse_ref: ref };
      }}
    >
      <>
        <p>{c.linkStoreBody}</p>
        <RefSelect
          label={t("erp.map.wh.set.store")}
          required
          error={tried && storeId === "" ? t("erp.map.form.storeRequired") : undefined}
          value={storeId}
          disabled={base.write.pending}
          options={[
            ["", t("erp.map.wh.set.pickStore")],
            ...stores.map((s) => [s.id, s.name ?? s.id] as const),
          ]}
          onChange={(id) => setDraft({ ...draft, storeId: id })}
        />
        <DraftRefField
          label={t("erp.map.wh.set.ref")}
          draft={draft}
          setDraft={setDraft}
          tried={tried}
          pending={base.write.pending}
        />
      </>
    </LinkSheet>
  );
}

// --- Set the transit warehouse -----------------------------------------------------------

export function TransitSheet({
  draft,
  setDraft,
  ...base
}: Readonly<SheetBase<string> & { draft: string; setDraft: (d: string) => void }>) {
  const t = useT();
  // Fields say "required" only once a send was tried.
  const [tried, setTried] = useState(false);
  const { c } = base;
  return (
    <LinkSheet
      {...base}
      title={t("erp.map.transit.set.label")}
      submit={t("erp.map.transit.set.action")}
      done={t("erp.map.transit.notice.set")}
      initialFocus="input"
      build={() => {
        setTried(true);
        const ref = cleanRef(draft);
        return ref === "" ? null : ref;
      }}
    >
      <>
        <p>{t("erp.map.transit.note")}</p>
        <p>{c.wholeTenant}</p>
        <RefField
          label={t("erp.map.transit.set.ref")}
          hint={t("erp.map.transit.set.hint")}
          value={draft}
          missing={tried && cleanRef(draft) === ""}
          disabled={base.write.pending}
          onChange={setDraft}
        />
      </>
    </LinkSheet>
  );
}
