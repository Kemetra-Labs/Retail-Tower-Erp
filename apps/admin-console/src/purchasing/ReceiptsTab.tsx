import { Drawer } from "@/components/Drawer";
import { FormField } from "@/components/FormField";
import { FormSection } from "@/components/FormPage";
import { type MessageKey, useT } from "@/i18n";
import { formatDateTime } from "@/i18n/format";
import { type GoodsReceipt, createGoodsReceipt, listGoodsReceipts } from "@/lib/purchasing-queries";
import {
  type GoodsLineDraft,
  type LineErrors,
  type ReceiptField,
  buildReceipt,
  todayDate,
} from "@/lib/purchasingLogic";
/**
 * RT-1693 receive goods: the store's goods receipts, newest first, and the receive drawer. A
 * receipt is an append-only fact: it moves the store's stock in when recorded and is never edited;
 * a mistake is corrected by a return to the supplier. Costs exclude VAT; the server computes the
 * line costs and the total.
 */
import { useState } from "react";
import { useOutletContext } from "react-router";
import { DocumentSection } from "./DocumentSection";
import type { PurchasingOutlet } from "./PurchasingLayout";
import {
  ActionsCol,
  Col,
  DateSupplierCells,
  GoodsLinesEditor,
  LineLeadCells,
  Money,
  PostingBadge,
  StoreSelect,
  SupplierSelect,
  TextField,
  WriteDrawer,
  storeNameOf,
  useActiveSuppliers,
} from "./PurchasingParts";
import { purchasingKeys, useFormErrors, usePagedList, usePurchasingWrite } from "./usePurchasing";

const BILLING_KEY: Record<GoodsReceipt["billing"], MessageKey> = {
  unbilled: "purchasing.billing.unbilled",
  billed: "purchasing.billing.billed",
};

export function useStoreChoice(scope: PurchasingOutlet): [string, (id: string) => void] {
  const fallback = scope.activeStoreId ?? scope.stores[0]?.id ?? "";
  const [chosen, setChosen] = useState<string>("");
  return [chosen || fallback, setChosen];
}

function ReceiveDrawer({
  scope,
  storeId,
  onClose,
}: Readonly<{ scope: PurchasingOutlet; storeId: string; onClose: () => void }>) {
  const t = useT();
  const suppliers = useActiveSuppliers(scope.tenantId);
  const [supplierId, setSupplierId] = useState("");
  const [businessDate, setBusinessDate] = useState(todayDate());
  const [deliveryNote, setDeliveryNote] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<GoodsLineDraft[]>([]);
  const { errors, rowErrors: lineErrors, err, apply } = useFormErrors<ReceiptField, LineErrors>();
  const write = usePurchasingWrite<GoodsReceipt>(scope.tenantId, (body, key) =>
    createGoodsReceipt(storeId, body, key),
  );
  const storeName = storeNameOf(scope.stores, storeId);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const built = buildReceipt({
      supplierId,
      businessDate,
      supplierDeliveryNote: deliveryNote,
      note,
      lines,
    });
    const body = apply(built, built.lineErrors);
    if (body && (await write.submit(body))) onClose();
  }

  return (
    <WriteDrawer
      title={t("purchasing.receipts.addTitle")}
      scope={<bdi>{storeName}</bdi>}
      write={write}
      submitLabel={t("purchasing.receipts.submit")}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <FormSection>
        <SupplierSelect
          id="receipt-supplier"
          suppliers={suppliers.rows}
          value={supplierId}
          onChange={setSupplierId}
          error={err("supplierId")}
        />
        <TextField
          id="receipt-date"
          type="date"
          label={t("purchasing.field.businessDate")}
          required
          value={businessDate}
          onChange={setBusinessDate}
          error={err("businessDate")}
        />
        <TextField
          id="receipt-delivery-note"
          ltr
          label={t("purchasing.field.deliveryNote")}
          value={deliveryNote}
          onChange={setDeliveryNote}
          error={err("supplierDeliveryNote")}
        />
        <TextField
          id="receipt-note"
          label={t("purchasing.field.note")}
          value={note}
          onChange={setNote}
        />
      </FormSection>
      <GoodsLinesEditor
        tenantId={scope.tenantId}
        lines={lines}
        onChange={setLines}
        lineErrors={lineErrors}
        error={errors.lines}
      />
    </WriteDrawer>
  );
}

/** The read-only lines of one document, for a detail drawer. */
export function DocumentLines({
  lines,
  currency,
}: Readonly<{
  lines: readonly {
    lineRef: string;
    productName: string;
    quantity: string;
    stockingUnit: string;
    unitCost: string;
    lineCost: string;
  }[];
  currency: string;
}>): React.JSX.Element {
  const t = useT();
  return (
    <table className="data-table">
      <caption className="sr-only">{t("purchasing.lines.title")}</caption>
      <thead>
        <tr>
          <Col k="purchasing.col.product" />
          <Col k="purchasing.col.quantity" num />
          <Col k="purchasing.col.unitCost" num />
          <Col k="purchasing.col.lineCost" num />
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => (
          <tr key={l.lineRef} className="data-table__row">
            <LineLeadCells line={l} />
            <td className="data-table__cell--num">
              <Money amount={l.unitCost} currency={currency} />
            </td>
            <td className="data-table__cell--num">
              <Money amount={l.lineCost} currency={currency} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ReceiptsTab(): React.JSX.Element {
  const t = useT();
  const scope = useOutletContext<PurchasingOutlet>();
  const [storeId, setStoreId] = useStoreChoice(scope);
  const [billing, setBilling] = useState<"" | GoodsReceipt["billing"]>("");
  const [receiving, setReceiving] = useState(false);
  const [open, setOpen] = useState<GoodsReceipt | null>(null);
  const list = usePagedList<GoodsReceipt>(
    purchasingKeys.list(scope.tenantId, "receipts", storeId, billing),
    Boolean(scope.tenantId && storeId),
    (pageToken) => listGoodsReceipts(storeId, { billing: billing || undefined, pageToken }),
  );

  return (
    <DocumentSection
      tab="receipts"
      list={list}
      noun="purchasing.receipts.noun"
      emptyKey="purchasing.receipts.empty"
      missingStore={!storeId}
      filters={
        <>
          <StoreSelect
            id="receipts-store"
            stores={scope.stores}
            value={storeId}
            onChange={setStoreId}
          />
          <FormField id="receipts-billing" label={t("purchasing.receipts.billingFilter")}>
            {(aria) => (
              <select
                id="receipts-billing"
                className="input"
                value={billing}
                onChange={(e) => setBilling(e.target.value as typeof billing)}
                {...aria}
              >
                <option value="">{t("purchasing.receipts.billingAny")}</option>
                <option value="unbilled">{t("purchasing.billing.unbilled")}</option>
                <option value="billed">{t("purchasing.billing.billed")}</option>
              </select>
            )}
          </FormField>
        </>
      }
      add={{ label: "purchasing.receipts.add", onClick: () => setReceiving(true) }}
      columns={
        <>
          <Col k="purchasing.field.businessDate" />
          <Col k="purchasing.field.supplier" />
          <Col k="purchasing.col.total" num />
          <Col k="purchasing.col.billing" />
          <Col k="purchasing.col.posting" />
          <ActionsCol />
        </>
      }
      row={(r) => (
        <tr key={r.receiptId} className="data-table__row">
          <DateSupplierCells date={r.businessDate} supplier={r.supplierName} />
          <td className="data-table__cell--num">
            <Money amount={r.totalCost} currency={r.currencyCode} />
          </td>
          <td>{t(BILLING_KEY[r.billing])}</td>
          <td>
            <PostingBadge status={r.posting.status} />
          </td>
          <td>
            <button
              type="button"
              className="btn-secondary"
              aria-label={t("purchasing.receipts.openOf", {
                supplier: r.supplierName,
                date: r.businessDate,
              })}
              onClick={() => setOpen(r)}
            >
              {t("purchasing.list.open")}
            </button>
          </td>
        </tr>
      )}
    >
      {receiving ? (
        <ReceiveDrawer scope={scope} storeId={storeId} onClose={() => setReceiving(false)} />
      ) : null}
      {open ? (
        <Drawer title={t("purchasing.receipts.detailTitle")} onClose={() => setOpen(null)}>
          <p className="content__sub">
            <bdi>{open.supplierName}</bdi> · <bdi dir="ltr">{open.businessDate}</bdi> ·{" "}
            {t("purchasing.detail.recordedAt", { time: formatDateTime(open.recordedAt) })}
          </p>
          {open.supplierDeliveryNote ? (
            <p className="content__sub">
              {t("purchasing.field.deliveryNote")}: <bdi dir="ltr">{open.supplierDeliveryNote}</bdi>
            </p>
          ) : null}
          <DocumentLines lines={open.lines} currency={open.currencyCode} />
          <p className="purchasing__total">
            {t("purchasing.col.total")}:{" "}
            <Money amount={open.totalCost} currency={open.currencyCode} />
          </p>
          <PostingBadge status={open.posting.status} />
        </Drawer>
      ) : null}
    </DocumentSection>
  );
}
