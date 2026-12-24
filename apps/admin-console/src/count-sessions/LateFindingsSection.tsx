import { TableScrollRegion } from "@/components/DataTableScroll";
/**
 * RT-1425 — late event findings (G6-4, decision 835; RTV-37): a POS sale or an
 * ERP-origin voucher from before the product's last count that Backend-Core learned
 * after the submit. Before approval the server skips the affected line and records
 * no finding; after approval this is a finding with its
 * availability and overselling-risk assessment and no automatic stock movement.
 * Nothing here resolves a finding: the contract has no resolution operation, so
 * no action is offered.
 */
import { DetailPanel } from "@/components/DetailPanel";
import { ListState } from "@/components/ListState";
import { DateTime, useT } from "@/i18n";
import { LoadMore, Machine, Quantity, ReadError, StaleError } from "@/inventory/parts";
import type { PagedState } from "@/inventory/useInventory";
import type { CountLateEventFinding } from "@/lib/count-session-queries";
import { assessmentKey } from "@/stock-core/countLogic";
import { Link } from "react-router";
import { ProductLabel, StateBadge } from "./CountParts";

/** RTV-43: what is left to do about a finding. */
function NextStep({ finding }: Readonly<{ finding: CountLateEventFinding }>) {
  const t = useT();
  if (finding.settledBySessionId) {
    return (
      // The later count is a sibling of this one.
      <Link to={`../${finding.settledBySessionId}`} relative="path">
        {t("counts.late.next.settled")}
      </Link>
    );
  }
  return t(finding.compensation ? "counts.late.next.compensated" : "counts.late.next.recount");
}

function FindingsTable({
  rows,
  names,
}: Readonly<{ rows: CountLateEventFinding[]; names: ReadonlyMap<string, string> }>) {
  const t = useT();
  return (
    <TableScrollRegion>
      {(captionId) => (
        <table className="data-table data-table--strips">
          <caption id={captionId} className="data-table__caption">
            {t("counts.late.caption")}
          </caption>
          <thead>
            <tr>
              <th scope="col">{t("counts.late.col.product")}</th>
              <th scope="col">{t("counts.late.col.assessment")}</th>
              <th scope="col" className="num">
                {t("counts.late.col.quantity")}
              </th>
              <th scope="col">{t("counts.late.col.risk")}</th>
              <th scope="col">{t("counts.late.col.event")}</th>
              <th scope="col">{t("counts.late.col.detected")}</th>
              <th scope="col">{t("counts.late.col.next")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.id} className="data-table__row data-table__row--static">
                <th scope="row">
                  <ProductLabel id={f.productId} names={names} />
                </th>
                <td>{t(assessmentKey(f.assessment))}</td>
                <td className="num">
                  <Quantity value={f.quantity} />
                  {f.linkedEvent.effectId === null ? (
                    <div className="counts__note">{t("counts.late.asSold")}</div>
                  ) : null}
                </td>
                <td>
                  <span className={f.oversellRisk ? "badge badge--danger" : "badge"}>
                    {t(f.oversellRisk ? "counts.late.oversell" : "counts.late.noOversell")}
                  </span>
                </td>
                <td>
                  <Machine value={f.linkedEvent.eventType} />{" "}
                  <Machine value={f.linkedEvent.reference} />
                  <div className="counts__note">
                    <Machine value={f.linkedEvent.sourceSystem} /> <DateTime value={f.erpStamp} />
                  </div>
                </td>
                <td>
                  <DateTime value={f.detectedAt} /> <StateBadge state={f.detectedInState} />
                </td>
                <td>
                  <NextStep finding={f} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </TableScrollRegion>
  );
}

export function LateFindingsSection({
  findings,
  names,
  index,
}: Readonly<{
  findings: PagedState<CountLateEventFinding>;
  names: ReadonlyMap<string, string>;
  index: number;
}>) {
  const t = useT();
  let body: React.JSX.Element;
  if (findings.isLoading) {
    body = <ListState state="loading" label={t("counts.late.loadingNoun")} />;
  } else if (findings.error) {
    body = (
      <div className="counts__body">
        <ReadError
          error={findings.error}
          failedKey="counts.late.loadFailed"
          notFoundKey="counts.session.notFound"
          onRetry={findings.retry}
        />
      </div>
    );
  } else if (findings.rows.length === 0) {
    body = <ListState state="empty" emptyMessage={t("counts.late.empty")} />;
  } else {
    body = (
      <>
        <FindingsTable rows={findings.rows} names={names} />
        <div className="counts__body">
          <StaleError error={findings.inlineError} onRetry={findings.retry} />
        </div>
        <LoadMore
          hasMore={findings.hasMore}
          isFetching={findings.isFetchingNextPage}
          label={t("counts.late.loadMore")}
          onLoadMore={findings.loadMore}
        />
      </>
    );
  }
  return (
    <DetailPanel id="count-late" index={index} title={t("counts.late.title")}>
      <div className="counts__body">
        <p className="counts__note">{t("counts.late.sub")}</p>
      </div>
      {body}
    </DetailPanel>
  );
}
