/**
 * RTV-127: what is still open on the purchases from before the books start.
 * Retail Tower lists it and adds it to the opening itself; the owner confirms
 * that the accountant's figures hold the same amounts.
 */
import { Banner } from "@/components/Banner";
import { DataTableScroll } from "@/components/DataTableScroll";
import { formatMoney, useT } from "@/i18n";
import type { OlderPurchases as Older } from "@/lib/books-cutover-queries";
import { hasOlder, hasUnbilled } from "./olderPurchases";
import type { OlderPurchasesRead } from "./useBooksCutover";

function Invoices({ older, currency }: Readonly<{ older: Older; currency: string }>) {
  const t = useT();
  if (older.invoices.length === 0) return null;
  return (
    <DataTableScroll captionId="books-cutover-older-title">
      <table className="data-table" aria-labelledby="books-cutover-older-title">
        <thead>
          <tr>
            <th scope="col">{t("booksCutover.older.supplier")}</th>
            <th scope="col">{t("booksCutover.older.number")}</th>
            <th scope="col">{t("booksCutover.older.date")}</th>
            <th scope="col">{t("booksCutover.older.due")}</th>
            <th scope="col">{t("booksCutover.older.left")}</th>
          </tr>
        </thead>
        <tbody>
          {older.invoices.map((i) => (
            <tr className="data-table__row data-table__row--static" key={i.invoiceId}>
              <td>
                <bdi dir="auto">{i.supplierName}</bdi>
              </td>
              <td>
                <bdi dir="auto">{i.supplierInvoiceNumber}</bdi>
              </td>
              <td>
                <bdi dir="ltr">{i.invoiceDate}</bdi>
              </td>
              <td>
                <bdi dir="ltr">{i.dueDate}</bdi>
              </td>
              <td>
                <bdi dir="ltr">{formatMoney(i.outstandingAmount, currency)}</bdi>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </DataTableScroll>
  );
}

export function OlderPurchases({
  read,
  currency,
  repeated,
  confirmed,
  onConfirm,
}: Readonly<{
  read: OlderPurchasesRead;
  currency: string;
  /** Invoice numbers the payables file repeats. */
  repeated: readonly string[];
  confirmed: boolean;
  onConfirm: (confirmed: boolean) => void;
}>) {
  const t = useT();
  if (read.kind === "loading") return <p>{t("booksCutover.older.loading")}</p>;
  if (read.kind === "error") {
    return (
      <Banner
        variant="danger"
        message={t("booksCutover.older.loadFailed")}
        action={
          <button type="button" className="btn-secondary" onClick={read.retry}>
            {t("booksCutover.retry")}
          </button>
        }
      />
    );
  }
  const { older } = read;
  if (!hasOlder(older)) return null;
  return (
    <section
      className="books-cutover__goods"
      aria-labelledby="books-cutover-older-title"
      data-testid="books-cutover-older"
    >
      <h4 id="books-cutover-older-title">{t("booksCutover.older.title")}</h4>
      <p>{t("booksCutover.older.body")}</p>
      <Invoices older={older} currency={currency} />
      {hasUnbilled(older) ? (
        <p data-testid="books-cutover-older-unbilled">
          {t("booksCutover.older.unbilled")}{" "}
          <bdi dir="ltr">{formatMoney(older.receivedNotBilled, currency)}</bdi>
        </p>
      ) : null}
      {repeated.length > 0 ? (
        <p className="field__error" role="alert">
          {t("booksCutover.older.repeated")} <bdi dir="auto">{repeated.join(", ")}</bdi>
        </p>
      ) : null}
      <label className="surface__impact-review">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => onConfirm(e.target.checked)}
          data-testid="books-cutover-older-confirm"
        />
        <span>{t("booksCutover.older.confirm")}</span>
      </label>
    </section>
  );
}
