import {
  NO_BRAND,
  NO_CATEGORY,
  type ProductFieldErrors,
  type ProductFormValues,
  extraBrandOption,
  extraCategoryOptions,
} from "@/catalog-core/productFormLogic";
import { useCatalogBrands } from "@/catalog-core/useBrands";
import { useCatalogCategories } from "@/catalog-core/useCatalog";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { Field, Switch, TextInput } from "../ui";
import type { ProductsCopy } from "./copy";

/** A category or brand the server refused (422): it stays selected, marked, until another is chosen. */
export type Refused = { id: string; name: string | null } | null;

type Change = <K extends keyof ProductFormValues>(field: K, value: ProductFormValues[K]) => void;

interface FieldsProps {
  c: ProductsCopy;
  tenantId: string;
  product: CatalogProductDetail;
  values: ProductFormValues;
  errors: ProductFieldErrors;
  refusedCategory: Refused;
  refusedBrand: Refused;
  disabled: boolean;
  onChange: Change;
}

const MARK: Record<"refused" | "retired", MessageKey> = {
  refused: "catalog.form.categoryUnavailableOption",
  retired: "catalog.form.categoryRetired",
};

/** A select over a list the edit sheet reads (categories, brands), as `[value, text]` pairs. */
export function RefSelect({
  label,
  hint,
  error,
  value,
  options,
  disabled,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  error?: string;
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  disabled: boolean;
  onChange: (id: string) => void;
}>) {
  return (
    <Field label={label} error={error} hint={hint}>
      {(ids) => (
        <span className="d-input">
          <select
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-invalid={ids.invalid || undefined}
            value={value}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value)}
          >
            {options.map(([v, text]) => (
              <option key={v} value={v}>
                {text}
              </option>
            ))}
          </select>
        </span>
      )}
    </Field>
  );
}

interface SelectProps {
  tenantId: string;
  product: CatalogProductDetail;
  value: string;
  refused: Refused;
  error?: MessageKey;
  disabled: boolean;
  onChange: (id: string) => void;
}

function CategorySelect({ tenantId, product, refused, error, ...rest }: Readonly<SelectProps>) {
  const t = useT();
  const list = useCatalogCategories(tenantId, true);
  const s = product.summary;
  const current = s.categoryId ? { id: s.categoryId, name: s.categoryName ?? null } : null;
  const extra = extraCategoryOptions(
    list.categories,
    current,
    refused,
    !list.isLoading && !list.failed,
  );
  const options: Array<readonly [string, string]> = [
    [NO_CATEGORY, t("catalog.form.categoryNone")],
    ...extra.map(
      (o) => [o.id, o.mark === "plain" ? o.name : t(MARK[o.mark], { name: o.name })] as const,
    ),
    ...list.categories.map((cat) => [cat.categoryId, cat.name] as const),
  ];
  return (
    <RefSelect
      {...rest}
      label={t("catalog.form.category")}
      error={error ? t(error) : undefined}
      hint={list.failed ? t("catalog.form.categoriesFailed") : undefined}
      options={options}
    />
  );
}

function BrandSelect({ tenantId, product, refused, error, ...rest }: Readonly<SelectProps>) {
  const t = useT();
  const list = useCatalogBrands(tenantId, true);
  const s = product.summary;
  const current = s.brandId ? { id: s.brandId, name: s.brandName ?? null } : null;
  const own = extraBrandOption(list.brands, current, !list.isLoading && !list.failed);
  const listed = (id: string) => list.brands.some((b) => b.brandId === id);
  const options: Array<readonly [string, string]> = [[NO_BRAND, t("catalog.form.brandNone")]];
  if (refused && refused.id !== own?.id && !listed(refused.id)) {
    options.push([
      refused.id,
      t("catalog.form.brandUnavailableOption", { name: refused.name ?? refused.id }),
    ]);
  }
  if (own) {
    options.push([
      own.id,
      own.retired ? t("catalog.form.categoryRetired", { name: own.name }) : own.name,
    ]);
  }
  options.push(...list.brands.map((b) => [b.brandId, b.name] as const));
  return (
    <RefSelect
      {...rest}
      label={t("catalog.form.brand")}
      error={error ? t(error) : undefined}
      hint={list.failed ? t("catalog.form.brandsFailed") : undefined}
      options={options}
    />
  );
}

/**
 * RT-1741 (S3a) the edit sheet's fields: the same six as the existing PATCH (name, description,
 * category, brand, tax category, enabled). Controlled, so what is typed outlives every failure.
 * Errors show only after a submit (no check on blur), from the shared catalog rules.
 */
export function EditFields({
  c,
  tenantId,
  product,
  values,
  errors,
  refusedCategory,
  refusedBrand,
  disabled,
  onChange,
}: Readonly<FieldsProps>): React.JSX.Element {
  const t = useT();
  const err = (key: MessageKey | undefined) => (key ? t(key) : undefined);
  return (
    <div className="d-prod-editfields">
      <Field label={t("catalog.form.name")} required error={err(errors.name)}>
        {(ids) => (
          <TextInput
            id={ids.id}
            data-edit-first=""
            aria-describedby={ids.describedBy}
            aria-required
            invalid={ids.invalid}
            value={values.name}
            disabled={disabled}
            dir="auto"
            onChange={(e) => onChange("name", e.target.value)}
          />
        )}
      </Field>
      <Field
        label={t("catalog.form.description")}
        optionalLabel={c.optional}
        error={err(errors.description)}
      >
        {(ids) => (
          <span className="d-input d-prod-textarea">
            <textarea
              id={ids.id}
              aria-describedby={ids.describedBy}
              aria-invalid={ids.invalid || undefined}
              rows={3}
              value={values.description}
              disabled={disabled}
              dir="auto"
              onChange={(e) => onChange("description", e.target.value)}
            />
          </span>
        )}
      </Field>
      <CategorySelect
        tenantId={tenantId}
        product={product}
        value={values.categoryId}
        refused={refusedCategory}
        error={errors.categoryId}
        disabled={disabled}
        onChange={(id) => onChange("categoryId", id)}
      />
      <BrandSelect
        tenantId={tenantId}
        product={product}
        value={values.brandId}
        refused={refusedBrand}
        error={errors.brandId}
        disabled={disabled}
        onChange={(id) => onChange("brandId", id)}
      />
      <Field
        label={t("catalog.form.taxCategory")}
        required
        hint={t("catalog.form.taxCategoryHint")}
        error={err(errors.taxCategory)}
      >
        {(ids) => (
          <TextInput
            id={ids.id}
            aria-describedby={ids.describedBy}
            aria-required
            invalid={ids.invalid}
            value={values.taxCategory}
            disabled={disabled}
            dir="ltr"
            onChange={(e) => onChange("taxCategory", e.target.value)}
          />
        )}
      </Field>
      <div className="d-field">
        <Switch
          label={c.enabled}
          checked={values.isActive}
          disabled={disabled}
          onChange={(e) => onChange("isActive", e.target.checked)}
        />
        <p className="hint d-muted">{c.enabledNote}</p>
      </div>
    </div>
  );
}
