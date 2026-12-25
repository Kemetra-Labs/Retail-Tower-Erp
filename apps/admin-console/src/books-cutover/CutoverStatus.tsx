/**
 * RT-1704: the books cutover's status as the server reports it. The cutover
 * date, who sent the batch and when, the refusal code of a failed batch, the
 * sales captured before the cutover (never posted to the ERP), each store's
 * opening stock with the sales waiting on it, and whether the financial
 * statements are open. Nothing here is computed: every state is the read's.
 */
import { formatDateTime, formatNumber, useT } from "@/i18n";
import type { BooksCutover } from "@/lib/books-cutover-queries";
import { PersonRef } from "@/people/PersonRef";
import { statusKey, storeStatusKey } from "./booksCutoverLogic";
import { waitOf } from "./openingWait";

const BADGES: Record<string, string> = {
  not_started: "badge badge--pending",
  submitted: "badge badge--pending",
  posting: "badge badge--pending",
  posted: "badge badge--success",
  failed: "badge badge--danger",
};

function StatusBadge({ status }: Readonly<{ status: string }>) {
  const t = useT();
  const key = statusKey(status);
  return (
    <span className={BADGES[status] ?? "badge"} data-testid="books-cutover-status">
      {key ? t(key) : <bdi dir="ltr">{status}</bdi>}
    </span>
  );
}

function Submitted({ cutover }: Readonly<{ cutover: BooksCutover }>) {
  const t = useT();
  if (!cutover.submittedAt) return <>{t("booksCutover.field.never")}</>;
  return (
    <>
      {t("booksCutover.field.submittedAt", { at: formatDateTime(cutover.submittedAt) })}{" "}
      {cutover.submittedByUserId ? <PersonRef userId={cutover.submittedByUserId} /> : null}
    </>
  );
}

function Statements({ cutover }: Readonly<{ cutover: BooksCutover }>) {
  const t = useT();
  if (cutover.status !== "posted" || !cutover.cutoverDate) {
    return <>{t("booksCutover.statements.closed")}</>;
  }
  return (
    <>
      {t("booksCutover.statements.open")} <bdi dir="ltr">{cutover.cutoverDate}</bdi>
    </>
  );
}

function StoreRows({
  cutover,
  storeNames,
}: Readonly<{ cutover: BooksCutover; storeNames: ReadonlyMap<string, string> }>) {
  const t = useT();
  if (cutover.stores.length === 0) return null;
  return (
    <table className="data-table data-table--strips" data-testid="books-cutover-stores">
      <caption className="data-table__caption">{t("booksCutover.stores.caption")}</caption>
      <thead>
        <tr>
          <th scope="col">{t("booksCutover.stores.store")}</th>
          <th scope="col">{t("booksCutover.stores.status")}</th>
          <th scope="col">
            {t(waitOf(cutover) ? "booksCutover.stores.heldForOpening" : "booksCutover.stores.held")}
          </th>
        </tr>
      </thead>
      <tbody>
        {cutover.stores.map((s) => {
          const key = storeStatusKey(s.status);
          return (
            <tr key={s.storeId} className="data-table__row data-table__row--static">
              <td>
                <bdi dir="auto">{storeNames.get(s.storeId) ?? s.storeId}</bdi>
              </td>
              <td>
                {key ? t(key) : <bdi dir="ltr">{s.status}</bdi>}
                {s.failureCode ? (
                  <>
                    {" "}
                    <bdi dir="ltr">({s.failureCode})</bdi>
                  </>
                ) : null}
              </td>
              <td>{formatNumber(s.heldSalesCount)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function CutoverStatus({
  cutover,
  storeNames,
}: Readonly<{ cutover: BooksCutover; storeNames: ReadonlyMap<string, string> }>) {
  const t = useT();
  return (
    <>
      <dl className="surface__detail">
        <div className="field-row">
          <dt className="field-row__label">{t("booksCutover.field.status")}</dt>
          <dd className="field-row__value">
            <StatusBadge status={cutover.status} />
            {cutover.failureCode ? (
              <>
                {" "}
                <bdi dir="ltr" data-testid="books-cutover-failure">
                  ({cutover.failureCode})
                </bdi>
              </>
            ) : null}
          </dd>
        </div>
        <div className="field-row">
          <dt className="field-row__label">{t("booksCutover.field.cutoverDate")}</dt>
          <dd className="field-row__value">
            {cutover.cutoverDate ? <bdi dir="ltr">{cutover.cutoverDate}</bdi> : "—"}
          </dd>
        </div>
        <div className="field-row">
          <dt className="field-row__label">{t("booksCutover.field.submitted")}</dt>
          <dd className="field-row__value">
            <Submitted cutover={cutover} />
          </dd>
        </div>
        <div className="field-row">
          <dt className="field-row__label">{t("booksCutover.field.preCutoverSales")}</dt>
          <dd className="field-row__value" data-testid="books-cutover-pre-sales">
            {t("booksCutover.field.preCutoverSalesValue", {
              count: cutover.preCutoverSalesCount,
            })}
          </dd>
        </div>
        <div className="field-row">
          <dt className="field-row__label">{t("booksCutover.field.statements")}</dt>
          <dd className="field-row__value" data-testid="books-cutover-statements">
            <Statements cutover={cutover} />
          </dd>
        </div>
      </dl>
      <StoreRows cutover={cutover} storeNames={storeNames} />
    </>
  );
}
