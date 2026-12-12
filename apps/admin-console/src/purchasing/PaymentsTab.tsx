import { FormSection } from "@/components/FormPage";
import { InlineError } from "@/components/InlineError";
import { ListState } from "@/components/ListState";
import { type MessageKey, useT } from "@/i18n";
import {
  type PaymentMethod,
  type SupplierInvoice,
  type SupplierPayment,
  createSupplierPayment,
  listSupplierInvoices,
  listSupplierPayments,
} from "@/lib/purchasing-queries";
import {
  type FieldError,
  PAYMENT_METHODS,
  type PaymentField,
  buildPayment,
  todayDate,
} from "@/lib/purchasingLogic";
/**
 * RT-1693 supplier payments (owner and tenant_admin). A payment settles one or more of a supplier's
 * invoices, in full or in part; the amount paid is the sum of the allocations, so the two can never
 * disagree. `cash` pays from a store's cash; `bank_transfer` from the company's bank account in
 * ERPNext. Outstanding amounts are the server's; an allocation above one is refused (422
 * `over_allocated`).
 */
import { useState } from "react";
import { useOutletContext } from "react-router";
import { DocumentSection } from "./DocumentSection";
import type { PurchasingOutlet } from "./PurchasingLayout";
import {
  Col,
  DateSupplierCells,
  Money,
  PostingBadge,
  StoreSelect,
  SupplierSelect,
  TextField,
  WriteDrawer,
  useActiveSuppliers,
} from "./PurchasingParts";
import { useStoreChoice } from "./documentParts";
import { purchasingKeys, useFormErrors, usePagedList, usePurchasingWrite } from "./usePurchasing";

const METHOD_KEY: Record<PaymentMethod, MessageKey> = {
  bank_transfer: "purchasing.method.bank_transfer",
  cash: "purchasing.method.cash",
};

function Allocations({
  scope,
  supplierId,
  amounts,
  onChange,
  errors,
  error,
}: Readonly<{
  scope: PurchasingOutlet;
  supplierId: string;
  amounts: Record<string, string>;
  onChange: (invoiceId: string, amount: string) => void;
  errors: Record<string, FieldError>;
  error?: string;
}>): React.JSX.Element {
  const t = useT();
  const messageOf = (e: FieldError | undefined): string | undefined => (e ? t(e) : undefined);
  const list = usePagedList<SupplierInvoice>(
    purchasingKeys.list(scope.tenantId, "invoices", "open", supplierId),
    Boolean(scope.tenantId && supplierId),
    (pageToken) => listSupplierInvoices({ supplierId, pageToken }),
  );
  const open = list.rows.filter((inv) => inv.payment !== "paid");
  let body: React.ReactNode;
  if (!supplierId) body = <p className="content__sub">{t("purchasing.payments.pickSupplier")}</p>;
  else if (list.isLoading)
    body = <ListState state="loading" label={t("purchasing.invoices.noun")} />;
  else if (open.length === 0) {
    body = <ListState state="empty" emptyMessage={t("purchasing.payments.noOpenInvoices")} />;
  } else {
    body = (
      <table className="data-table">
        <caption className="sr-only">{t("purchasing.payments.allocations")}</caption>
        <thead>
          <tr>
            <Col k="purchasing.field.invoiceNumber" />
            <Col k="purchasing.field.dueDate" />
            <Col k="purchasing.col.outstanding" num />
            <Col k="purchasing.payments.payNow" />
          </tr>
        </thead>
        <tbody>
          {open.map((inv) => (
            <tr key={inv.invoiceId} className="data-table__row">
              <th scope="row">
                <bdi dir="ltr">{inv.supplierInvoiceNumber}</bdi>
              </th>
              <td>
                <bdi dir="ltr">{inv.dueDate}</bdi>
              </td>
              <td className="data-table__cell--num">
                <Money amount={inv.outstandingAmount} currency={inv.currencyCode} />
              </td>
              <td>
                <input
                  className="input"
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  aria-label={t("purchasing.payments.payNowOf", {
                    number: inv.supplierInvoiceNumber,
                  })}
                  aria-invalid={errors[inv.invoiceId] ? true : undefined}
                  value={amounts[inv.invoiceId] ?? ""}
                  onChange={(e) => onChange(inv.invoiceId, e.target.value)}
                />
                <InlineError message={messageOf(errors[inv.invoiceId])} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <fieldset className="form-section" aria-invalid={error ? true : undefined}>
      <legend className="form-section__title">{t("purchasing.payments.allocations")}</legend>
      {body}
      <InlineError message={error} />
    </fieldset>
  );
}

function PaymentDrawer({
  scope,
  onClose,
}: Readonly<{ scope: PurchasingOutlet; onClose: () => void }>) {
  const t = useT();
  const [method, setMethod] = useState<PaymentMethod>("bank_transfer");
  const suppliers = useActiveSuppliers(scope.tenantId);
  const [supplierId, setSupplierId] = useState("");
  const [businessDate, setBusinessDate] = useState(todayDate());
  const [storeId, setStoreId] = useStoreChoice(scope);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const { rowErrors: allocationErrors, err, apply } = useFormErrors<PaymentField, FieldError>();
  const write = usePurchasingWrite<SupplierPayment>(scope.tenantId, createSupplierPayment);
  const draft = {
    supplierId,
    businessDate,
    method,
    storeId,
    reference,
    note,
    allocations: amounts,
  };
  const preview = buildPayment(draft);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const built = buildPayment(draft);
    const body = apply(built, built.allocationErrors);
    if (body && (await write.submit(body))) onClose();
  }

  return (
    <WriteDrawer
      title={t("purchasing.payments.addTitle")}
      write={write}
      submitLabel={t("purchasing.payments.submit")}
      onSubmit={onSubmit}
      onClose={onClose}
    >
      <FormSection>
        <SupplierSelect
          id="payment-supplier"
          suppliers={suppliers.rows}
          value={supplierId}
          onChange={(id) => {
            setSupplierId(id);
            setAmounts({});
          }}
          error={err("supplierId")}
        />
        <TextField
          id="payment-date"
          label={t("purchasing.field.paymentDate")}
          required
          error={err("businessDate")}
          type="date"
          value={businessDate}
          onChange={setBusinessDate}
        />
      </FormSection>
      <fieldset className="form-section">
        <legend className="form-section__title">{t("purchasing.field.method")}</legend>
        {PAYMENT_METHODS.map((m) => (
          <label key={m} className="purchasing__choice">
            <input
              type="radio"
              name="payment-method"
              checked={method === m}
              onChange={() => setMethod(m)}
            />
            {t(METHOD_KEY[m])}
          </label>
        ))}
      </fieldset>
      <FormSection>
        {method === "cash" ? (
          <StoreSelect
            id="payment-store"
            stores={scope.stores}
            value={storeId}
            onChange={setStoreId}
            error={err("storeId")}
          />
        ) : null}
        <TextField
          id="payment-reference"
          label={t("purchasing.field.reference")}
          error={err("reference")}
          ltr
          value={reference}
          onChange={setReference}
        />
        <TextField
          id="payment-note"
          label={t("purchasing.field.note")}
          value={note}
          onChange={setNote}
        />
      </FormSection>
      <Allocations
        scope={scope}
        supplierId={supplierId}
        amounts={amounts}
        onChange={(id, amount) => setAmounts((a) => ({ ...a, [id]: amount }))}
        errors={allocationErrors}
        error={err("allocations")}
      />
      <p className="purchasing__total" aria-live="polite">
        {t("purchasing.payments.amount")}: <Money amount={preview.amount} />
      </p>
    </WriteDrawer>
  );
}

export function PaymentsTab(): React.JSX.Element {
  const t = useT();
  const scope = useOutletContext<PurchasingOutlet>();
  const [adding, setAdding] = useState(false);
  const list = usePagedList<SupplierPayment>(
    purchasingKeys.list(scope.tenantId, "payments"),
    Boolean(scope.tenantId),
    (pageToken) => listSupplierPayments({ pageToken }),
  );

  return (
    <DocumentSection
      tab="payments"
      list={list}
      noun="purchasing.payments.noun"
      emptyKey="purchasing.payments.empty"
      add={{ label: "purchasing.payments.add", onClick: () => setAdding(true) }}
      columns={
        <>
          <Col k="purchasing.field.paymentDate" />
          <Col k="purchasing.field.supplier" />
          <Col k="purchasing.field.method" />
          <Col k="purchasing.payments.amount" num />
          <Col k="purchasing.payments.invoiceCount" />
          <Col k="purchasing.col.posting" />
        </>
      }
      row={(p) => (
        <tr key={p.paymentId} className="data-table__row">
          <DateSupplierCells date={p.businessDate} supplier={p.supplierName} />
          <td>{t(METHOD_KEY[p.method])}</td>
          <td className="data-table__cell--num">
            <Money amount={p.amount} currency={p.currencyCode} />
          </td>
          <td>{t("purchasing.payments.invoices", { count: p.allocations.length })}</td>
          <td>
            <PostingBadge status={p.posting.status} />
          </td>
        </tr>
      )}
    >
      {adding ? <PaymentDrawer scope={scope} onClose={() => setAdding(false)} /> : null}
    </DocumentSection>
  );
}
