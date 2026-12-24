import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
import type { PurchaseOrder } from "@/lib/purchase-order-queries";
import type { CreateGoodsReceiptRequest, GoodsReceipt, Supplier } from "@/lib/purchasing-queries";
import {
  type GoodsLineDraft,
  type LineErrors,
  MAX_GOODS_LINES,
  buildReceipt,
  expectedTotal,
  todayDate,
} from "@/lib/purchasingLogic";
import type { WriteState } from "@/lib/usePurchasing";
import { useState } from "react";
import { Link } from "react-router";
import { RefSelect } from "../panel/formParts";
import { pushedPanelState } from "../panel/usePanel";
import { Button, Field, TextInput } from "../ui";
import { AddResults, SearchRow } from "./ProductFind";
import {
  CreateSheetFrame,
  type CreateSheetProps,
  DateNoteFields,
  TextField,
  WriteBanner,
  useCreateForm,
} from "./PurchasingForm";
import { InvoiceSays, ReceiptInvoicePart, useInvoiceFill } from "./ReceiptInvoicePart";
import { useCountsCopy } from "./countsCopy";
import { ExtraDialog, OrderedNote, orderedLine, useOrderReceipt } from "./orderReceipt";
import { fromReceiptState } from "./purchasingPaths";
import type { ReceiptInvoice } from "./receiptInvoiceLogic";
import { ErrorLine, QuantityInput } from "./transferParts";

/**
 * RT-1759 (W6a) "Receive goods" (`?panel=receipt-new` on Stock > Purchasing > Receipts), as the
 * classic drawer (RT-1693): a supplier, the date, an optional delivery note and note, and 1 to 200
 * items found with the shared product picker, each with its quantity in the stocking unit and its
 * cost per unit excluding VAT. A confirm names the store, supplier, item count and the total as
 * typed before anything is sent. The page holds the write, so a resend after no answer (also after
 * Back) replays the same Idempotency-Key for the same receipt.
 */

export interface ReceiptSheetDraft {
  supplierId: string;
  businessDate: string;
  deliveryNote: string;
  note: string;
  lines: GoodsLineDraft[];
  nextId: number;
  /** RTV-115 the e-invoice this draft was filled in from, when there was one. */
  invoice?: ReceiptInvoice;
}

const blank = (): ReceiptSheetDraft => ({
  supplierId: "",
  businessDate: todayDate(),
  deliveryNote: "",
  note: "",
  lines: [],
  nextId: 1,
});

function isDirty(v: ReceiptSheetDraft): boolean {
  return Boolean(
    v.supplierId || v.deliveryNote.trim() || v.note.trim() || v.lines.length > 0 || v.invoice,
  );
}

/** Leaving for add-supplier loses the sheet, so a changed date counts too. */
function hasTyped(v: ReceiptSheetDraft): boolean {
  return isDirty(v) || v.businessDate !== todayDate();
}

/** RT-1814: how far the active-supplier list was read; only "all" may say there are none. */
export type SuppliersRead = "loading" | "failed" | "partial" | "all";

export function AddProduct({
  tenantId,
  lines,
  disabled,
  onAdd,
  refuse,
  label,
  alreadyKey = "purchasing.v.alreadyAdded",
  tooManyKey = "purchasing.v.tooManyLines",
}: Readonly<{
  tenantId: string;
  lines: readonly GoodsLineDraft[];
  disabled: boolean;
  onAdd: (p: CatalogProduct) => void;
  /** RTV-59 why this product cannot go on this document, if it cannot. */
  refuse?: (p: CatalogProduct) => MessageKey | undefined;
  /** The search field's name, when the sheet shows more than one. */
  label?: string;
  alreadyKey?: MessageKey;
  tooManyKey?: MessageKey;
}>) {
  const t = useT();
  const [q, setQ] = useState("");
  const [refusal, setRefusal] = useState<string | undefined>();
  const choose = (p: CatalogProduct) => {
    if (lines.some((l) => l.productId === p.productId)) {
      setRefusal(t(alreadyKey));
      return;
    }
    if (lines.length >= MAX_GOODS_LINES) {
      setRefusal(t(tooManyKey, { max: MAX_GOODS_LINES }));
      return;
    }
    const no = refuse?.(p);
    if (no) {
      setRefusal(t(no));
      return;
    }
    setRefusal(undefined);
    onAdd(p);
  };
  return (
    <div className="d-count-search">
      <SearchRow
        label={label ?? t("purchasing.v.addProduct")}
        disabled={disabled}
        onSearch={setQ}
      />
      {q ? (
        <AddResults
          q={q}
          tenantId={tenantId}
          disabled={disabled}
          listLabel={label ?? t("purchasing.v.addProduct")}
          addLabel={(name) => t("purchasing.v.addLine", { name })}
          onAdd={choose}
        />
      ) : null}
      <ErrorLine text={refusal} />
    </div>
  );
}

function LineCard({
  line,
  errors,
  disabled,
  onChange,
  onRemove,
  testId = "receipt-line",
  costKey = "purchasing.col.unitCost",
  note,
}: Readonly<{
  testId?: string;
  costKey?: MessageKey;
  /** RTV-59 what an order says about this line; its unit is then the order's. */
  note?: React.ReactNode;
  line: GoodsLineDraft;
  errors: LineErrors | undefined;
  disabled: boolean;
  onChange: (patch: Partial<GoodsLineDraft>) => void;
  onRemove: () => void;
}>) {
  const t = useT();
  const err = (f: keyof LineErrors) => {
    const e = errors?.[f];
    return e ? t(e) : undefined;
  };
  return (
    <li className="d-transfer-line" data-testid={testId}>
      <div className="d-transfer-linehead">
        <bdi dir="auto">{line.productName}</bdi>
        <Button size="sm" variant="text" disabled={disabled} onClick={onRemove}>
          {t("purchasing.lines.removeOf", { product: line.productName })}
        </Button>
      </div>
      {note}
      <div className="d-purchase-linefields">
        <Field label={t("purchasing.col.quantity")} error={err("quantity")} required>
          {(ids) => (
            <QuantityInput
              ids={ids}
              value={line.quantity}
              disabled={disabled}
              onChange={(quantity) => onChange({ quantity })}
            />
          )}
        </Field>
        <Field label={t("purchasing.v.unit")} error={err("unit")} required>
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              invalid={ids.invalid}
              dir="ltr"
              autoComplete="off"
              value={line.unit}
              disabled={disabled}
              readOnly={Boolean(line.orderLineRef)}
              onChange={(e) => onChange({ unit: e.target.value })}
            />
          )}
        </Field>
        <Field label={t(costKey)} error={err("unitCost")} required>
          {(ids) => (
            <QuantityInput
              ids={ids}
              value={line.unitCost}
              disabled={disabled}
              onChange={(unitCost) => onChange({ unitCost })}
            />
          )}
        </Field>
      </div>
    </li>
  );
}

export function newLine(id: number, p: CatalogProduct): GoodsLineDraft {
  return {
    key: `line-${id}`,
    productId: p.productId,
    productName: p.name,
    quantity: "",
    unit: "",
    unitCost: "",
  };
}

/** RT-1814: the supplier field's hint when there is nothing to choose, or the list failed. */
function supplierHint(read: SuppliersRead, activeCount: number): MessageKey | undefined {
  if (read === "failed") {
    return activeCount === 0
      ? "purchasing.v.suppliersFailed"
      : "purchasing.v.suppliersFailedCached";
  }
  return read === "all" && activeCount === 0 ? "purchasing.v.noSuppliers" : undefined;
}

/** The active suppliers as a required select (a receipt, or a new order), bound to its form. */
export function SupplierSelect<D extends { supplierId: string }>({
  f,
  active,
  hint,
  disabled,
}: Readonly<{
  f: Pick<ReturnType<typeof useCreateForm<D, unknown>>, "values" | "edit" | "errors">;
  active: readonly Supplier[];
  hint: MessageKey | undefined;
  disabled: boolean;
}>) {
  const t = useT();
  return (
    <RefSelect
      label={t("purchasing.field.supplier")}
      hint={hint ? t(hint) : undefined}
      required
      value={f.values.supplierId}
      options={[
        ["", t("purchasing.field.supplierChoose")],
        ...active.map((s) => [s.supplierId, s.name] as const),
      ]}
      error={f.errors.supplierId}
      disabled={disabled}
      onChange={(supplierId) => f.edit((v) => ({ ...v, supplierId }))}
    />
  );
}

/** The lines added so far, each editable and removable. */
export function LineList({
  lines,
  errors,
  disabled,
  onLines,
  note,
  testId,
  costKey,
}: Readonly<{
  lines: readonly GoodsLineDraft[];
  errors: Readonly<Record<string, LineErrors>>;
  disabled: boolean;
  onLines: (next: (lines: GoodsLineDraft[]) => GoodsLineDraft[]) => void;
  note?: (line: GoodsLineDraft) => React.ReactNode;
  testId?: string;
  costKey?: MessageKey;
}>) {
  const t = useT();
  if (lines.length === 0) return <p className="d-muted">{t("purchasing.v.noLinesYet")}</p>;
  return (
    <ul>
      {lines.map((line) => (
        <LineCard
          key={line.key}
          testId={testId}
          costKey={costKey}
          line={line}
          errors={errors[line.key]}
          disabled={disabled}
          note={note?.(line)}
          onChange={(patch) =>
            onLines((all) => all.map((l) => (l.key === line.key ? { ...l, ...patch } : l)))
          }
          onRemove={() => onLines((all) => all.filter((l) => l.key !== line.key))}
        />
      ))}
    </ul>
  );
}

/** RT-1814: where to add a supplier (or who can); a typed receipt is closed first, never dropped. */
function AddSupplierPath({
  href,
  dirty,
}: Readonly<{ href: string | null; dirty: boolean }>): React.JSX.Element {
  const t = useT();
  if (!href) return <p className="d-muted">{t("purchasing.v.askForSupplier")}</p>;
  if (dirty) return <p className="d-muted">{t("purchasing.v.closeThenAddSupplier")}</p>;
  return (
    <p>
      <Link className="d-btn d-btn--text" to={href} state={fromReceiptState(pushedPanelState)}>
        {t("purchasing.suppliers.add")}
      </Link>
    </p>
  );
}

export function ReceiptSheet(
  props: Readonly<
    CreateSheetProps<WriteState<GoodsReceipt>> & {
      tenantId: string;
      suppliers: readonly Supplier[];
      suppliersRead: SuppliersRead;
      /** RT-1814: add a supplier and come back; null when this person cannot add one. */
      addSupplierHref: string | null;
      /** RTV-59 the purchase order received against: its supplier is fixed, its lines are filled. */
      order?: PurchaseOrder;
    }
  >,
): React.JSX.Element {
  const { tenantId, storeName, suppliers, onClose, order } = props;
  const t = useT();
  const c = useCountsCopy();
  const against = useOrderReceipt(order, props.write, blank, isDirty);
  const { write } = against;
  const f = useCreateForm<ReceiptSheetDraft, CreateGoodsReceiptRequest>({
    ...props,
    write,
    blank: against.blank,
    dirtyOf: against.dirtyOf,
  });
  against.sync(f.values);
  const [lineErrors, setLineErrors] = useState<Record<string, LineErrors>>({});
  const { values, edit, errors } = f;
  const busy = write.pending;
  const active = suppliers.filter((s) => s.active);
  const fill = useInvoiceFill(values, edit, active);
  const notPlaced = values.invoice?.open.length ?? 0;
  const hint = supplierHint(props.suppliersRead, active.length);
  const supplierName =
    order?.supplierName ?? active.find((s) => s.supplierId === values.supplierId)?.name ?? "";

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (busy || fill.reading) return;
    const built = buildReceipt({
      supplierId: values.supplierId,
      businessDate: values.businessDate,
      supplierDeliveryNote: values.deliveryNote,
      note: values.note,
      lines: values.lines,
      order,
    });
    setLineErrors(built.lineErrors);
    f.check({ ...built, body: against.bodyToSend(built.body) });
  }

  return (
    <>
      <CreateSheetFrame
        f={f}
        write={write}
        title={t("purchasing.receipts.addTitle")}
        storeName={storeName}
        submitLabel={t("purchasing.receipts.submit")}
        onClose={onClose}
        // An order's supplier is fixed: start on what arrived.
        initialFocus={order ? ".d-transfer-line input" : undefined}
        confirm={(body) => ({
          title: t("purchasing.confirm.receiptTitle"),
          supplier: supplierName,
          count: body.lines.length,
          total: expectedTotal(values.lines),
          effect: [
            against.effect(body),
            ...(notPlaced ? [t("purchasing.einvoice.confirmOpen", { count: notPlaced })] : []),
          ].join(" "),
          confirmLabel: t("purchasing.confirm.recordReceipt"),
        })}
      >
        {against.notes(values)}
        <p className="d-muted">{t("purchasing.lines.hint")}</p>
        {order ? null : (
          <ReceiptInvoicePart
            fill={fill}
            values={values}
            edit={edit}
            suppliers={active}
            disabled={busy}
            search={(label, onAdd) => (
              <AddProduct
                tenantId={tenantId}
                lines={values.lines}
                disabled={busy}
                label={label}
                onAdd={onAdd}
              />
            )}
          />
        )}
        <div className="d-prod-editfields">
          {order ? (
            <TextField
              label={t("purchasing.field.supplier")}
              value={order.supplierName}
              disabled
              onChange={() => undefined}
            />
          ) : (
            <>
              <SupplierSelect f={f} active={active} hint={hint} disabled={busy} />
              {hint === "purchasing.v.noSuppliers" ? (
                <AddSupplierPath href={props.addSupplierHref} dirty={hasTyped(values)} />
              ) : null}
            </>
          )}
        </div>
        <section className="d-transfer-lines" aria-labelledby={`${f.formId}-lines`}>
          <h3 id={`${f.formId}-lines`}>{t("purchasing.lines.title")}</h3>
          <LineList
            lines={values.lines}
            errors={lineErrors}
            disabled={busy}
            onLines={(next) => edit((v) => ({ ...v, lines: next(v.lines) }))}
            note={
              order
                ? (line) => <OrderedNote order={order} line={line} over={against.overOf(line)} />
                : (line) => {
                    const billed = values.invoice?.from[line.key];
                    return billed ? <InvoiceSays line={billed} onReceipt /> : null;
                  }
            }
          />
          <ErrorLine text={errors.lines} />
          <AddProduct
            tenantId={tenantId}
            lines={values.lines}
            disabled={busy}
            onAdd={(p) =>
              edit((v) => ({
                ...v,
                lines: [...v.lines, orderedLine(order, newLine(v.nextId, p))],
                nextId: v.nextId + 1,
              }))
            }
          />
        </section>
        {/* The product search holds its own form, and forms do not nest: the other fields and the
          submit live in this one, which the sheet's footer button submits. */}
        <form id={f.formId} onSubmit={onSubmit} noValidate className="d-prod-editfields">
          <TextField
            label={t("purchasing.field.deliveryNote")}
            optionalLabel={c.optional}
            error={errors.supplierDeliveryNote}
            dir="ltr"
            value={values.deliveryNote}
            disabled={busy}
            onChange={(deliveryNote) => edit((v) => ({ ...v, deliveryNote }))}
          />
          <DateNoteFields f={f} disabled={busy} />
          <WriteBanner write={write} />
        </form>
      </CreateSheetFrame>
      {order ? (
        <ExtraDialog order={order} against={against} onAccept={(body) => void f.send(body)} />
      ) : null}
    </>
  );
}
