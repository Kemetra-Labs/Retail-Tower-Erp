/**
 * RTV-91: the lines of a corrected opening that no longer match what ERPNext
 * already holds (`409 opening_posted_part_changed`), as the server listed them.
 */
import { DataTableScroll } from "@/components/DataTableScroll";
import { formatNumber, useT } from "@/i18n";
import type { OpeningPostedPartDetails } from "@/lib/books-cutover-queries";

type Figures = OpeningPostedPartDetails["changedLines"][number]["posted"];

function LineFigures({ figures }: Readonly<{ figures: Figures }>) {
  return (
    <bdi dir="ltr">
      {figures.quantity} {figures.unit} × {figures.unitCost}
    </bdi>
  );
}

export function ChangedLines({
  details,
  storeNames,
}: Readonly<{ details: OpeningPostedPartDetails; storeNames: ReadonlyMap<string, string> }>) {
  const t = useT();
  const { changedLines: lines, changedLineCount: total } = details;
  return (
    <div className="books-cutover__changed" data-testid="books-cutover-changed-lines">
      <p>
        {t("booksCutover.changed.header")}{" "}
        <bdi dir="ltr">
          {details.cutoverDate} · {details.currencyCode}
        </bdi>
      </p>
      {lines.length > 0 ? (
        <>
          <h4 id="books-cutover-changed-title">{t("booksCutover.changed.caption")}</h4>
          <DataTableScroll captionId="books-cutover-changed-title">
            <table className="data-table" aria-labelledby="books-cutover-changed-title">
              <thead>
                <tr>
                  <th scope="col">{t("booksCutover.stores.store")}</th>
                  <th scope="col">{t("booksCutover.changed.item")}</th>
                  <th scope="col">{t("booksCutover.changed.posted")}</th>
                  <th scope="col">{t("booksCutover.changed.sent")}</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr
                    className="data-table__row data-table__row--static"
                    key={`${l.storeId}|${l.warehouseRef}|${l.erpnextItemRef}`}
                  >
                    <td>
                      <bdi dir="auto">{storeNames.get(l.storeId) ?? l.storeId}</bdi>
                    </td>
                    <td>
                      <bdi dir="ltr">{l.erpnextItemRef}</bdi>
                    </td>
                    <td>
                      <LineFigures figures={l.posted} />
                    </td>
                    <td>
                      {l.sent ? (
                        <LineFigures figures={l.sent} />
                      ) : (
                        t("booksCutover.changed.missing")
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataTableScroll>
        </>
      ) : null}
      {lines.length < total ? (
        <p className="books-cutover__read">
          {t("booksCutover.recovery.listed", {
            listed: formatNumber(lines.length),
            total: formatNumber(total),
          })}
        </p>
      ) : null}
    </div>
  );
}
