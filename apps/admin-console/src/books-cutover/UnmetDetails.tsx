/**
 * RTV-92: everything that stopped a submit (`409 opening_preconditions_unmet`),
 * as the server listed it: each condition with its way out, the days without a
 * fiscal year, and the goods on the way the opening stock holds too little of.
 */
import { DataTableScroll } from "@/components/DataTableScroll";
import { useT } from "@/i18n";
import type { OpeningPreconditionDetails } from "@/lib/books-cutover-queries";
import { useProductNames } from "@/lib/useProductNames";
import type { StoreNames } from "./GoodsOnTheWay";
import { unmetKey } from "./openingWait";

export function UnmetList({ codes }: Readonly<{ codes: readonly string[] }>) {
  const t = useT();
  return (
    <ul className="books-cutover__facts" data-testid="books-cutover-unmet">
      {codes.map((code) => (
        <li key={code}>{t(unmetKey(code))}</li>
      ))}
    </ul>
  );
}

function ShortStock({
  lines,
  tenantId,
  storeNames,
}: Readonly<{
  lines: OpeningPreconditionDetails["shortStock"];
  tenantId: string;
  storeNames: StoreNames;
}>) {
  const t = useT();
  const { nameOf } = useProductNames(tenantId, [...new Set(lines.map((l) => l.productId))], {});
  if (lines.length === 0) return null;
  return (
    <>
      <h4 id="books-cutover-short-title">{t("booksCutover.short.caption")}</h4>
      <DataTableScroll captionId="books-cutover-short-title">
        <table
          className="data-table"
          aria-labelledby="books-cutover-short-title"
          data-testid="books-cutover-short"
        >
          <thead>
            <tr>
              <th scope="col">{t("booksCutover.stores.store")}</th>
              <th scope="col">{t("booksCutover.short.product")}</th>
              <th scope="col">{t("booksCutover.short.onTheWay")}</th>
              <th scope="col">{t("booksCutover.short.opening")}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr
                className="data-table__row data-table__row--static"
                key={`${l.storeId}|${l.productId}`}
              >
                <td>
                  <bdi dir="auto">{storeNames.get(l.storeId) ?? l.storeId}</bdi>
                </td>
                <td>
                  <bdi dir="auto">{nameOf(l.productId) ?? l.productId}</bdi>
                </td>
                <td>
                  <bdi dir="ltr">{l.onTheWay}</bdi>
                </td>
                <td>
                  <bdi dir="ltr">{l.opening}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableScroll>
    </>
  );
}

export function UnmetDetails({
  details,
  tenantId,
  storeNames,
}: Readonly<{
  details: OpeningPreconditionDetails;
  tenantId: string;
  storeNames: StoreNames;
}>) {
  const t = useT();
  return (
    <div className="books-cutover__changed" data-testid="books-cutover-unmet-details">
      <UnmetList codes={details.unmet} />
      {details.fiscalYearMissingDays.length > 0 ? (
        <p>
          {t("booksCutover.unmet.days")}{" "}
          <bdi dir="ltr">{details.fiscalYearMissingDays.join(", ")}</bdi>
        </p>
      ) : null}
      <ShortStock lines={details.shortStock} tenantId={tenantId} storeNames={storeNames} />
    </div>
  );
}
