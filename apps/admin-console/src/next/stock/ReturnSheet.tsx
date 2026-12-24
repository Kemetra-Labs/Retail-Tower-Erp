import { type MessageKey, useT } from "@/i18n";
import { formatMoney } from "@/i18n/format";
import type {
  GoodsReceipt,
  RequestSupplierReturnRequest,
  ReturnReason,
  SupplierReturnRequestResult,
} from "@/lib/purchasing-queries";
import {
  type FieldError,
  RETURN_REASONS,
  buildReturn,
  expectedTotal,
  todayDate,
} from "@/lib/purchasingLogic";
import type { WriteState } from "@/lib/usePurchasing";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RefSelect } from "../panel/formParts";
import { fmtQty } from "../quantity";
import { Button, Field } from "../ui";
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
 * RTV-46: the shop's write-off rule may make the return wait for a second person, so the form asks
 * whether the supplier already has the goods, and says what happens either way.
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
  goodsLeft: boolean;
  note: string;
  quantities: Record<string, string>;
}

const blank = (): Draft => ({
  receiptId: "",
  businessDate: todayDate(),
  reason: "",
  goodsLeft: false,
  note: "",
  quantities: {},
});

/** The form as it was when `body` was sent, for a sheet opened again on an unclear answer. */
const draftOf = (body: RequestSupplierReturnRequest): Draft => ({
  receiptId: body.receiptId,
  businessDate: body.businessDate,
  reason: body.reason,
  goodsLeft: body.goodsLeft,
  note: body.note ?? "",
  quantities: Object.fromEntries(body.lines.map((l) => [l.receiptLineRef, l.quantity])),
});

function isDirty(v: Draft): boolean {
  return Boolean(
    v.receiptId ||
      v.reason ||
      v.goodsLeft ||
      v.note.trim() ||
      Object.values(v.quantities).some((q) => q.trim()),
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
function typedTotal(receipt: GoodsReceipt | undefined, body: RequestSupplierReturnRequest) {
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
    Omit<CreateSheetProps<WriteState<SupplierReturnRequestResult>>, "onDone"> & {
      onDone: (saved: SupplierReturnRequestResult) => void;
      /** This store's goods receipts read so far, newest first. */
      receipts: readonly GoodsReceipt[];
      /** RTV-59 the tenant keeps purchase orders: a return does not reopen one. */
      ordersOn: boolean;
    }
  >,
): React.JSX.Element {
  const { storeName, receipts, write, onClose } = props;
  const t = useT();
  // It may be recorded or waiting: a changed form would ask for a second return of the same goods.
  const sent = write.unclear as RequestSupplierReturnRequest | undefined;
  const f = useCreateForm<Draft, RequestSupplierReturnRequest, SupplierReturnRequestResult>({
    ...props,
    blank: () => (sent ? draftOf(sent) : blank()),
    // What was sent is kept without this form, so closing it loses nothing.
    dirtyOf: (v) => !sent && isDirty(v),
  });
  // An earlier return was accepted after all: a form that still holds the same one closes before the
  // next paint, so it is never offered again. A different return being typed stays.
  const arrived = useRef(() => {});
  arrived.current = () => {
    const typed = JSON.stringify(buildReturn(f.values).body);
    if (write.pending || typed !== JSON.stringify(write.arrived)) return;
    f.form.settle();
    onClose();
  };
  useLayoutEffect(() => {
    if (write.arrived) arrived.current();
  }, [write.arrived]);
  // Its message means nothing on the next, empty form.
  useEffect(() => write.clearMessage, [write.clearMessage]);
  const [lineErrors, setLineErrors] = useState<Record<string, FieldError>>({});
  const { values, edit, errors } = f;
  const busy = write.pending || Boolean(sent);
  const tooOld = write.banner?.messageKey === "purchasing.errors.tooOld";
  const receipt = receipts.find((r) => r.receiptId === values.receiptId);

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (write.pending) return;
    if (sent) {
      f.check({ ok: true, body: sent, errors: {} });
      return;
    }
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
      submitLabel={t(
        sent && !write.pending ? "purchasing.v.sendAgain" : "purchasing.returns.submit",
      )}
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
        <div>
          <label className="d-check">
            <input
              type="checkbox"
              checked={values.goodsLeft}
              disabled={busy}
              aria-describedby={`${f.formId}-left`}
              onChange={(e) => edit((v) => ({ ...v, goodsLeft: e.target.checked }))}
            />
            <span>{t("purchasing.returns.goodsLeft")}</span>
          </label>
          <p className="d-muted" id={`${f.formId}-left`}>
            {t("purchasing.returns.goodsLeftHint")}
          </p>
        </div>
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
        {sent && !write.pending ? (
          <div className="d-transfer-line" data-testid="return-unclear">
            {tooOld ? null : <p>{t("purchasing.returns.unclear", { store: storeName })}</p>}
            <Button size="sm" onClick={write.forget}>
              {t("purchasing.returns.notRecorded")}
            </Button>
          </div>
        ) : null}
      </form>
    </CreateSheetFrame>
  );
}
