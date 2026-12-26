import { ProductPicker } from "@/catalog/ProductPicker";
import { Banner } from "@/components/Banner";
import { BusyButton } from "@/components/BusyButton";
import { Drawer } from "@/components/Drawer";
import { FormField } from "@/components/FormField";
import { FormPanel } from "@/components/FormPage";
import { GatedButton } from "@/components/GatedButton";
import { InlineError } from "@/components/InlineError";
import { ListState } from "@/components/ListState";
import { type MessageKey, useT } from "@/i18n";
import { formatMoney } from "@/i18n/format";
import type { CatalogProduct } from "@/lib/catalog-queries";
import { type PostingStatus, type Supplier, listSuppliers } from "@/lib/purchasing-queries";
import {
  type FieldError,
  type GoodsLineDraft,
  type LineErrors,
  MAX_GOODS_LINES,
  POSTING_KEY,
} from "@/lib/purchasingLogic";
/**
 * RT-1693: the small pieces every purchasing tab shares. Status is data, not decoration
 * (UX-10.29): a posted document is quiet success, a pending one neutral, a failed or rejected one a
 * warning, and «not enabled» names the gate. Money and machine values are LTR-isolated (UX-11.12).
 */
import { useEffect, useRef, useState } from "react";
import {
  type PagedList,
  type ReadError,
  type WriteState,
  purchasingKeys,
  usePagedList,
} from "./usePurchasing";

const POSTING_CLASS: Record<PostingStatus, string> = {
  not_enabled: "badge",
  pending: "badge",
  posted: "badge badge--success",
  failed: "badge badge--warning",
  rejected: "badge badge--warning",
};

export function PostingBadge({ status }: Readonly<{ status: PostingStatus }>): React.JSX.Element {
  const t = useT();
  return <span className={POSTING_CLASS[status]}>{t(POSTING_KEY[status])}</span>;
}

export function Money({
  amount,
  currency,
}: Readonly<{ amount: string; currency?: string }>): React.JSX.Element {
  return <bdi dir="ltr">{formatMoney(amount, currency)}</bdi>;
}

/** The P&L gate copy (plan section 5): shown while documents are recorded with posting off. */
export function CostNotice({ show }: Readonly<{ show: boolean }>): React.JSX.Element | null {
  const t = useT();
  return show ? <Banner variant="info" message={t("purchasing.notice.costIncomplete")} /> : null;
}

const READ_COPY: Record<ReadError["kind"], MessageKey> = {
  session: "purchasing.errors.session",
  notAvailable: "purchasing.list.notAvailable",
  generic: "purchasing.list.loadFailed",
};

/** A list that could not be read, in the reader's words. */
export function ReadFailure({ error }: Readonly<{ error?: ReadError }>): React.JSX.Element | null {
  const t = useT();
  return error ? (
    <Banner variant="danger" message={t(READ_COPY[error.kind])} requestId={error.requestId} />
  ) : null;
}

/** "Show more", while the server has another page. */
export function MoreButton<T>({
  list,
}: Readonly<{ list: PagedList<T> }>): React.JSX.Element | null {
  const t = useT();
  return list.hasMore ? (
    <div className="surface__actions">
      <BusyButton
        type="button"
        className="btn-secondary"
        onClick={list.loadMore}
        busy={list.isFetchingNextPage}
      >
        {t("purchasing.list.more")}
      </BusyButton>
    </div>
  ) : null;
}

/** Loading, read error, empty and "show more" around a table the caller renders. */
export function ListFrame<T>({
  list,
  noun,
  emptyKey,
  children,
}: Readonly<{
  list: PagedList<T>;
  noun: string;
  emptyKey: MessageKey;
  children: (rows: T[]) => React.ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const settled = !list.isLoading;
  return (
    <>
      <ReadFailure error={list.error} />
      {list.isLoading ? <ListState state="loading" label={noun} /> : null}
      {settled && !list.error && list.rows.length === 0 && !list.hasMore ? (
        <ListState state="empty" emptyMessage={t(emptyKey)} />
      ) : null}
      {settled && list.rows.length > 0 ? children(list.rows) : null}
      {settled ? <MoreButton list={list} /> : null}
    </>
  );
}

/** The tenant's active suppliers (every page the server offers), for the pickers. */
export function useActiveSuppliers(tenantId: string | null): PagedList<Supplier> {
  return usePagedList<Supplier>(
    purchasingKeys.list(tenantId, "suppliers", "active"),
    Boolean(tenantId),
    (pageToken) => listSuppliers({ pageToken }),
  );
}

function ChoiceSelect({
  id,
  label,
  placeholder,
  options,
  value,
  onChange,
  error,
}: Readonly<{
  id: string;
  label: string;
  placeholder: string;
  options: readonly { value: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  error?: string;
}>): React.JSX.Element {
  return (
    <FormField id={id} label={label} required error={error}>
      {(aria) => (
        <select
          id={id}
          className="input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...aria}
        >
          <option value="">{placeholder}</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}

interface SelectProps {
  id: string;
  value: string;
  onChange: (id: string) => void;
  error?: string;
}

export function SupplierSelect({
  suppliers,
  ...rest
}: Readonly<SelectProps & { suppliers: readonly Supplier[] }>): React.JSX.Element {
  const t = useT();
  return (
    <ChoiceSelect
      {...rest}
      label={t("purchasing.field.supplier")}
      placeholder={t("purchasing.field.supplierChoose")}
      options={suppliers
        .filter((s) => s.active)
        .map((s) => ({ value: s.supplierId, label: s.name }))}
    />
  );
}

export function StoreSelect({
  stores,
  ...rest
}: Readonly<
  SelectProps & { stores: readonly { id: string; name?: string }[] }
>): React.JSX.Element {
  const t = useT();
  return (
    <ChoiceSelect
      {...rest}
      label={t("purchasing.field.store")}
      placeholder={t("purchasing.field.storeChoose")}
      options={stores.map((s) => ({ value: s.id, label: s.name ?? s.id }))}
    />
  );
}

/** One text, date or LTR input inside a labelled field. */
export function TextField({
  id,
  label,
  value,
  onChange,
  type,
  ltr = false,
  required = false,
  error,
}: Readonly<{
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "date";
  ltr?: boolean;
  required?: boolean;
  error?: string;
}>): React.JSX.Element {
  return (
    <FormField id={id} label={label} required={required} error={error}>
      {(aria) => (
        <input
          id={id}
          type={type}
          className="input"
          dir={ltr ? "ltr" : undefined}
          autoComplete={type ? undefined : "off"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          {...aria}
        />
      )}
    </FormField>
  );
}

/**
 * The drawer every purchasing write uses: the write's banner, the form, one primary action and
 * cancel. It cannot be dismissed while the write is in flight.
 */
export function WriteDrawer({
  title,
  scope,
  notice,
  write,
  submitLabel,
  onSubmit,
  onClose,
  children,
}: Readonly<{
  title: string;
  scope?: React.ReactNode;
  /** Copy shown above the write's own banner. */
  notice?: React.ReactNode;
  write: Pick<WriteState<unknown>, "pending" | "banner">;
  submitLabel: string;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
  children: React.ReactNode;
}>): React.JSX.Element {
  const t = useT();
  // The submit button is at the end of a long form: bring the answer to it into view.
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (write.banner) answer.current?.scrollIntoView?.({ block: "center" });
  }, [write.banner]);
  return (
    <Drawer title={title} scope={scope} onClose={onClose} dismissible={!write.pending}>
      {notice}
      <div ref={answer}>
        {write.banner ? (
          <Banner
            variant={write.banner.variant}
            message={t(write.banner.messageKey)}
            requestId={write.banner.requestId}
          />
        ) : null}
      </div>
      <FormPanel
        variant="plain"
        onSubmit={onSubmit}
        actions={
          <>
            <GatedButton type="submit" className="btn-primary" busy={write.pending}>
              {submitLabel}
            </GatedButton>
            <button type="button" className="btn-ghost" disabled={write.pending} onClick={onClose}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        {children}
      </FormPanel>
    </Drawer>
  );
}

let lineSeq = 0;

function newLine(product: CatalogProduct): GoodsLineDraft {
  lineSeq += 1;
  return {
    key: `line-${lineSeq}`,
    productId: product.productId,
    productName: product.name,
    quantity: "",
    unit: "",
    unitCost: "",
  };
}

/**
 * The goods lines of a receipt or a direct invoice: pick a catalog product, then type its quantity
 * in the product's stocking unit and its cost per unit excluding VAT. The server checks the unit
 * against the product's (a different one is refused, never converted).
 */
export function GoodsLinesEditor({
  tenantId,
  lines,
  onChange,
  lineErrors,
  error,
}: Readonly<{
  tenantId: string | null;
  lines: readonly GoodsLineDraft[];
  onChange: (lines: GoodsLineDraft[]) => void;
  lineErrors: Record<string, LineErrors>;
  error?: FieldError;
}>): React.JSX.Element {
  const t = useT();
  const [picking, setPicking] = useState(lines.length === 0);
  const update = (key: string, patch: Partial<GoodsLineDraft>): void =>
    onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const lineError = (key: string, field: keyof LineErrors): string | undefined => {
    const e = lineErrors[key]?.[field];
    return e ? t(e) : undefined;
  };
  return (
    <fieldset className="form-section">
      <legend className="form-section__title">{t("purchasing.lines.title")}</legend>
      <p className="content__sub">{t("purchasing.lines.hint")}</p>
      {lines.length > 0 ? (
        <table className="data-table">
          <caption className="sr-only">{t("purchasing.lines.title")}</caption>
          <thead>
            <tr>
              <Col k="purchasing.col.product" />
              <Col k="purchasing.col.quantity" />
              <Col k="purchasing.col.unit" />
              <Col k="purchasing.col.unitCost" />
              <ActionsCol />
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.key} className="data-table__row">
                <th scope="row">
                  <bdi>{line.productName}</bdi>
                </th>
                <td>
                  <input
                    className="input"
                    inputMode="decimal"
                    dir="ltr"
                    autoComplete="off"
                    aria-label={t("purchasing.lines.quantityOf", { product: line.productName })}
                    aria-invalid={lineError(line.key, "quantity") ? true : undefined}
                    value={line.quantity}
                    onChange={(e) => update(line.key, { quantity: e.target.value })}
                  />
                  <InlineError message={lineError(line.key, "quantity")} />
                </td>
                <td>
                  <input
                    className="input"
                    dir="ltr"
                    autoComplete="off"
                    aria-label={t("purchasing.lines.unitOf", { product: line.productName })}
                    aria-invalid={lineError(line.key, "unit") ? true : undefined}
                    value={line.unit}
                    onChange={(e) => update(line.key, { unit: e.target.value })}
                  />
                  <InlineError message={lineError(line.key, "unit")} />
                </td>
                <td>
                  <input
                    className="input"
                    inputMode="decimal"
                    dir="ltr"
                    autoComplete="off"
                    aria-label={t("purchasing.lines.costOf", { product: line.productName })}
                    aria-invalid={lineError(line.key, "unitCost") ? true : undefined}
                    value={line.unitCost}
                    onChange={(e) => update(line.key, { unitCost: e.target.value })}
                  />
                  <InlineError message={lineError(line.key, "unitCost")} />
                </td>
                <td>
                  <button
                    type="button"
                    className="btn-ghost"
                    aria-label={t("purchasing.lines.removeOf", { product: line.productName })}
                    onClick={() => onChange(lines.filter((l) => l.key !== line.key))}
                  >
                    {t("purchasing.lines.remove")}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <InlineError message={error ? t(error) : undefined} />
      {picking ? (
        <ProductPicker
          tenantId={tenantId}
          onSelect={(product) => {
            onChange([...lines, newLine(product)]);
            setPicking(false);
          }}
        />
      ) : (
        <button
          type="button"
          className="btn-secondary"
          disabled={lines.length >= MAX_GOODS_LINES}
          onClick={() => setPicking(true)}
        >
          {t("purchasing.lines.add")}
        </button>
      )}
    </fieldset>
  );
}

/** A column header; `num` aligns a numeric column to the end (UX-10). */
export function Col({
  k,
  num = false,
}: Readonly<{ k: MessageKey; num?: boolean }>): React.JSX.Element {
  const t = useT();
  return (
    <th scope="col" className={num ? "data-table__cell--num" : undefined}>
      {t(k)}
    </th>
  );
}

/** The visually hidden header of a row-actions column. */
export function ActionsCol(): React.JSX.Element {
  const t = useT();
  return (
    <th scope="col">
      <span className="sr-only">{t("purchasing.col.actions")}</span>
    </th>
  );
}

/** A document row's leading cells: its business date and its supplier. */
export function DateSupplierCells({
  date,
  supplier,
}: Readonly<{ date: string; supplier: string }>): React.JSX.Element {
  return (
    <>
      <td>
        <bdi dir="ltr">{date}</bdi>
      </td>
      <td>
        <bdi>{supplier}</bdi>
      </td>
    </>
  );
}

/** A goods line's leading cells: the product as the row header, then the quantity in its unit. */
export function LineLeadCells({
  line,
}: Readonly<{
  line: { productName: string; quantity: string; stockingUnit: string };
}>): React.JSX.Element {
  return (
    <>
      <th scope="row">
        <bdi>{line.productName}</bdi>
      </th>
      <td className="data-table__cell--num">
        <bdi dir="ltr">
          {line.quantity} {line.stockingUnit}
        </bdi>
      </td>
    </>
  );
}

/** A store's name for a drawer's scope line; its id when the name is not known. */
export const storeNameOf = (stores: readonly { id: string; name?: string }[], storeId: string) =>
  stores.find((s) => s.id === storeId)?.name ?? storeId;
