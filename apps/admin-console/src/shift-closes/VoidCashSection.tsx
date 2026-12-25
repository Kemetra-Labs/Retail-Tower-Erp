/**
 * RTV-101: the cash handed back for voided sales in one close, line by line. The
 * amounts, reasons and people are the till's statement; the last column is what
 * the server finds about the line now, so it can change after a late sale. A till
 * too old to report it reads "unknown", never "none". Read-only.
 */
import { DataTableScroll, useCaptionId } from "@/components/DataTableScroll";
import { DetailPanel, PanelBody } from "@/components/DetailPanel";
import { DateTime, Money, useT } from "@/i18n";
import type { ShiftCloseDetail, ShiftVoidCashLine } from "@/lib/shift-close-queries";
import { PersonRef } from "@/people/PersonRef";
import { Link } from "react-router";
import { voidCashState, voidFindingKeys, voidKindKey, voidReasonKey } from "./voidCashLogic";

/** The mark on a close with void cash to check. Words carry it; the colour only reinforces. */
export function VoidCashMark({
  close,
}: Readonly<{ close: { voidCashToCheck?: boolean } }>): React.JSX.Element | null {
  const t = useT();
  if (close.voidCashToCheck !== true) return null;
  return <span className="badge badge--warning">{t("shift.voidCash.toCheck")}</span>;
}

/** The sale, linked when the server holds it; else the id the till sent, a void's id named as one. */
function SaleCell({ line }: Readonly<{ line: ShiftVoidCashLine }>): React.JSX.Element {
  const t = useT();
  const saleId = line.saleExternalId ?? line.saleId;
  if (saleId === null) {
    return <>{t.rich("shift.voidCash.voidId", { id: <bdi dir="ltr">{line.voidRef}</bdi> })}</>;
  }
  const id = <bdi dir="ltr">{saleId}</bdi>;
  if (!line.saleId) return id;
  return (
    <Link to={`/sales/${line.saleId}`} className="shift-sale-link">
      {id}
    </Link>
  );
}

function Person({ userId }: Readonly<{ userId: string | null }>): React.JSX.Element | null {
  return userId ? <PersonRef userId={userId} /> : null;
}

function LineRow({
  line,
  currency,
  timeZone,
}: Readonly<{
  line: ShiftVoidCashLine;
  currency: string;
  timeZone?: string;
}>): React.JSX.Element {
  const t = useT();
  return (
    <tr className="data-table__row data-table__row--static">
      <td>{t(voidKindKey(line.kind))}</td>
      <td className="data-table__cell--mono">
        <SaleCell line={line} />
      </td>
      <td className="data-table__cell--num">
        <Money value={line.amount} currency={currency} />
      </td>
      <td>{line.reason ? t(voidReasonKey(line.reason)) : null}</td>
      <td>{line.paidAt ? <DateTime value={line.paidAt} timeZone={timeZone} /> : null}</td>
      <td className="data-table__cell--mono">
        <Person userId={line.approvedByUserId} />
      </td>
      <td className="data-table__cell--mono">
        <Person userId={line.requestedByUserId} />
      </td>
      <td>
        <ul className="shift-findings">
          {voidFindingKeys(line).map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
      </td>
    </tr>
  );
}

function LinesTable({
  lines,
  currency,
  timeZone,
}: Readonly<{
  lines: readonly ShiftVoidCashLine[];
  currency: string;
  timeZone?: string;
}>): React.JSX.Element {
  const t = useT();
  const captionId = useCaptionId();
  return (
    <DataTableScroll captionId={captionId}>
      <table className="data-table data-table--strips">
        <caption id={captionId} className="data-table__caption">
          {t("shift.voidCash.caption")}
        </caption>
        <thead>
          <tr>
            <th scope="col">{t("shift.voidCash.col.kind")}</th>
            <th scope="col">{t("shift.voidCash.col.sale")}</th>
            <th scope="col" className="data-table__cell--num">
              {t("shift.voidCash.col.amount")}
            </th>
            <th scope="col">{t("shift.voidCash.col.reason")}</th>
            <th scope="col">{t("shift.voidCash.col.paidAt")}</th>
            <th scope="col">{t("shift.voidCash.col.approvedBy")}</th>
            <th scope="col">{t("shift.voidCash.col.requestedBy")}</th>
            <th scope="col">{t("shift.voidCash.col.findings")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, position) => (
            // The lines are append-only and have no id of their own: their order is their identity.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <LineRow key={position} line={line} currency={currency} timeZone={timeZone} />
          ))}
        </tbody>
      </table>
    </DataTableScroll>
  );
}

export function VoidCashSection({
  detail,
  index,
  timeZone,
}: Readonly<{
  detail: ShiftCloseDetail;
  index: number;
  timeZone?: string;
}>): React.JSX.Element {
  const t = useT();
  const state = voidCashState(detail);
  return (
    <DetailPanel id="shift-void-cash" title={t("shift.voidCash.title")} index={index}>
      {state === "lines" ? (
        <LinesTable
          lines={detail.voidCashLines ?? []}
          currency={detail.currencyCode}
          timeZone={timeZone}
        />
      ) : (
        <PanelBody>
          <p className="content__sub">
            {t(state === "none" ? "shift.voidCash.none" : "shift.voidCash.unknown")}
          </p>
        </PanelBody>
      )}
    </DetailPanel>
  );
}
