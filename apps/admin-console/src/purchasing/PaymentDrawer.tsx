import { Banner } from "@/components/Banner";
import { FormSection } from "@/components/FormPage";
import { InlineError } from "@/components/InlineError";
import { ListState } from "@/components/ListState";
import { type MessageKey, useT } from "@/i18n";
import {
  type CreateSupplierPaymentRequest,
  type PaymentMethod,
  type SupplierInvoice,
  type SupplierPayment,
  createSupplierPayment,
  listSupplierInvoices,
} from "@/lib/purchasing-queries";
import { isReadFromErpnext, payHold, refusalDetailsOf } from "@/lib/purchasingBalance";
import {
  type FieldError,
  PAYMENT_METHODS,
  type PaymentDraft,
  type PaymentField,
  amountsOf,
  buildPayment,
  leavesCredit,
  todayDate,
} from "@/lib/purchasingLogic";
/**
 * RT-1693 / RTV-42 recording a supplier payment. What can be paid comes from ERPNext's latest
 * reading; an invoice that cannot be paid says why. Unused supplier credit is offered, and leaving
 * it unused takes an explicit yes. A payment refused for an old balance says so, keeps what was
 * typed and waits for the person to confirm again: nothing here repeats a payment by itself.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Credits,
  HoldReason,
  Owed,
  ReadingStatus,
  RefusalDetails,
  SupplierPosition,
} from "./BalanceParts";
import type { PurchasingOutlet } from "./PurchasingLayout";
import {
  Money,
  StoreSelect,
  SupplierSelect,
  TextField,
  WriteDrawer,
  useActiveSuppliers,
} from "./PurchasingParts";
import { useStoreChoice } from "./documentParts";
import { METHOD_KEY } from "./paymentMethod";
import { useBalanceReading, useSupplierBalance } from "./useBalanceReading";
import {
  type PagedList,
  purchasingKeys,
  useFormErrors,
  usePagedList,
  usePurchasingWrite,
  useUnclearWrite,
} from "./usePurchasing";

function PayCell({
  inv,
  amount,
  onChange,
  error,
}: Readonly<{
  inv: SupplierInvoice;
  amount: string;
  onChange: (invoiceId: string, amount: string) => void;
  error?: string;
}>): React.JSX.Element {
  const t = useT();
  if (payHold(inv)) return <HoldReason inv={inv} />;
  const available = inv.balance?.availableAmount;
  return (
    <>
      <span className="field__label" aria-hidden="true">
        {t("purchasing.payments.payNow")}
      </span>
      <input
        className="input"
        inputMode="decimal"
        dir="ltr"
        autoComplete="off"
        aria-label={t("purchasing.payments.payNowOf", { number: inv.supplierInvoiceNumber })}
        aria-invalid={error ? true : undefined}
        value={amount}
        onChange={(e) => onChange(inv.invoiceId, e.target.value)}
      />
      {available && available !== inv.balance?.owedAmount ? (
        <span className="content__sub">
          {t("purchasing.balance.available")}:{" "}
          <Money amount={available} currency={inv.currencyCode} />
        </span>
      ) : null}
      <InlineError message={error} />
    </>
  );
}

function Allocations({
  list,
  supplierId,
  amounts,
  onChange,
  errors,
  error,
}: Readonly<{
  list: PagedList<SupplierInvoice>;
  supplierId: string;
  amounts: Record<string, string>;
  onChange: (invoiceId: string, amount: string) => void;
  errors: Record<string, FieldError>;
  error?: string;
}>): React.JSX.Element {
  const t = useT();
  const messageOf = (e: FieldError | undefined): string | undefined => (e ? t(e) : undefined);
  const open = list.rows.filter((inv) => inv.payment !== "paid");
  let body: React.ReactNode;
  if (!supplierId) body = <p className="content__sub">{t("purchasing.payments.pickSupplier")}</p>;
  else if (list.isLoading)
    body = <ListState state="loading" label={t("purchasing.invoices.noun")} />;
  else if (list.error && list.rows.length === 0) {
    body = <p className="content__sub">{t("purchasing.list.loadFailed")}</p>;
  } else if (open.length === 0 && !list.hasMore) {
    body = <ListState state="empty" emptyMessage={t("purchasing.payments.noOpenInvoices")} />;
  } else {
    body = (
      <ul className="purchasing__rows">
        {open.map((inv) => (
          <li key={inv.invoiceId} className="purchasing__row">
            <strong>
              <bdi dir="ltr">{inv.supplierInvoiceNumber}</bdi>
            </strong>
            <span>
              {t("purchasing.col.outstanding")}: <Owed inv={inv} />
            </span>
            <span className="content__sub">
              {t("purchasing.field.dueDate")}: <bdi dir="ltr">{inv.dueDate}</bdi>
            </span>
            <div className="purchasing__pay">
              <PayCell
                inv={inv}
                amount={amounts[inv.invoiceId] ?? ""}
                onChange={onChange}
                error={messageOf(errors[inv.invoiceId])}
              />
            </div>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <fieldset className="form-section" aria-invalid={error ? true : undefined}>
      <legend className="form-section__title">{t("purchasing.payments.allocations")}</legend>
      {body}
      {supplierId && list.hasMore ? (
        <button
          type="button"
          className="btn-secondary"
          disabled={list.isFetchingNextPage}
          onClick={list.loadMore}
        >
          {t("purchasing.list.more")}
        </button>
      ) : null}
      <InlineError message={error} />
    </fieldset>
  );
}

/** Why a payment must wait for a look at the supplier's unused credit; undefined to go on. */
function creditCheck(loading: boolean, unconfirmed: boolean): MessageKey | undefined {
  if (loading) return "purchasing.credits.loading";
  return unconfirmed ? "purchasing.credits.mustConfirm" : undefined;
}

/**
 * Everything a payment is checked and sent with. An amount typed on a row that is no longer offered
 * is not sent. After an unclear answer the form is locked: all that can be sent is the very same body
 * under its own key, whatever the balances say since, so one payment is never recorded twice.
 */
function usePayment(scope: PurchasingOutlet, fields: PaymentFields, onDone: () => void) {
  const { supplierId } = fields;
  const [tried, setTried] = useState(false);
  // The credit the person agreed to leave: exactly what was offered and used then.
  const [left, setLeft] = useState("");
  const { rowErrors, err, apply } = useFormErrors<PaymentField, FieldError>();
  const write = usePurchasingWrite<SupplierPayment>(
    scope.tenantId,
    createSupplierPayment,
    slotOf(scope),
    ANSWER_LIMIT_MS,
  );
  const invoices = usePagedList<SupplierInvoice>(
    purchasingKeys.list(scope.tenantId, "invoices", "open", supplierId),
    Boolean(scope.tenantId && supplierId),
    (pageToken) => listSupplierInvoices({ supplierId, pageToken }),
  );
  const reading = useBalanceReading(scope.tenantId, invoices.rows);
  const balance = useSupplierBalance(scope.tenantId, supplierId);
  const credits = balance.data?.credits ?? [];

  const payable = invoices.rows.filter((inv) => inv.payment !== "paid" && !payHold(inv));
  const draft = {
    ...fields,
    allocations: amountsOf(
      fields.allocations,
      payable.map((inv) => inv.invoiceId),
    ),
    credits: amountsOf(
      fields.credits,
      credits.map((c) => c.returnId),
    ),
  };
  const unclear = write.unclear as CreateSupplierPaymentRequest | undefined;
  const paysErpnext = payable.some(
    (inv) => isReadFromErpnext(inv) && draft.allocations[inv.invoiceId]?.trim(),
  );
  const mustConfirm = !unclear && paysErpnext && leavesCredit(credits, draft.credits);
  const creditKey = JSON.stringify([credits, draft.credits]);
  const leaves = left === creditKey;
  const stop = unclear
    ? undefined
    : creditCheck(paysErpnext && balance.isLoading, mustConfirm && !leaves);

  function checked(): CreateSupplierPaymentRequest | undefined {
    const built = buildPayment(draft);
    const body = apply(built, built.allocationErrors);
    setTried(true);
    return stop ? undefined : body;
  }

  async function submit(): Promise<void> {
    const body = unclear ?? checked();
    if (body && !done) await write.submit(body);
  }

  // Recorded, by this form or by one that was closed while its send was running: before the next
  // paint, so the same payment is never offered again.
  const [before] = useState(write.recorded);
  const done = write.recorded !== before;
  const finish = useRef(onDone);
  finish.current = onDone;
  useLayoutEffect(() => {
    if (done) finish.current();
  }, [done]);

  // A refusal may have asked ERPNext for a new reading, and the amounts may have moved.
  const refresh = useRef(() => {});
  refresh.current = () => {
    reading.refresh();
    invoices.retry();
    void balance.refetch();
  };
  const refused = write.banner?.variant === "danger" ? write.banner : undefined;
  useEffect(() => {
    if (refused) refresh.current();
  }, [refused]);
  // The payments list is where the person sees whether an unclear payment was recorded.
  const qc = useQueryClient();
  const isUnclear = Boolean(unclear) && !write.pending;
  useEffect(() => {
    if (!isUnclear) return;
    const refreshList = () =>
      void qc.invalidateQueries({ queryKey: purchasingKeys.list(scope.tenantId, "payments") });
    refreshList();
    const timer = setInterval(refreshList, LIST_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isUnclear, qc, scope.tenantId]);

  // A payment refused for an old balance: say when a newer one is here. It is never sent by itself.
  const refusal = refusalDetailsOf(write.refusalDetails);
  const now = reading.reading;
  const arrived = Boolean(
    refusal.reason && now?.usable && now.readingAt !== (refusal.lastReadingAt ?? null),
  );
  return {
    write,
    invoices,
    reading,
    balance,
    submit,
    rowErrors,
    err,
    arrived,
    amount: unclear?.amount ?? buildPayment(draft).amount,
    isUnclear,
    locked: Boolean(unclear) || write.pending || done,
    mustConfirm,
    leaves,
    setLeaves: (yes: boolean) => setLeft(yes ? creditKey : ""),
    creditStop: tried ? stop : undefined,
    restart: () => setTried(false),
  };
}

/** One payment at a time, per person and organization, may be waiting for a clear answer. */
const slotOf = (scope: PurchasingOutlet): string => `payment:${scope.userId ?? ""}`;

/** A form waits this long for an answer; while the answer is unclear the list is read this often. */
const ANSWER_LIMIT_MS = 60_000;
const LIST_REFRESH_MS = 30_000;

type PaymentFields = Required<PaymentDraft>;

/** What the last answer means: refused, unclear, or refused and newer balances are here. */
function AnswerNotice({
  pay,
  onClose,
}: Readonly<{ pay: ReturnType<typeof usePayment>; onClose: () => void }>) {
  const t = useT();
  if (pay.isUnclear) {
    return (
      <Banner
        variant="info"
        title={t("purchasing.unclear.title")}
        message={t("purchasing.unclear.body")}
        action={
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              pay.write.forget();
              onClose();
            }}
          >
            {t("purchasing.unclear.discard")}
          </button>
        }
      />
    );
  }
  if (pay.arrived) return <Banner variant="success" message={t("purchasing.refusal.arrived")} />;
  if (!pay.write.banner) return null;
  return (
    <RefusalDetails
      details={pay.write.refusalDetails}
      invoices={pay.invoices.rows}
      liveReading={Boolean(pay.reading.reading)}
    />
  );
}

const amountsBy = (rows: readonly (readonly [string, string])[]): Record<string, string> =>
  Object.fromEntries(rows);

export function PaymentDrawer({
  scope,
  onClose,
}: Readonly<{ scope: PurchasingOutlet; onClose: () => void }>) {
  const t = useT();
  // A payment that may have been recorded comes back as it was sent, however the form was left.
  const kept = useUnclearWrite<CreateSupplierPaymentRequest>(scope.tenantId, slotOf(scope));
  const [method, setMethod] = useState<PaymentMethod>(kept?.method ?? "bank_transfer");
  const suppliers = useActiveSuppliers(scope.tenantId);
  const [supplierId, setSupplierId] = useState(kept?.supplierId ?? "");
  const [businessDate, setBusinessDate] = useState(kept?.businessDate ?? todayDate());
  const [storeId, setStoreId] = useStoreChoice(scope, kept?.storeId);
  const [reference, setReference] = useState(kept?.reference ?? "");
  const [note, setNote] = useState(kept?.note ?? "");
  const [amounts, setAmounts] = useState(() =>
    amountsBy((kept?.allocations ?? []).map((a) => [a.invoiceId, a.amount])),
  );
  const [credits, setCredits] = useState(() =>
    amountsBy((kept?.credits ?? []).map((c) => [c.returnId, c.amount])),
  );
  const pay = usePayment(
    scope,
    {
      supplierId,
      businessDate,
      method,
      storeId,
      reference,
      note,
      allocations: amounts,
      credits,
    },
    onClose,
  );
  const { write, invoices, reading, balance, err } = pay;

  return (
    <WriteDrawer
      title={t("purchasing.payments.addTitle")}
      write={pay.arrived ? { pending: write.pending } : write}
      submitLabel={t("purchasing.payments.submit")}
      onSubmit={(e) => {
        e.preventDefault();
        void pay.submit();
      }}
      onClose={onClose}
    >
      <AnswerNotice pay={pay} onClose={onClose} />
      <fieldset className="purchasing__lock" disabled={pay.locked}>
        <FormSection>
          <SupplierSelect
            id="payment-supplier"
            suppliers={suppliers.rows}
            value={supplierId}
            onChange={(id) => {
              setSupplierId(id);
              setAmounts({});
              setCredits({});
              pay.restart();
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
        <ReadingStatus state={reading} />
        {balance.data ? <SupplierPosition balance={balance.data} aged={!reading.reading} /> : null}
        <Allocations
          list={invoices}
          supplierId={supplierId}
          amounts={amounts}
          onChange={(id, amount) => setAmounts((a) => ({ ...a, [id]: amount }))}
          errors={pay.rowErrors}
          error={err("allocations")}
        />
        {balance.data ? (
          <Credits
            balance={balance.data}
            amounts={credits}
            onChange={(id, amount) => {
              setCredits((c) => ({ ...c, [id]: amount }));
            }}
            errors={pay.rowErrors}
            error={err("credits")}
          />
        ) : null}
        {balance.isError ? (
          <Banner variant="warning" message={t("purchasing.credits.notRead")} />
        ) : null}
        {pay.mustConfirm ? (
          <label className="purchasing__choice">
            <input
              type="checkbox"
              checked={pay.leaves}
              onChange={(e) => pay.setLeaves(e.target.checked)}
            />
            {t("purchasing.credits.leave")}
          </label>
        ) : null}
        <InlineError message={pay.creditStop ? t(pay.creditStop) : undefined} />
      </fieldset>
      <p className="purchasing__total" aria-live="polite">
        {t("purchasing.payments.amount")}: <Money amount={pay.amount} />
      </p>
    </WriteDrawer>
  );
}
