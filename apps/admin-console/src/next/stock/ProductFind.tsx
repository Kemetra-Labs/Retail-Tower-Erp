import { pickerErrorKey, validatePickerQuery } from "@/catalog-core/productPickerLogic";
import { type ProductPickerState, useProductPicker } from "@/catalog-core/useProductPicker";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { useEffect, useRef, useState } from "react";
import { Ic } from "../icons";
import { Button, Field, TextInput } from "../ui";
import { Mono } from "./countParts";
import type { CountsCopy } from "./countsCopy";

/**
 * RT-1753 (W1) product search for counts, on the shared catalog-core picker (active products by
 * name, SKU or barcode). `SearchRow` is the one search field both the open sheet and capture use:
 * Enter searches, which is what a barcode scanner sends after the code.
 */

export function SearchRow({
  label,
  disabled,
  clearAfter = false,
  onSearch,
}: Readonly<{
  label: string;
  disabled: boolean;
  /** Empty the field after each search, so the next scan does not append to the last code. */
  clearAfter?: boolean;
  onSearch: (q: string) => void;
}>) {
  const t = useT();
  const [text, setText] = useState("");
  const tooLong = validatePickerQuery(text.trim());
  const search = () => {
    if (tooLong) return;
    onSearch(text.trim());
    if (clearAfter) setText("");
  };
  return (
    <div className="d-count-searchrow">
      <Field label={label} error={tooLong ? t(tooLong) : undefined}>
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
  );
}

/**
 * One search's answer; mounted afresh per search (keyed by the caller), so a repeated scan of the
 * same code picks again, and a single match is picked once per search, never again on a later
 * re-render (the counter may have chosen another product by hand since).
 */
function FindResults({
  c,
  tenantId,
  q,
  scopeIds,
  selectedId,
  onPick,
}: Readonly<{
  c: CountsCopy;
  tenantId: string;
  q: string;
  scopeIds: ReadonlySet<string>;
  selectedId: string;
  onPick: (productId: string) => void;
}>): React.JSX.Element | null {
  const t = useT();
  const picker = useProductPicker(tenantId, q);
  const matches = picker.products.filter((p) => scopeIds.has(p.productId));
  const only = !picker.isLoading && matches.length === 1 ? matches[0] : undefined;
  const picked = useRef(false);
  const pick = useRef(onPick);
  pick.current = onPick;
  useEffect(() => {
    if (!only || picked.current) return;
    picked.current = true;
    pick.current(only.productId);
  }, [only]);
  if (picker.isLoading) {
    return <output className="d-muted d-count-findnote">{t("common.loading")}</output>;
  }
  if (picker.error) {
    return (
      <p className="d-muted" role="alert">
        {c.findFailed}
      </p>
    );
  }
  if (matches.length === 0) {
    return (
      <output className="d-muted d-count-findnote">
        {picker.hasMore ? `${c.findNotInCount} ${c.moreResults}` : c.findNotInCount}
      </output>
    );
  }
  if (only) {
    // The note stands only while the form still holds the product this search chose.
    return only.productId === selectedId ? (
      <output className="d-muted d-count-findnote">{c.findPicked(only.name)}</output>
    ) : null;
  }
  return (
    <ul className="d-count-findlist" aria-label={c.findMatches}>
      {matches.map((p) => (
        <li key={p.productId}>
          <button type="button" className="d-btn d-btn--sm" onClick={() => onPick(p.productId)}>
            <bdi dir="auto">{p.name}</bdi>
          </button>{" "}
          {p.primarySku ? <Mono value={p.primarySku} /> : null}
        </li>
      ))}
    </ul>
  );
}

/** Capture's find: only products of this session can be chosen (the server refuses others). */
export function CaptureFind({
  c,
  tenantId,
  scopeIds,
  selectedId,
  disabled,
  onPick,
}: Readonly<{
  c: CountsCopy;
  tenantId: string;
  scopeIds: ReadonlySet<string>;
  /** The product the capture form holds now. */
  selectedId: string;
  disabled: boolean;
  onPick: (productId: string) => void;
}>): React.JSX.Element {
  const [search, setSearch] = useState({ q: "", n: 0 });
  return (
    <div className="d-count-search">
      <SearchRow
        label={c.findLabel}
        disabled={disabled}
        clearAfter
        onSearch={(q) => setSearch((s) => ({ q, n: s.n + 1 }))}
      />
      {search.q ? (
        <FindResults
          key={search.n}
          c={c}
          tenantId={tenantId}
          q={search.q}
          scopeIds={scopeIds}
          selectedId={selectedId}
          onPick={onPick}
        />
      ) : null}
    </div>
  );
}

/**
 * What a picker search shows instead of its results, if anything: loading, a failed read with a
 * retry, or no match. Null once there are results to list.
 */
export function PickerNotice({
  picker,
  retryKey,
}: Readonly<{ picker: ProductPickerState; retryKey: MessageKey }>): React.JSX.Element | null {
  const t = useT();
  if (picker.isLoading) {
    return <output className="d-muted">{t("common.loading")}</output>;
  }
  if (picker.error) {
    return (
      <div className="d-today-readerr" role="alert">
        <Ic name="alert" size="sm" />
        <span>{t(pickerErrorKey(picker.error.kind))}</span>
        <button type="button" className="d-btn d-btn--sm" onClick={picker.retry}>
          {t(retryKey)}
        </button>
      </div>
    );
  }
  if (picker.products.length === 0) {
    return <output className="d-muted">{t("counts.open.noProducts")}</output>;
  }
  return null;
}

/**
 * One search's matches with an "add" button each, for a sheet that builds lines (a new transfer,
 * RT-1755; a goods receipt, RT-1759). `addLabel` names the product on its button.
 */
export function AddResults({
  q,
  tenantId,
  disabled,
  listLabel,
  addLabel,
  onAdd,
}: Readonly<{
  q: string;
  tenantId: string;
  disabled: boolean;
  listLabel: string;
  addLabel: (name: string) => string;
  onAdd: (p: CatalogProduct) => void;
}>) {
  const t = useT();
  const picker = useProductPicker(tenantId, q);
  if (picker.isLoading || picker.error || picker.products.length === 0) {
    return <PickerNotice picker={picker} retryKey="catalog.picker.retry" />;
  }
  return (
    <>
      {picker.hasMore ? <p className="d-muted">{t("catalog.picker.more")}</p> : null}
      <ul className="d-transfer-results" aria-label={listLabel}>
        {picker.products.map((p) => (
          <li key={p.productId}>
            <bdi dir="auto">{p.name}</bdi>
            {p.primarySku ? <Mono value={p.primarySku} /> : null}
            <Button size="sm" disabled={disabled} onClick={() => onAdd(p)}>
              {addLabel(p.name)}
            </Button>
          </li>
        ))}
      </ul>
    </>
  );
}
