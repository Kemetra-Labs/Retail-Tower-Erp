import { FormField } from "@/components/FormField";
import { FormSection } from "@/components/FormPage";
import { InlineError } from "@/components/InlineError";
import { ListState } from "@/components/ListState";
import { type MessageKey, useT } from "@/i18n";
import {
  type GoodsReceipt,
  type ReturnReason,
  type SupplierReturn,
  createSupplierReturn,
  listGoodsReceipts,
  listSupplierReturns,
} from "@/lib/purchasing-queries";
import {
  type FieldError,
  RETURN_REASONS,
  type ReturnField,
  buildReturn,
  todayDate,
} from "@/lib/purchasingLogic";
/**
 * RT-1693 returns to a supplier. A return names one goods receipt of the store and some of its
 * lines, up to what was received less what was already returned (the server refuses more, 422
 * `return_exceeds_received`). The goods leave the store's stock at the receipt's unit and cost.
 */
import { useState } from "react";
import { useOutletContext } from "react-router";
import { DocumentSection } from "./DocumentSection";
import type { PurchasingOutlet } from "./PurchasingLayout";
import {
  Col,
  DateSupplierCells,
  LineLeadCells,
  Money,
  PostingBadge,
  StoreSelect,
  TextField,
  WriteDrawer,
  storeNameOf,
} from "./PurchasingParts";
import { useStoreChoice } from "./ReceiptsTab";
import { purchasingKeys, useFormErrors, usePagedList, usePurchasingWrite } from "./usePurchasing";

const REASON_KEY: Record<ReturnReason, MessageKey> = {
  damaged: "purchasing.reason.damaged",
  expired: "purchasing.reason.expired",
  wrong_item: "purchasing.reason.wrong_item",
  excess: "purchasing.reason.excess",
  recall: "purchasing.reason.recall",
  other: "purchasing.reason.other",
};

function ReturnLines({
  receipt,
  quantities,
  onChange,
  errors,
}: Readonly<{
  receipt: GoodsReceipt;
  quantities: Record<string, string>;
  onChange: (lineRef: string, quantity: string) => void;
  errors: Record<string, FieldError>;
}>): React.JSX.Element {
  const t = useT();
  const messageOf = (e: FieldError | undefined): string | undefined => (e ? t(e) : undefined);
  return (
    <table className="data-table">
      <caption className="sr-only">{t("purchasing.lines.title")}</caption>
      <thead>
        <tr>
          <Col k="purchasing.col.product" />
          <Col k="purchasing.returns.received" num />
          <Col k="purchasing.returns.alreadyReturned" num />
          <Col k="purchasing.returns.returnNow" />
        </tr>
      </thead>
      <tbody>
        {receipt.lines.map((l) => (
          <tr key={l.lineRef} className="data-table__row">
            <LineLeadCells line={l} />
            <td className="data-table__cell--num">
              <bdi dir="ltr">{l.returnedQuantity}</bdi>
            </td>
            <td>
              <input
                className="input"
                inputMode="decimal"
                dir="ltr"
                autoComplete="off"
                aria-label={t("purchasing.returns.returnNowOf", { product: l.productName })}
                aria-invalid={errors[l.lineRef] ? true : undefined}
                value={quantities[l.lineRef] ?? ""}
                onChange={(e) => onChange(l.lineRef, e.target.value)}
              />
              <InlineError message={messageOf(errors[l.lineRef])} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ReturnDrawer({
  scope,
  storeId,
  onClose,
}: Readonly<{ scope: PurchasingOutlet; storeId: string; onClose: () => void }>) {
  const t = useT();
  const receipts = usePagedList<GoodsReceipt>(
    purchasingKeys.list(scope.tenantId, "receipts", storeId, ""),
    Boolean(scope.tenantId && storeId),
    (pageToken) => listGoodsReceipts(storeId, { pageToken }),
  );
  const [receiptId, setReceiptId] = useState("");
  const [businessDate, setBusinessDate] = useState(todayDate());
  const [reason, setReason] = useState<ReturnReason | "">("");
  const [note, setNote] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const { rowErrors: lineErrors, err, apply } = useFormErrors<ReturnField, FieldError>();
  const write = usePurchasingWrite<SupplierReturn>(scope.tenantId, (body, key) =>
    createSupplierReturn(storeId, body, key),
  );
  const receipt = receipts.rows.find((r) => r.receiptId === receiptId);
  const storeName = storeNameOf(scope.stores, storeId);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const built = buildReturn({ receiptId, businessDate, reason, note, quantities });
    const body = apply(built, built.lineErrors);
    if (body && (await write.submit(body))) onClose();
  }

  return (
    <WriteDrawer
      title={t("purchasing.returns.addTitle")}
      scope={<bdi>{storeName}</bdi>}
      write={write}
      submitLabel={t("purchasing.returns.submit")}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <FormSection>
        <FormField
          id="return-receipt"
          label={t("purchasing.returns.receipt")}
          required
          error={err("receiptId")}
        >
          {(aria) => (
            <select
              id="return-receipt"
              className="input"
              value={receiptId}
              onChange={(e) => {
                setReceiptId(e.target.value);
                setQuantities({});
              }}
              {...aria}
            >
              <option value="">{t("purchasing.returns.receiptChoose")}</option>
              {receipts.rows.map((r) => (
                <option key={r.receiptId} value={r.receiptId}>
                  {t("purchasing.returns.receiptOption", {
                    supplier: r.supplierName,
                    date: r.businessDate,
                  })}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <TextField
          id="return-date"
          label={t("purchasing.field.businessDate")}
          required
          error={err("businessDate")}
          type="date"
          value={businessDate}
          onChange={setBusinessDate}
        />
        <FormField
          id="return-reason"
          label={t("purchasing.field.reason")}
          required
          error={err("reason")}
        >
          {(aria) => (
            <select
              id="return-reason"
              className="input"
              value={reason}
              onChange={(e) => setReason(e.target.value as ReturnReason | "")}
              {...aria}
            >
              <option value="">{t("purchasing.field.reasonChoose")}</option>
              {RETURN_REASONS.map((r) => (
                <option key={r} value={r}>
                  {t(REASON_KEY[r])}
                </option>
              ))}
            </select>
          )}
        </FormField>
        <TextField
          id="return-note"
          label={t("purchasing.field.note")}
          value={note}
          onChange={setNote}
        />
      </FormSection>
      <fieldset className="form-section">
        <legend className="form-section__title">{t("purchasing.lines.title")}</legend>
        {receipts.isLoading ? (
          <ListState state="loading" label={t("purchasing.receipts.noun")} />
        ) : null}
        {receipt ? (
          <ReturnLines
            receipt={receipt}
            quantities={quantities}
            onChange={(ref, q) => setQuantities((prev) => ({ ...prev, [ref]: q }))}
            errors={lineErrors}
          />
        ) : (
          <p className="content__sub">{t("purchasing.returns.pickReceipt")}</p>
        )}
        <InlineError message={err("lines")} />
      </fieldset>
    </WriteDrawer>
  );
}

export function ReturnsTab(): React.JSX.Element {
  const t = useT();
  const scope = useOutletContext<PurchasingOutlet>();
  const [storeId, setStoreId] = useStoreChoice(scope);
  const [adding, setAdding] = useState(false);
  const list = usePagedList<SupplierReturn>(
    purchasingKeys.list(scope.tenantId, "returns", storeId),
    Boolean(scope.tenantId && storeId),
    (pageToken) => listSupplierReturns(storeId, { pageToken }),
  );

  return (
    <DocumentSection
      tab="returns"
      list={list}
      noun="purchasing.returns.noun"
      emptyKey="purchasing.returns.empty"
      missingStore={!storeId}
      filters=<StoreSelect
        id="returns-store"
        stores={scope.stores}
        value={storeId}
        onChange={setStoreId}
      />
      add={{ label: "purchasing.returns.add", onClick: () => setAdding(true) }}
      columns={
        <>
          <Col k="purchasing.field.businessDate" />
          <Col k="purchasing.field.supplier" />
          <Col k="purchasing.field.reason" />
          <Col k="purchasing.col.total" num />
          <Col k="purchasing.col.posting" />
        </>
      }
      row={(r) => (
        <tr key={r.returnId} className="data-table__row">
          <DateSupplierCells date={r.businessDate} supplier={r.supplierName} />
          <td>{t(REASON_KEY[r.reason])}</td>
          <td className="data-table__cell--num">
            <Money amount={r.totalCost} currency={r.currencyCode} />
          </td>
          <td>
            <PostingBadge status={r.posting.status} />
          </td>
        </tr>
      )}
    >
      {adding ? (
        <ReturnDrawer scope={scope} storeId={storeId} onClose={() => setAdding(false)} />
      ) : null}
    </DocumentSection>
  );
}
