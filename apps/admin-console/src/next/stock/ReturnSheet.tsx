import { type MessageKey, useT } from "@/i18n";
import { formatMoney } from "@/i18n/format";
import type {
  CreateSupplierReturnRequest,
  GoodsReceipt,
  ReturnReason,
  SupplierReturn,
} from "@/lib/purchasing-queries";
import {
  type FieldError,
  RETURN_REASONS,
  buildReturn,
  expectedTotal,
  todayDate,
} from "@/lib/purchasingLogic";
import type { WriteState } from "@/lib/usePurchasing";
import { useState } from "react";
import { RefSelect } from "../panel/formParts";
import { fmtQty } from "../quantity";
import { Field } from "../ui";
import {
  CreateSheetFrame,
  type CreateSheetProps,
  DateNoteFields,
  WriteBanner,
  useCreateForm,
} from "./PurchasingForm";
import { ErrorLine, QuantityInput } from "./transferParts";

/**
 * RT-1759 (W6a) "Return to a supplier" (`?panel=return-new` on Stock > Purchasing > Returns), as the
 * classic drawer (RT-1693): a goods receipt of this store, the date, a reason, an optional note, and
 * a quantity for each item to send back (empty leaves the item out). The server checks a quantity
 * against what was received less what was already returned. A confirm names the store, supplier,
 * item count and the total as typed; the page holds the write, so a resend replays the same key.
 */

export const REASON_KEY: Record<ReturnReason, MessageKey> = {
  damaged: "purchasing.reason.damaged",
  expired: "purchasing.reason.expired",
  wrong_item: "purchasing.reason.wrong_item",
  excess: "purchasing.reason.excess",
  recall: "purchasing.reason.recall",
  other: "purchasing.reason.other",
};

interface Draft {
  receiptId: string;
  businessDate: string;
  reason: ReturnReason | "";
  note: string;
  quantities: Record<string, string>;
}

const blank = (): Draft => ({
  receiptId: "",
  businessDate: todayDate(),
  reason: "",
  note: "",
  quantities: {},
});

function isDirty(v: Draft): boolean {
  return Boolean(
    v.receiptId || v.reason || v.note.trim() || Object.values(v.quantities).some((q) => q.trim()),
  );
}

function ReceiptItems({
  receipt,
  quantities,
  errors,
  disabled,
  onChange,
}: Readonly<{
  receipt: GoodsReceipt;
  quantities: Readonly<Record<string, string>>;
  errors: Readonly<Record<string, FieldError>>;
  disabled: boolean;
  onChange: (lineRef: string, quantity: string) => void;
}>) {
  const t = useT();
  return (
    <ul>
      {receipt.lines.map((l) => (
        <li key={l.lineRef} className="d-transfer-line" data-testid="return-line">
          <div className="d-transfer-linehead">
            <bdi dir="auto">{l.productName}</bdi>
          </div>
          <p className="d-muted">
            {t("purchasing.returns.received")}:{" "}
            <bdi className="d-num" dir="ltr">{`${fmtQty(l.quantity)} ${l.stockingUnit}`}</bdi> ·{" "}
            {t("purchasing.returns.alreadyReturned")}:{" "}
            <bdi className="d-num" dir="ltr">
              {fmtQty(l.returnedQuantity)}
            </bdi>
          </p>
          <Field
            label={t("purchasing.returns.returnNowOf", { product: l.productName })}
            error={errors[l.lineRef] ? t(errors[l.lineRef] as FieldError) : undefined}
          >
            {(ids) => (
              <QuantityInput
                ids={ids}
                value={quantities[l.lineRef] ?? ""}
                disabled={disabled}
                onChange={(q) => onChange(l.lineRef, q)}
              />
            )}
          </Field>
        </li>
      ))}
    </ul>
  );
}

/** The total as typed: each chosen quantity at its receipt line's recorded unit cost. */
function typedTotal(receipt: GoodsReceipt | undefined, body: CreateSupplierReturnRequest) {
  if (!receipt) return null;
  const lines = body.lines.map((l) => ({
    quantity: l.quantity,
    unitCost: receipt.lines.find((r) => r.lineRef === l.receiptLineRef)?.unitCost ?? "",
  }));
  const total = expectedTotal(lines);
  return total === null ? null : formatMoney(total, receipt.currencyCode);
}

export function ReturnSheet(
  props: Readonly<
    CreateSheetProps<WriteState<SupplierReturn>> & {
      /** This store's goods receipts read so far, newest first. */
      receipts: readonly GoodsReceipt[];
      /** RTV-59 the tenant keeps purchase orders: a return does not reopen one. */
      ordersOn: boolean;
    }
  >,
): React.JSX.Element {
  const { storeName, receipts, write, onClose } = props;
  const t = useT();
  const f = useCreateForm<Draft, CreateSupplierReturnRequest>({
    ...props,
    blank,
    dirtyOf: isDirty,
  });
  const [lineErrors, setLineErrors] = useState<Record<string, FieldError>>({});
  const { values, edit, errors } = f;
  const busy = write.pending;
  const receipt = receipts.find((r) => r.receiptId === values.receiptId);

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (busy) return;
    const built = buildReturn(values);
    setLineErrors(built.lineErrors);
    f.check(built);
  }

  return (
    <CreateSheetFrame
      f={f}
      write={write}
      title={t("purchasing.returns.addTitle")}
      storeName={storeName}
      submitLabel={t("purchasing.returns.submit")}
      onClose={onClose}
      confirm={(body) => ({
        title: t("purchasing.confirm.returnTitle"),
        supplier: receipt?.supplierName ?? "",
        count: body.lines.length,
        total: typedTotal(receipt, body),
        effect: t("purchasing.confirm.returnEffect"),
        confirmLabel: t("purchasing.confirm.recordReturn"),
      })}
    >
      {props.ordersOn ? <p className="d-muted">{t("purchaseOrders.returnNote")}</p> : null}
      <form id={f.formId} onSubmit={onSubmit} noValidate className="d-prod-editfields">
        <RefSelect
          label={t("purchasing.returns.receipt")}
          required
          value={values.receiptId}
          options={[
            ["", t("purchasing.returns.receiptChoose")],
            ...receipts.map(
              (r) =>
                [
                  r.receiptId,
                  t("purchasing.returns.receiptOption", {
                    supplier: r.supplierName,
                    date: r.businessDate,
                  }),
                ] as const,
            ),
          ]}
          error={errors.receiptId}
          disabled={busy}
          onChange={(receiptId) => edit((v) => ({ ...v, receiptId, quantities: {} }))}
        />
        <RefSelect
          label={t("purchasing.field.reason")}
          required
          value={values.reason}
          options={[
            ["", t("purchasing.field.reasonChoose")],
            ...RETURN_REASONS.map((r) => [r, t(REASON_KEY[r])] as const),
          ]}
          error={errors.reason}
          disabled={busy}
          onChange={(reason) => edit((v) => ({ ...v, reason: reason as ReturnReason | "" }))}
        />
        <DateNoteFields f={f} disabled={busy} />
        <section className="d-transfer-lines" aria-labelledby={`${f.formId}-lines`}>
          <h3 id={`${f.formId}-lines`}>{t("purchasing.lines.title")}</h3>
          {receipt ? (
            <ReceiptItems
              receipt={receipt}
              quantities={values.quantities}
              errors={lineErrors}
              disabled={busy}
              onChange={(ref, q) =>
                edit((v) => ({ ...v, quantities: { ...v.quantities, [ref]: q } }))
              }
            />
          ) : (
            <p className="d-muted">{t("purchasing.returns.pickReceipt")}</p>
          )}
          <ErrorLine text={errors.lines} />
        </section>
        <WriteBanner write={write} />
      </form>
    </CreateSheetFrame>
  );
}
