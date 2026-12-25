/**
 * RTV-92: what the recorded books start date means now. Nothing but the opening
 * goes to ERPNext until the whole opening is in; how much waits and since when,
 * what was closed as history, what still stands in the way of sending, and the
 * documents ERPNext holds although they are from before the start. Every figure
 * is the server's; Retail Tower never cancels a document in ERPNext.
 */
import { DataTableScroll } from "@/components/DataTableScroll";
import { formatDateTime, formatNumber, useT } from "@/i18n";
import type { BooksCutover, BooksOpeningWait } from "@/lib/books-cutover-queries";
import { GoodsOnTheWay, type StoreNames } from "./GoodsOnTheWay";
import { LookAction } from "./LookAction";
import { UnmetList } from "./UnmetDetails";
import { todayIso } from "./booksCutoverLogic";
import { recoveryOf } from "./openingRecovery";
import { daysSinceStart, waitOf } from "./openingWait";

function Facts({ wait, unsent }: Readonly<{ wait: BooksOpeningWait; unsent: boolean }>) {
  const t = useT();
  // The server counts both kinds as closed; only the first is in the opening balances.
  const older = wait.closedCount - wait.returnsOfOlderSalesCount;
  const days = daysSinceStart(wait.startDate, todayIso());
  return (
    <ul className="books-cutover__facts" data-testid="books-cutover-wait-facts">
      <li>
        {t("booksCutover.wait.startDate")} <bdi dir="ltr">{wait.startDate}</bdi>
        {wait.waiting && days > 0 ? <> ({t("booksCutover.wait.days", { count: days })})</> : null}
      </li>
      {wait.waiting ? (
        <>
          <li>{t("booksCutover.wait.since", { at: formatDateTime(wait.since) })}</li>
          <li>{t("booksCutover.wait.waiting", { count: wait.waitingCount })}</li>
          {unsent && wait.waitingCount > 0 ? <li>{t("booksCutover.wait.olderNotSent")}</li> : null}
        </>
      ) : null}
      {older > 0 ? <li>{t("booksCutover.wait.closed", { count: older })}</li> : null}
      {wait.returnsOfOlderSalesCount > 0 ? (
        <li>{t("booksCutover.wait.returns", { count: wait.returnsOfOlderSalesCount })}</li>
      ) : null}
    </ul>
  );
}

function OldDocuments({
  wait,
  storeNames,
}: Readonly<{ wait: BooksOpeningWait; storeNames: StoreNames }>) {
  const t = useT();
  const { documentsBeforeStart: documents, documentsBeforeStartCount: total } = wait;
  if (documents.length === 0) return null;
  return (
    <>
      <h4 id="books-cutover-old-documents-title">{t("booksCutover.old.caption")}</h4>
      <p>{t("booksCutover.old.advice")}</p>
      <DataTableScroll captionId="books-cutover-old-documents-title">
        <table
          className="data-table"
          aria-labelledby="books-cutover-old-documents-title"
          data-testid="books-cutover-old-documents"
        >
          <thead>
            <tr>
              <th scope="col">{t("booksCutover.document.document")}</th>
              <th scope="col">{t("booksCutover.stores.store")}</th>
            </tr>
          </thead>
          <tbody>
            {documents.map((d) => (
              <tr
                key={`${d.doctype}|${d.name}|${d.kind}`}
                className="data-table__row data-table__row--static"
              >
                <td>
                  <bdi dir="ltr">
                    {d.doctype} {d.name}
                  </bdi>
                </td>
                <td>
                  {d.storeId ? <bdi dir="auto">{storeNames.get(d.storeId) ?? d.storeId}</bdi> : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableScroll>
      {documents.length < total ? (
        <p className="books-cutover__read">
          {t("booksCutover.recovery.listed", {
            listed: formatNumber(documents.length),
            total: formatNumber(total),
          })}
        </p>
      ) : null}
    </>
  );
}

export function WaitPanel({
  cutover,
  tenantId,
  storeNames,
  manage,
}: Readonly<{
  cutover: BooksCutover;
  tenantId: string;
  storeNames: StoreNames;
  manage: boolean;
}>) {
  const t = useT();
  const wait = waitOf(cutover);
  if (!wait) return null;
  return (
    <section
      className="books-cutover__recovery"
      aria-labelledby="books-cutover-wait-title"
      data-testid="books-cutover-wait"
    >
      <h3 id="books-cutover-wait-title" className="surface__section-title">
        {t(wait.waiting ? "booksCutover.wait.title" : "booksCutover.wait.titleOver")}
      </h3>
      <p>{t(wait.waiting ? "booksCutover.wait.body" : "booksCutover.wait.bodyOver")}</p>
      <Facts wait={wait} unsent={cutover.status === "not_started"} />
      {wait.unmet.length > 0 ? (
        <>
          <h4>{t("booksCutover.unmet.title")}</h4>
          <UnmetList codes={wait.unmet} />
        </>
      ) : null}
      {/* A failed batch has its own check, beside its next step. */}
      {manage && cutover.status === "not_started" && !recoveryOf(cutover) ? (
        <LookAction tenantId={tenantId} cutover={cutover} />
      ) : null}
      <OldDocuments wait={wait} storeNames={storeNames} />
      {/* The owner confirms these in the form. */}
      {manage ? null : (
        <GoodsOnTheWay
          transfers={wait.transfersOnTheWay}
          tenantId={tenantId}
          storeNames={storeNames}
        />
      )}
    </section>
  );
}
