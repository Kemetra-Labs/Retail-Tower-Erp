import { Banner } from "@/components/Banner";
import { GatedButton } from "@/components/GatedButton";
import { InlineError } from "@/components/InlineError";
import { type MessageKey, useT } from "@/i18n";
import { TAX_CATEGORIES, taxCategoryKey } from "@/lib/tax-category";
import type {
  CreateProductFromUnknownItemRequest,
  ReviewQueueItem,
} from "@/lib/unknown-items-queries";
import {
  type UnknownItemWriteResult,
  useUnknownItemCreateProduct,
} from "@/lib/useUnknownItemQueries";
/**
 * RT-724 (RF-4b) — create a tenant product from a pending unknown item. An
 * inline form in the inspect drawer: product name + tax category, both
 * required by the contract. `category_id` is optional and has no picker (there
 * is no console catalog read contract), so the product is created
 * uncategorized rather than asking for a raw id.
 *
 * The inputs are controlled and outlive any failure: a 400, a 409
 * `alias_conflict` (the identifier is bound to another product, which is never
 * named) or a dropped request leaves what the operator typed in place. Success
 * is surfaced by the parent (the queue refreshes and the drawer closes).
 */
import { useState } from "react";
import { UnknownItemErrorBanner } from "./UnknownItemErrorBanner";

export interface UnknownItemCreateProductProps {
  item: ReviewQueueItem;
  activeTenantId: string | null;
  onCreated: () => void;
  onCancel: () => void;
}

/** One required field: its label, the control, an optional hint and the inline error. */
function RequiredField({
  id,
  label,
  hint,
  error,
  children,
}: Readonly<{
  id: string;
  label: string;
  hint?: string;
  error?: MessageKey;
  /** The control, given its id and ARIA. The form still validates itself (noValidate). */
  children: (control: { id: string } & React.AriaAttributes) => React.ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({
        id,
        "aria-required": "true",
        "aria-invalid": error ? "true" : undefined,
        "aria-describedby": describedBy || undefined,
      })}
      {hint ? (
        <span id={`${id}-hint`} className="field__hint">
          {hint}
        </span>
      ) : null}
      <span id={`${id}-error`}>
        <InlineError message={error ? t(error) : undefined} />
      </span>
    </div>
  );
}

/**
 * The failure of the last attempt, if any: the mapped contract error, or the
 * generic copy when the request itself never completed.
 */
function WriteError({
  result,
  requestFailed,
}: Readonly<{
  result: UnknownItemWriteResult<unknown> | undefined;
  requestFailed: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  if (requestFailed) return <Banner variant="danger" message={t("errors.server")} />;
  return result && !result.ok ? <UnknownItemErrorBanner error={result.render} /> : null;
}

interface FieldErrors {
  name?: MessageKey;
  taxCategory?: MessageKey;
}

/** Both fields are required (the name non-empty after trim); undefined when the body may be sent. */
function requiredFieldErrors(body: CreateProductFromUnknownItemRequest): FieldErrors | undefined {
  if (body.name && body.tax_category) return undefined;
  return {
    name: body.name ? undefined : "unknownItems.create.nameRequired",
    taxCategory: body.tax_category ? undefined : "unknownItems.create.taxCategoryRequired",
  };
}

export function UnknownItemCreateProduct({
  item,
  activeTenantId,
  onCreated,
  onCancel,
}: Readonly<UnknownItemCreateProductProps>): React.JSX.Element {
  const t = useT();
  const create = useUnknownItemCreateProduct(activeTenantId);
  const [name, setName] = useState("");
  const [taxCategory, setTaxCategory] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors | undefined>();

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    const body = { name: name.trim(), tax_category: taxCategory };
    const errors = requiredFieldErrors(body);
    setFieldErrors(errors);
    if (errors) return; // client guard: nothing sent
    create.mutate(
      { id: item.id, body },
      {
        onSuccess: (res) => {
          if (res.ok) onCreated();
        },
      },
    );
  }

  return (
    <form className="unknown-item-form" onSubmit={onSubmit} noValidate>
      <fieldset className="unknown-item-form__fields" disabled={create.isPending}>
        <legend className="unknown-item-form__legend">{t("unknownItems.create.legend")}</legend>
        <WriteError result={create.data} requestFailed={create.isError} />

        <RequiredField
          id="unknown-item-product-name"
          label={t("unknownItems.create.name")}
          error={fieldErrors?.name}
        >
          {(control) => (
            <input
              {...control}
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
            />
          )}
        </RequiredField>
        <RequiredField
          id="unknown-item-tax-category"
          label={t("unknownItems.create.taxCategory")}
          hint={t("unknownItems.create.taxCategoryHint")}
          error={fieldErrors?.taxCategory}
        >
          {(control) => (
            <select
              {...control}
              className="input"
              value={taxCategory}
              onChange={(e) => setTaxCategory(e.target.value)}
            >
              {/* Nothing is chosen for the person: a new product's tax is theirs to say. */}
              <option value="" disabled>
                {t("unknownItems.create.taxCategoryChoose")}
              </option>
              {TAX_CATEGORIES.map((v) => (
                <option key={v} value={v}>
                  {t(taxCategoryKey(v))}
                </option>
              ))}
            </select>
          )}
        </RequiredField>
      </fieldset>
      {/* RT-959: outside the disabled fieldset, so the busy submit keeps focus. */}
      <div className="unknown-item-detail__actions">
        <GatedButton busy={create.isPending} type="submit" className="btn-primary">
          {t("unknownItems.create.submit")}
        </GatedButton>
        <button type="button" className="btn-ghost" onClick={onCancel} disabled={create.isPending}>
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}
