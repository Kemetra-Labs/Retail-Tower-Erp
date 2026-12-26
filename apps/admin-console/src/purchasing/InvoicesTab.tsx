import { Banner } from "@/components/Banner";
import { Drawer } from "@/components/Drawer";
import { FormField } from "@/components/FormField";
import { FormSection } from "@/components/FormPage";
import { InlineError } from "@/components/InlineError";
import { ListState } from "@/components/ListState";
import { type MessageKey, useT } from "@/i18n";
import {
  type GoodsReceipt,
  type SupplierInvoice,
  createSupplierInvoice,
  listGoodsReceipts,
  listSupplierInvoices,
} from "@/lib/purchasing-queries";
import {
  type GoodsLineDraft,
  type InvoiceField,
  type LineErrors,
  billableCost,
  buildInvoice,
  defaultDueDate,
  isReturnedInFull,
  sumDecimals,
  todayDate,
} from "@/lib/purchasingLogic";
/**
 * RT-1693 supplier invoices (owner and tenant_admin). An invoice bills earlier unbilled receipts of
 * one supplier at their received cost, or receives and bills in one document (`direct`). VAT is not
 * offered: no tenant is VAT-registered until the tenant VAT switch (RT-1694) is served, so every
 * invoice is sent with `vatApplies: false`, and the supplier's printed total must equal the net
 * amount (the server refuses a difference, 422 `total_mismatch`).
 */
import { useState } from "react";
import { useOutletContext } from "react-router";
import { HoldReason, InvoiceBalanceLines, Owed, ReadingStatus } from "./BalanceParts";
import { DocumentSection } from "./DocumentSection";
import type { PurchasingOutlet } from "./PurchasingLayout";
import {
  ActionsCol,
  Col,
  GoodsLinesEditor,
  Money,
  MoreButton,
  PostingBadge,
  ReadFailure,
  StoreSelect,
  SupplierSelect,
  TextField,
  WriteDrawer,
  useActiveSuppliers,
} from "./PurchasingParts";
import { ResendPosting } from "./ResendPosting";
import { DocumentLines, useStoreChoice } from "./documentParts";
import { useBalanceReading } from "./useBalanceReading";
import { purchasingKeys, useFormErrors, usePagedList, usePurchasingWrite } from "./usePurchasing";

const PAYMENT_KEY: Record<SupplierInvoice["payment"], MessageKey> = {
  unpaid: "purchasing.payment.unpaid",
  partly_paid: "purchasing.payment.partly_paid",
  paid: "purchasing.payment.paid",
};

function UnbilledReceipts({
  scope,
  storeId,
  supplierId,
  chosen,
  onToggle,
  error,
}: Readonly<{
  scope: PurchasingOutlet;
  storeId: string;
  supplierId: string;
  chosen: readonly string[];
  onToggle: (receipt: GoodsReceipt) => void;
  error?: string;
}>): React.JSX.Element {
  const t = useT();
  const list = usePagedList<GoodsReceipt>(
    purchasingKeys.list(scope.tenantId, "receipts", storeId, "unbilled", supplierId),
    Boolean(scope.tenantId && storeId && supplierId),
    (pageToken) => listGoodsReceipts(storeId, { supplierId, billing: "unbilled", pageToken }),
  );
  const offered = list.rows.filter((r) => !isReturnedInFull(r));
  // RTV-169: "nothing unbilled" is only true once every page was read without a failure.
  const nothing = offered.length === 0 && !list.hasMore && !list.error;
  let body: React.ReactNode;
  if (!storeId || !supplierId)
    body = <p className="content__sub">{t("purchasing.invoices.pickFirst")}</p>;
  else if (list.isLoading)
    body = <ListState state="loading" label={t("purchasing.receipts.noun")} />;
  else {
    body = (
      <>
        <ReadFailure error={list.error} />
        {nothing ? (
          <ListState state="empty" emptyMessage={t("purchasing.invoices.noUnbilled")} />
        ) : null}
        {offered.length > 0 ? (
          <ul className="purchasing__choices">
            {offered.map((r) => (
              <li key={r.receiptId}>
                <label className="purchasing__choice">
                  <input
                    type="checkbox"
                    checked={chosen.includes(r.receiptId)}
                    onChange={() => onToggle(r)}
                  />
                  <bdi dir="ltr">{r.businessDate}</bdi>
                  <Money amount={billableCost(r)} currency={r.currencyCode} />
                  {r.supplierDeliveryNote ? <bdi dir="ltr">{r.supplierDeliveryNote}</bdi> : null}
                </label>
              </li>
            ))}
          </ul>
        ) : null}
        <MoreButton list={list} />
      </>
    );
  }
  return (
    <fieldset className="form-section" aria-invalid={error ? true : undefined}>
      <legend className="form-section__title">{t("purchasing.invoices.receipts")}</legend>
      {body}
      <InlineError message={error} />
    </fieldset>
  );
}

function InvoiceDrawer({
  scope,
  onClose,
}: Readonly<{ scope: PurchasingOutlet; onClose: () => void }>) {
  const t = useT();
  const suppliers = useActiveSuppliers(scope.tenantId);
  const [basis, setBasis] = useState<"receipts" | "direct">("receipts");
  const [supplierId, setSupplierId] = useState("");
  const [number, setNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState(todayDate());
  const [dueDate, setDueDate] = useState(todayDate());
  const [total, setTotal] = useState("");
  const [storeId, setStoreId] = useStoreChoice(scope);
  const [chosen, setChosen] = useState<GoodsReceipt[]>([]);
  const [lines, setLines] = useState<GoodsLineDraft[]>([]);
  const [note, setNote] = useState("");
  const { errors, rowErrors: lineErrors, err, apply } = useFormErrors<InvoiceField, LineErrors>();
  const write = usePurchasingWrite<SupplierInvoice>(scope.tenantId, createSupplierInvoice);
  const terms = suppliers.rows.find((s) => s.supplierId === supplierId)?.defaultPaymentTermsDays;

  const chooseSupplier = (id: string): void => {
    setSupplierId(id);
    setChosen([]);
    const days = suppliers.rows.find((s) => s.supplierId === id)?.defaultPaymentTermsDays;
    setDueDate(defaultDueDate(invoiceDate, days));
  };
  const chooseStore = (id: string): void => {
    setStoreId(id);
    setChosen([]);
  };

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const built = buildInvoice({
      basis,
      supplierId,
      supplierInvoiceNumber: number,
      invoiceDate,
      dueDate,
      supplierTotal: total,
      receiptIds: chosen.map((r) => r.receiptId),
      storeId,
      lines,
      note,
    });
    const body = apply(built, built.lineErrors);
    if (body && (await write.submit(body))) onClose();
  }

  return (
    <WriteDrawer
      title={t("purchasing.invoices.addTitle")}
      notice={<Banner variant="info" message={t("purchasing.invoices.vatNote")} />}
      write={write}
      submitLabel={t("purchasing.invoices.submit")}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <fieldset className="form-section">
        <legend className="form-section__title">{t("purchasing.invoices.basis")}</legend>
        {(["receipts", "direct"] as const).map((b) => (
          <label key={b} className="purchasing__choice">
            <input
              type="radio"
              name="invoice-basis"
              checked={basis === b}
              onChange={() => setBasis(b)}
            />
            {t(
              b === "receipts"
                ? "purchasing.invoices.basisReceipts"
                : "purchasing.invoices.basisDirect",
            )}
          </label>
        ))}
      </fieldset>
      <FormSection>
        <SupplierSelect
          id="invoice-supplier"
          suppliers={suppliers.rows}
          value={supplierId}
          onChange={chooseSupplier}
          error={err("supplierId")}
        />
        <TextField
          id="invoice-number"
          label={t("purchasing.field.invoiceNumber")}
          required
          error={err("supplierInvoiceNumber")}
          ltr
          value={number}
          onChange={setNumber}
        />
        <FormField
          id="invoice-date"
          label={t("purchasing.field.invoiceDate")}
          required
          error={err("invoiceDate")}
        >
          {(aria) => (
            <input
              id="invoice-date"
              type="date"
              className="input"
              value={invoiceDate}
              onChange={(e) => {
                setInvoiceDate(e.target.value);
                setDueDate(defaultDueDate(e.target.value, terms));
              }}
              {...aria}
            />
          )}
        </FormField>
        <TextField
          id="invoice-due"
          label={t("purchasing.field.dueDate")}
          required
          error={err("dueDate")}
          type="date"
          value={dueDate}
          onChange={setDueDate}
        />
        <StoreSelect
          id="invoice-store"
          stores={scope.stores}
          value={storeId}
          onChange={chooseStore}
          error={err("storeId")}
        />
      </FormSection>
      {basis === "receipts" ? (
        <>
          <UnbilledReceipts
            scope={scope}
            storeId={storeId}
            supplierId={supplierId}
            chosen={chosen.map((r) => r.receiptId)}
            error={err("receiptIds")}
            onToggle={(r) =>
              setChosen((prev) =>
                prev.some((p) => p.receiptId === r.receiptId)
                  ? prev.filter((p) => p.receiptId !== r.receiptId)
                  : [...prev, r],
              )
            }
          />
          {chosen.length > 0 ? (
            <p className="purchasing__total">
              {t("purchasing.invoices.chosenTotal")}:{" "}
              <Money
                amount={sumDecimals(chosen.map(billableCost))}
                currency={chosen[0]?.currencyCode}
              />
            </p>
          ) : null}
        </>
      ) : (
        <GoodsLinesEditor
          tenantId={scope.tenantId}
          lines={lines}
          onChange={setLines}
          lineErrors={lineErrors}
          error={errors.lines}
        />
      )}
      <FormSection>
        <FormField
          id="invoice-total"
          label={t("purchasing.field.supplierTotal")}
          hint={t("purchasing.field.supplierTotalHint")}
          required
          error={err("supplierTotal")}
        >
          {(aria) => (
            <input
              id="invoice-total"
              className="input"
              inputMode="decimal"
              dir="ltr"
              autoComplete="off"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
        <TextField
          id="invoice-note"
          label={t("purchasing.field.note")}
          value={note}
          onChange={setNote}
        />
      </FormSection>
    </WriteDrawer>
  );
}

export function InvoicesTab(): React.JSX.Element {
  const t = useT();
  const scope = useOutletContext<PurchasingOutlet>();
  const [payment, setPayment] = useState<"" | SupplierInvoice["payment"]>("");
  const [adding, setAdding] = useState(false);
  const [opened, setOpen] = useState<SupplierInvoice | null>(null);
  const list = usePagedList<SupplierInvoice>(
    purchasingKeys.list(scope.tenantId, "invoices", payment),
    Boolean(scope.tenantId),
    (pageToken) => listSupplierInvoices({ payment: payment || undefined, pageToken }),
  );
  // The list is read again when a new balance arrives; the open invoice follows it.
  const open = opened && (list.rows.find((r) => r.invoiceId === opened.invoiceId) ?? opened);
  const reading = useBalanceReading(scope.tenantId, list.rows);

  return (
    <DocumentSection
      tab="invoices"
      notice={<ReadingStatus state={reading} />}
      list={list}
      noun="purchasing.invoices.noun"
      emptyKey="purchasing.invoices.empty"
      filters=<FormField id="invoices-payment" label={t("purchasing.invoices.paymentFilter")}>
        {(aria) => (
          <select
            id="invoices-payment"
            className="input"
            value={payment}
            onChange={(e) => setPayment(e.target.value as typeof payment)}
            {...aria}
          >
            <option value="">{t("purchasing.invoices.paymentAny")}</option>
            {(Object.keys(PAYMENT_KEY) as SupplierInvoice["payment"][]).map((p) => (
              <option key={p} value={p}>
                {t(PAYMENT_KEY[p])}
              </option>
            ))}
          </select>
        )}
      </FormField>
      add={{ label: "purchasing.invoices.add", onClick: () => setAdding(true) }}
      columns={
        <>
          <Col k="purchasing.field.invoiceNumber" />
          <Col k="purchasing.field.supplier" />
          <Col k="purchasing.field.invoiceDate" />
          <Col k="purchasing.field.dueDate" />
          <Col k="purchasing.col.total" num />
          <Col k="purchasing.col.outstanding" num />
          <Col k="purchasing.col.payment" />
          <Col k="purchasing.col.posting" />
          <ActionsCol />
        </>
      }
      row={(inv) => (
        <tr key={inv.invoiceId} className="data-table__row">
          <th scope="row">
            <bdi dir="ltr">{inv.supplierInvoiceNumber}</bdi>
          </th>
          <td>
            <bdi>{inv.supplierName}</bdi>
          </td>
          <td>
            <bdi dir="ltr">{inv.invoiceDate}</bdi>
          </td>
          <td>
            <bdi dir="ltr">{inv.dueDate}</bdi>
          </td>
          <td className="data-table__cell--num">
            <Money amount={inv.supplierTotal} currency={inv.currencyCode} />
          </td>
          <td className="data-table__cell--num">
            <Owed inv={inv} />
          </td>
          <td>
            {t(PAYMENT_KEY[inv.payment])} {inv.payment === "paid" ? null : <HoldReason inv={inv} />}
          </td>
          <td>
            <PostingBadge status={inv.posting.status} />
          </td>
          <td>
            <button
              type="button"
              className="btn-secondary"
              aria-label={t("purchasing.invoices.openOf", {
                number: inv.supplierInvoiceNumber,
              })}
              onClick={() => setOpen(inv)}
            >
              {t("purchasing.list.open")}
            </button>
          </td>
        </tr>
      )}
    >
      {adding ? <InvoiceDrawer scope={scope} onClose={() => setAdding(false)} /> : null}
      {open ? (
        <Drawer title={t("purchasing.invoices.detailTitle")} onClose={() => setOpen(null)}>
          <p className="content__sub">
            <bdi>{open.supplierName}</bdi> · <bdi dir="ltr">{open.supplierInvoiceNumber}</bdi>
          </p>
          <DocumentLines lines={open.lines} currency={open.currencyCode} />
          <p className="purchasing__total">
            {t("purchasing.col.net")}:{" "}
            <Money amount={open.netAmount} currency={open.currencyCode} />
          </p>
          <p className="purchasing__total">
            {t("purchasing.col.paid")}:{" "}
            <Money amount={open.paidAmount} currency={open.currencyCode} />
          </p>
          <p className="purchasing__total">
            {t("purchasing.col.outstanding")}: <Owed inv={open} />
          </p>
          <InvoiceBalanceLines inv={open} />
          <PostingBadge status={open.posting.status} />
          <ResendPosting key={open.invoiceId} tenantId={scope.tenantId} posting={open.posting} />
        </Drawer>
      ) : null}
    </DocumentSection>
  );
}
