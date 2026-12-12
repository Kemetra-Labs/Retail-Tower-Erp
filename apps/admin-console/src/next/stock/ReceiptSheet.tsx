import { type MessageKey, useT } from "@/i18n";
import type { CatalogProduct } from "@/lib/catalog-queries";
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
import { useCountsCopy } from "./countsCopy";
import { fromReceiptState } from "./purchasingPaths";
import { ErrorLine, QuantityInput } from "./transferParts";

/**
 * RT-1759 (W6a) "Receive goods" (`?panel=receipt-new` on Stock > Purchasing > Receipts), as the
 * classic drawer (RT-1693): a supplier, the date, an optional delivery note and note, and 1 to 200
 * items found with the shared product picker, each with its quantity in the stocking unit and its
 * cost per unit excluding VAT. A confirm names the store, supplier, item count and the total as
 * typed before anything is sent. The page holds the write, so a resend after no answer (also after
 * Back) replays the same Idempotency-Key for the same receipt.
 */

interface Draft {
  supplierId: string;
  businessDate: string;
  deliveryNote: string;
  note: string;
  lines: GoodsLineDraft[];
  nextId: number;
}

const blank = (): Draft => ({
  supplierId: "",
  businessDate: todayDate(),
  deliveryNote: "",
  note: "",
  lines: [],
  nextId: 1,
});

function isDirty(v: Draft): boolean {
  return Boolean(v.supplierId || v.deliveryNote.trim() || v.note.trim() || v.lines.length > 0);
}

/** Leaving for add-supplier loses the sheet, so a changed date counts too. */
function hasTyped(v: Draft): boolean {
  return isDirty(v) || v.businessDate !== todayDate();
}

/** RT-1814: how far the active-supplier list was read; only "all" may say there are none. */
export type SuppliersRead = "loading" | "failed" | "partial" | "all";

function AddProduct({
  tenantId,
  lines,
  disabled,
  onAdd,
}: Readonly<{
  tenantId: string;
  lines: readonly GoodsLineDraft[];
  disabled: boolean;
  onAdd: (p: CatalogProduct) => void;
}>) {
  const t = useT();
  const [q, setQ] = useState("");
  const [refusal, setRefusal] = useState<string | undefined>();
  const choose = (p: CatalogProduct) => {
    if (lines.some((l) => l.productId === p.productId)) {
      setRefusal(t("purchasing.v.alreadyAdded"));
      return;
    }
    if (lines.length >= MAX_GOODS_LINES) {
      setRefusal(t("purchasing.v.tooManyLines", { max: MAX_GOODS_LINES }));
      return;
    }
    setRefusal(undefined);
    onAdd(p);
  };
  return (
    <div className="d-count-search">
      <SearchRow label={t("purchasing.v.addProduct")} disabled={disabled} onSearch={setQ} />
      {q ? (
        <AddResults
          q={q}
          tenantId={tenantId}
          disabled={disabled}
          listLabel={t("purchasing.v.addProduct")}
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
}: Readonly<{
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
    <li className="d-transfer-line" data-testid="receipt-line">
      <div className="d-transfer-linehead">
        <bdi dir="auto">{line.productName}</bdi>
        <Button size="sm" variant="text" disabled={disabled} onClick={onRemove}>
          {t("purchasing.lines.removeOf", { product: line.productName })}
        </Button>
      </div>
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
              onChange={(e) => onChange({ unit: e.target.value })}
            />
          )}
        </Field>
        <Field label={t("purchasing.col.unitCost")} error={err("unitCost")} required>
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

function newLine(id: number, p: CatalogProduct): GoodsLineDraft {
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
    }
  >,
): React.JSX.Element {
  const { tenantId, storeName, suppliers, write, onClose } = props;
  const t = useT();
  const c = useCountsCopy();
  const f = useCreateForm<Draft, CreateGoodsReceiptRequest>({ ...props, blank, dirtyOf: isDirty });
  const [lineErrors, setLineErrors] = useState<Record<string, LineErrors>>({});
  const { values, edit, errors } = f;
  const busy = write.pending;
  const active = suppliers.filter((s) => s.active);
  const hint = supplierHint(props.suppliersRead, active.length);
  const supplierName = active.find((s) => s.supplierId === values.supplierId)?.name ?? "";

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (busy) return;
    const built = buildReceipt({
      supplierId: values.supplierId,
      businessDate: values.businessDate,
      supplierDeliveryNote: values.deliveryNote,
      note: values.note,
      lines: values.lines,
    });
    setLineErrors(built.lineErrors);
    f.check(built);
  }

  return (
    <CreateSheetFrame
      f={f}
      write={write}
      title={t("purchasing.receipts.addTitle")}
      storeName={storeName}
      submitLabel={t("purchasing.receipts.submit")}
      onClose={onClose}
      confirm={(body) => ({
        title: t("purchasing.confirm.receiptTitle"),
        supplier: supplierName,
        count: body.lines.length,
        total: expectedTotal(values.lines),
        effect: t("purchasing.confirm.receiptEffect"),
        confirmLabel: t("purchasing.confirm.recordReceipt"),
      })}
    >
      <p className="d-muted">{t("purchasing.lines.hint")}</p>
      <div className="d-prod-editfields">
        <RefSelect
          label={t("purchasing.field.supplier")}
          hint={hint ? t(hint) : undefined}
          required
          value={values.supplierId}
          options={[
            ["", t("purchasing.field.supplierChoose")],
            ...active.map((s) => [s.supplierId, s.name] as const),
          ]}
          error={errors.supplierId}
          disabled={busy}
          onChange={(supplierId) => edit((v) => ({ ...v, supplierId }))}
        />
        {hint === "purchasing.v.noSuppliers" ? (
          <AddSupplierPath href={props.addSupplierHref} dirty={hasTyped(values)} />
        ) : null}
      </div>
      <section className="d-transfer-lines" aria-labelledby={`${f.formId}-lines`}>
        <h3 id={`${f.formId}-lines`}>{t("purchasing.lines.title")}</h3>
        {values.lines.length === 0 ? (
          <p className="d-muted">{t("purchasing.v.noLinesYet")}</p>
        ) : (
          <ul>
            {values.lines.map((line) => (
              <LineCard
                key={line.key}
                line={line}
                errors={lineErrors[line.key]}
                disabled={busy}
                onChange={(patch) =>
                  edit((v) => ({
                    ...v,
                    lines: v.lines.map((l) => (l.key === line.key ? { ...l, ...patch } : l)),
                  }))
                }
                onRemove={() =>
                  edit((v) => ({ ...v, lines: v.lines.filter((l) => l.key !== line.key) }))
                }
              />
            ))}
          </ul>
        )}
        <ErrorLine text={errors.lines} />
        <AddProduct
          tenantId={tenantId}
          lines={values.lines}
          disabled={busy}
          onAdd={(p) =>
            edit((v) => ({ ...v, lines: [...v.lines, newLine(v.nextId, p)], nextId: v.nextId + 1 }))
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
  );
}
