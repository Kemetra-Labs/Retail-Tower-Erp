import { pickerErrorKey, validatePickerQuery } from "@/catalog-core/productPickerLogic";
import { type ProductPickerState, useProductPicker } from "@/catalog-core/useProductPicker";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { useState } from "react";
import { Ic } from "../icons";
import { Button, Field, TextInput } from "../ui";
import { Mono } from "./Mono";
import "./panel.css";

/**
 * Product search parts on the shared catalog-core picker (active products by name, SKU or
 * barcode), first built for Stock counts (RT-1753) and moved here for every workspace that picks
 * products (RT-1784, Books B0). `SearchRow` is the one search field: Enter searches, which is what
 * a barcode scanner sends after the code. Copy comes in as props or classic catalog keys.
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
    <div className="d-find-row d-count-searchrow">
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
      <ul className="d-find-results d-transfer-results" aria-label={listLabel}>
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
