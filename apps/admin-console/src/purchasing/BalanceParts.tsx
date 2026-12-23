import { Banner } from "@/components/Banner";
import { InlineError } from "@/components/InlineError";
import { type MessageKey, useT } from "@/i18n";
import { formatDateTime, formatMoney } from "@/i18n/format";
import type { BalanceReading, SupplierBalance, SupplierInvoice } from "@/lib/purchasing-queries";
import {
  READING_PROBLEM,
  isRefused,
  owedOf,
  payHold,
  refusalDetailsOf,
} from "@/lib/purchasingBalance";
import { type FieldError, isPositive } from "@/lib/purchasingLogic";
/**
 * RTV-42: the words and amounts around a supplier balance read from ERPNext: how old it is, what is
 * wrong when there is none, why an invoice cannot be paid, the supplier's own balance and credit,
 * and what a refused payment means. Every amount is the server's.
 */
import { Money } from "./PurchasingParts";
import type { BalanceReadingState } from "./useBalanceReading";

/** Not yet, rather than wrong: the reading now awaited is expected to clear these. */
const WAITS = new Set(["never_read", "too_old", "reading_in_progress"]);

/** ERPNext's amounts cannot be paid against: why, since when, and what to do. */
function ReadingProblem({
  reading,
  awaited,
  failed,
  again,
}: Readonly<{
  reading: BalanceReading;
  awaited: boolean;
  failed: boolean;
  again: React.ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const problem = reading.problem ?? "never_read";
  const waits = awaited && WAITS.has(problem);
  const message = [t(READING_PROBLEM[waits ? "reading_in_progress" : problem])];
  if (reading.readingAt) {
    message.push(t("purchasing.reading.last", { time: formatDateTime(reading.readingAt) }));
  }
  if (awaited) message.push(t("purchasing.reading.wait"));
  else if (failed) message.push(t("purchasing.reading.askFailed"));
  return (
    <Banner
      variant={waits ? "info" : "warning"}
      title={t("purchasing.reading.notUsable")}
      message={message.join(" ")}
      action={awaited ? undefined : again}
    />
  );
}

/** How recent ERPNext's amounts are, or why they cannot be paid against. */
export function ReadingStatus({
  state,
}: Readonly<{ state: BalanceReadingState }>): React.JSX.Element | null {
  const t = useT();
  const { reading, failed, asking, ask } = state;
  const again = (
    <button type="button" className="btn-secondary" disabled={asking} onClick={ask}>
      {t("purchasing.reading.ask")}
    </button>
  );
  if (!reading) {
    if (!failed) return null;
    return <Banner variant="warning" message={t("purchasing.reading.askFailed")} action={again} />;
  }
  const awaited = asking || Boolean(reading.requestedAt);
  if (!reading.usable || !reading.readingAt) {
    return <ReadingProblem reading={reading} awaited={awaited} failed={failed} again={again} />;
  }
  return (
    <p className="content__sub">
      {t.rich("purchasing.reading.asOf", { time: <bdi>{formatDateTime(reading.readingAt)}</bdi> })}{" "}
      {awaited ? t("purchasing.reading.updating") : null}
      {failed && !awaited ? t("purchasing.reading.askFailed") : null}
    </p>
  );
}

/** What is owed on an invoice, or that it is not known. */
export function Owed({ inv }: Readonly<{ inv: SupplierInvoice }>): React.JSX.Element {
  const t = useT();
  const owed = owedOf(inv);
  return owed === null ? (
    <>{t("purchasing.balance.unknown")}</>
  ) : (
    <Money amount={owed} currency={inv.currencyCode} />
  );
}

/** Why an invoice cannot be paid now, with the returns it waits for. */
export function HoldReason({ inv }: Readonly<{ inv: SupplierInvoice }>): React.JSX.Element | null {
  const t = useT();
  const hold = payHold(inv);
  if (!hold) return null;
  const refused = hold === "purchasing.hold.returnsRefused";
  const dates = (inv.balance?.blockingReturns ?? [])
    .filter((r) => isRefused(r) === refused)
    .map((r) => r.businessDate);
  return (
    <span className="content__sub">
      {t(hold)}
      {refused || hold === "purchasing.hold.returns" ? (
        <>
          {" "}
          <bdi dir="ltr">{dates.join(", ")}</bdi>
        </>
      ) : null}
    </span>
  );
}

function AmountLine({
  k,
  amount,
  currency,
}: Readonly<{ k: MessageKey; amount?: string | null; currency: string }>) {
  const t = useT();
  return amount ? (
    <p className="purchasing__total">
      {t(k)}: <Money amount={amount} currency={currency} />
    </p>
  ) : null;
}

/** The balance part of one invoice's detail: shown only for what is not zero. */
export function InvoiceBalanceLines({
  inv,
}: Readonly<{ inv: SupplierInvoice }>): React.JSX.Element | null {
  const b = inv.balance;
  if (!b) return null;
  const some = (amount: string | null) => (isPositive(amount) ? amount : null);
  return (
    <>
      <AmountLine
        k="purchasing.balance.available"
        amount={b.availableAmount}
        currency={inv.currencyCode}
      />
      <AmountLine
        k="purchasing.balance.credit"
        amount={some(b.creditAmount)}
        currency={inv.currencyCode}
      />
      <AmountLine
        k="purchasing.balance.paidNotInErpnext"
        amount={some(b.paidNotInErpnextAmount)}
        currency={inv.currencyCode}
      />
      <p>
        <HoldReason inv={inv} />
      </p>
    </>
  );
}

/** The supplier's whole position, which the invoices below may not add up to. */
export function SupplierPosition({
  balance,
  aged,
}: Readonly<{
  balance: SupplierBalance;
  /** Say how old the balance is: nothing else on the screen does. */
  aged: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  const { erpnext, beforeBooksStart: before, currencyCode: currency } = balance;
  const other = erpnext && Number(erpnext.otherItemsAmount) !== 0 ? erpnext.otherItemsAmount : null;
  return (
    <div>
      {aged && erpnext && balance.reading.readingAt ? (
        <p className="content__sub">
          {t("purchasing.reading.asOf", { time: formatDateTime(balance.reading.readingAt) })}
        </p>
      ) : null}
      <AmountLine k="purchasing.balance.erpnext" amount={erpnext?.balance} currency={currency} />
      <AmountLine k="purchasing.balance.other" amount={other} currency={currency} />
      <AmountLine
        k="purchasing.balance.beforeBooks"
        amount={isPositive(before.owedAmount) ? before.owedAmount : null}
        currency={currency}
      />
      {before.notCalculatedCount > 0 ? (
        <p className="content__sub">
          {t("purchasing.balance.notCalculated", { count: before.notCalculatedCount })}
        </p>
      ) : null}
    </div>
  );
}

/** The unused credit a payment may use, one row per return. */
export function Credits({
  balance,
  amounts,
  onChange,
  errors,
  error,
}: Readonly<{
  balance: SupplierBalance;
  amounts: Record<string, string>;
  onChange: (returnId: string, amount: string) => void;
  errors: Record<string, FieldError>;
  error?: string;
}>): React.JSX.Element | null {
  const t = useT();
  if (balance.credits.length === 0) return null;
  return (
    <fieldset className="form-section" aria-invalid={error ? true : undefined}>
      <legend className="form-section__title">{t("purchasing.credits.title")}</legend>
      <p className="form-section__lead">{t("purchasing.credits.lead")}</p>
      <ul className="purchasing__rows">
        {balance.credits.map((c) => {
          const e = errors[c.returnId];
          return (
            <li key={c.returnId} className="purchasing__row">
              <span>
                {t("purchasing.credits.returnDate")}: <bdi dir="ltr">{c.businessDate}</bdi>
              </span>
              <span>
                {t("purchasing.credits.available")}:{" "}
                <Money amount={c.availableAmount} currency={balance.currencyCode} />
              </span>
              <div className="purchasing__pay">
                <span className="field__label" aria-hidden="true">
                  {t("purchasing.credits.useNow")}
                </span>
                <input
                  className="input"
                  inputMode="decimal"
                  dir="ltr"
                  autoComplete="off"
                  aria-label={t("purchasing.credits.useNowOf", {
                    date: c.businessDate,
                    amount: formatMoney(c.availableAmount, balance.currencyCode),
                  })}
                  aria-invalid={e ? true : undefined}
                  value={amounts[c.returnId] ?? ""}
                  onChange={(ev) => onChange(c.returnId, ev.target.value)}
                />
                <InlineError message={e ? t(e) : undefined} />
              </div>
            </li>
          );
        })}
      </ul>
      <InlineError message={error} />
    </fieldset>
  );
}

/**
 * What a refusal names: the invoices or returns in the way, and the reading it was refused on unless
 * the live reading is already on screen (it says the same, and keeps up).
 */
export function RefusalDetails({
  details,
  invoices,
  liveReading,
}: Readonly<{
  details: unknown;
  invoices: readonly SupplierInvoice[];
  liveReading: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  const { reason, lastReadingAt, readingRequested, invoiceIds, returns } =
    refusalDetailsOf(details);
  const lines: React.ReactNode[] = [];
  if (!liveReading) {
    if (reason) lines.push(t(READING_PROBLEM[reason]));
    if (lastReadingAt) {
      lines.push(t("purchasing.reading.last", { time: formatDateTime(lastReadingAt) }));
    }
    if (readingRequested) lines.push(t("purchasing.reading.wait"));
  }
  const numbers = invoices
    .filter((i) => invoiceIds?.includes(i.invoiceId))
    .map((i) => i.supplierInvoiceNumber);
  const named = (key: MessageKey, values: string[]): void => {
    if (values.length === 0) return;
    lines.push(t.rich(key, { list: <bdi dir="ltr">{values.join(", ")}</bdi> }));
  };
  named("purchasing.refusal.invoices", numbers);
  const dated = (refused: boolean): string[] =>
    (returns ?? []).filter((r) => isRefused(r) === refused).map((r) => r.businessDate);
  named("purchasing.refusal.returns", dated(false));
  named("purchasing.refusal.returnsRefused", dated(true));
  if (lines.length === 0) return null;
  return (
    <ul className="purchasing__refusal">
      {lines.map((line, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rebuilt whole for each refusal
        <li key={i}>{line}</li>
      ))}
    </ul>
  );
}
