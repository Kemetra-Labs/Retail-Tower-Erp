import { pickerErrorKey, validatePickerQuery } from "@/catalog-core/productPickerLogic";
import { useProductPicker } from "@/catalog-core/useProductPicker";
import { useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { createCountSession } from "@/lib/count-session-queries";
import { useKeyedCountCommand } from "@/stock-core/useCounts";
import { useId, useRef, useState } from "react";
import { Ic } from "../icons";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet } from "../panel/formParts";
import { Button, Check, Field, TextInput } from "../ui";
import { CountOutcomeLine, Mono } from "./countParts";
import type { CountsCopy } from "./countsCopy";
import { type Chosen, NOTE_MAX, openBody, toggleChosen } from "./countsLogic";

/**
 * RT-1753 (W1) open a count session (`?panel=count-new` on a store's count page), as the classic
 * panel does (RT-1425): whole products found with the shared product picker (active products only,
 * never a typed id), an optional note, one Idempotency-Key per intended session. A lost answer, a
 * 429 or a 5xx keeps the key, so Save again replays the same create; a refusal shows the classic
 * message by its code (a tracked product's `count_tracked_product_refused` is the server's, never
 * pre-empted). Saved, the page opens the new session.
 */

interface Draft {
  chosen: Chosen;
  note: string;
}

const EMPTY: Draft = { chosen: [], note: "" };

function Results({
  c,
  q,
  tenantId,
  chosen,
  onToggle,
}: Readonly<{
  c: CountsCopy;
  q: string;
  tenantId: string;
  chosen: Chosen;
  onToggle: (p: CatalogProduct) => void;
}>): React.JSX.Element {
  const t = useT();
  const picker = useProductPicker(tenantId, q);
  if (picker.isLoading) return <p className="d-muted">{t("common.loading")}</p>;
  if (picker.error) {
    return (
      <div className="d-today-readerr" role="alert">
        <Ic name="alert" size="sm" />
        <span>{t(pickerErrorKey(picker.error.kind))}</span>
        <button type="button" className="d-btn d-btn--sm" onClick={picker.retry}>
          {t("counts.open.searchAction")}
        </button>
      </div>
    );
  }
  if (picker.products.length === 0) return <p className="d-muted">{t("counts.open.noProducts")}</p>;
  return (
    <fieldset className="d-count-results">
      <legend>{t("counts.open.results")}</legend>
      {picker.products.map((p) => (
        <div key={p.productId} className="d-count-result">
          <Check
            label={p.name}
            checked={chosen.some((x) => x.productId === p.productId)}
            onChange={() => onToggle(p)}
          />
          {p.primarySku ? <Mono value={p.primarySku} /> : null}
          {p.trackingMode === "none" ? null : (
            <span className="d-count-tag">{t("counts.open.tracked")}</span>
          )}
        </div>
      ))}
      {picker.hasMore ? <p className="d-muted">{c.moreResults}</p> : null}
    </fieldset>
  );
}

function Search({
  c,
  tenantId,
  chosen,
  disabled,
  onToggle,
}: Readonly<{
  c: CountsCopy;
  tenantId: string;
  chosen: Chosen;
  disabled: boolean;
  onToggle: (p: CatalogProduct) => void;
}>): React.JSX.Element {
  const t = useT();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const tooLong = validatePickerQuery(text.trim());
  const search = () => {
    if (!tooLong) setQ(text.trim());
  };
  return (
    <div className="d-count-search">
      <div className="d-count-searchrow">
        <Field label={t("counts.open.search")} error={tooLong ? t(tooLong) : undefined}>
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              invalid={ids.invalid}
              type="search"
              autoComplete="off"
              dir="auto"
              value={text}
              disabled={disabled}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  search();
                }
              }}
            />
          )}
        </Field>
        <Button onClick={search} disabled={disabled}>
          {t("counts.open.searchAction")}
        </Button>
      </div>
      <Results c={c} q={q} tenantId={tenantId} chosen={chosen} onToggle={onToggle} />
    </div>
  );
}

function ChosenList({
  c,
  chosen,
  error,
  disabled,
  headingRef,
  onRemove,
}: Readonly<{
  c: CountsCopy;
  chosen: Chosen;
  error: string | undefined;
  disabled: boolean;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onRemove: (p: CatalogProduct) => void;
}>): React.JSX.Element {
  return (
    <section className="d-count-chosen" aria-label={c.chosen(chosen.length)}>
      <h3 ref={headingRef} tabIndex={-1} aria-live="polite">
        {c.chosen(chosen.length)}
      </h3>
      {chosen.length > 0 ? (
        <ul>
          {chosen.map((p) => (
            <li key={p.productId}>
              <bdi dir="auto">{p.name}</bdi>
              <Button size="sm" variant="text" disabled={disabled} onClick={() => onRemove(p)}>
                {c.remove(p.name)}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p className="d-count-err" role="alert">
          <Ic name="alert" size="sm" />
          <span>{error}</span>
        </p>
      ) : null}
    </section>
  );
}

export function OpenCountSheet({
  c,
  tenantId,
  storeId,
  storeName,
  draft,
  panel,
  onClose,
  onOpened,
}: Readonly<{
  c: CountsCopy;
  tenantId: string;
  storeId: string;
  storeName: string;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  onOpened: (sessionId: string) => void;
}>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const form = useDraftForm<Draft>(draft, panel);
  const [values, setValues] = useState<Draft>(() => form.restored ?? EMPTY);
  const [empty, setEmpty] = useState(false);
  const write = useKeyedCountCommand();
  const chosenHeading = useRef<HTMLHeadingElement>(null);
  const dirty = values.chosen.length > 0 || values.note.trim() !== "";
  form.sync(values, dirty);

  const toggle = (p: CatalogProduct) => {
    setEmpty(false);
    setValues((v) => ({ ...v, chosen: toggleChosen(v.chosen, p) }));
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (write.running()) return;
    if (values.chosen.length === 0) {
      setEmpty(true);
      chosenHeading.current?.focus();
      return;
    }
    await form.track(
      async () => {
        const body = openBody(values.chosen, values.note);
        const outcome = await write.go(JSON.stringify(body), (key) =>
          createCountSession(storeId, body, key),
        );
        if (outcome?.kind !== "ok") return false;
        form.settle();
        const id = outcome.data?.id;
        if (id) onOpened(id);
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
      busy={write.isPending}
      onClose={onClose}
      title={t("counts.open.title")}
      productName={storeName}
      initialFocus="input"
      formId={formId}
      submitLabel={t("counts.open.submit")}
      submitDisabled={false}
    >
      <p className="d-muted">{t("counts.open.sub")}</p>
      <Search
        c={c}
        tenantId={tenantId}
        chosen={values.chosen}
        disabled={write.isPending}
        onToggle={toggle}
      />
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <ChosenList
          c={c}
          chosen={values.chosen}
          error={empty ? t("counts.open.error.empty") : undefined}
          disabled={write.isPending}
          headingRef={chosenHeading}
          onRemove={toggle}
        />
        <Field label={t("counts.open.note")} optionalLabel={c.optional} hint={c.noteHint(NOTE_MAX)}>
          {(ids) => (
            <span className="d-input d-prod-textarea">
              <textarea
                id={ids.id}
                aria-describedby={ids.describedBy}
                rows={2}
                maxLength={NOTE_MAX}
                dir="auto"
                value={values.note}
                disabled={write.isPending}
                onChange={(e) => setValues((v) => ({ ...v, note: e.target.value }))}
              />
            </span>
          )}
        </Field>
        <CountOutcomeLine outcome={write.outcome} title={t("counts.open.failed")} />
      </form>
    </FormSheet>
  );
}
