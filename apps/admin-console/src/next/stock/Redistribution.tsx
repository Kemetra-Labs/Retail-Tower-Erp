import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, type MessageKey, useT } from "@/i18n";
import type {
  RedistributionNothingToMove,
  RedistributionProposal,
  RedistributionProposalSummary,
} from "@/lib/redistribution-queries";
import type { RedistributionOutcome } from "@/lib/redistributionOutcomes";
import {
  type RedistributionListValue,
  useRedistributionList,
  useRedistributionWrites,
} from "@/lib/useRedistribution";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ScrollRegion } from "../table";
import { dateTimeLabel, fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import { Button, Note } from "../ui";
import { ProposalOutcome, ProposalReadError, ProposalStatePill } from "./RedistributionParts";
import type { StockCopy } from "./copy";
import { Mono } from "./countParts";
import { LoadMore, Loading } from "./parts";
import { redistributionPath } from "./redistributionPaths";
import "./transfers.css";

/**
 * RT-1758 (W5) Stock > Redistribution in VNext, on the classic RT-1601 reads and commands: the
 * tenant's proposals newest first (keyset paged; a failed later page keeps the rows) and "Compute a
 * new proposal", keyed as classic (an unclear answer resends the same key). A compute that finds
 * something opens the new proposal; one that finds nothing says so. The page shows only for owner
 * and tenant_admin with all-store access; the API's non-disclosing 404 reads "not available".
 */

const LIST_H = "d-redistribution-list-h";

type ComputeAnswer = RedistributionProposal | RedistributionNothingToMove;

function nothingKey(data: RedistributionNothingToMove): MessageKey {
  return data.supersededProposalId === null
    ? "redistribution.compute.nothing"
    : "redistribution.compute.nothingReplaced";
}

/** The compute command, held by the page: one at a time, and an unclear answer keeps its key. */
function useCompute(tenantId: string | null) {
  const navigate = useNavigate();
  const writes = useRedistributionWrites(tenantId);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<RedistributionOutcome<ComputeAnswer> | null>(null);
  const compute = async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setOutcome(null);
    try {
      const answer = await writes.compute();
      if (answer.kind === "ok" && "id" in answer.data) {
        navigate(redistributionPath(answer.data.id));
        return;
      }
      setOutcome(answer);
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, outcome, compute };
}

function Row({ row, locale }: Readonly<{ row: RedistributionProposalSummary; locale: Locale }>) {
  return (
    <tr>
      <th scope="row">
        <Link className="d-count-rowlink" to={redistributionPath(row.id)}>
          <span className="d-tnum">{dateTimeLabel(row.createdAt, locale)}</span>
        </Link>
      </th>
      <td>
        <ProposalStatePill state={row.state} />
      </td>
      <td className="r">
        <Mono value={`${row.objective.deficitBefore} → ${row.objective.deficitAfter}`} />
      </td>
      <td className="r">
        <span className="d-num">{fmtInt(row.objective.lines)}</span>
      </td>
      <td className="r d-hide-sm">
        <span className="d-num">{fmtInt(row.excludedStoreCount)}</span>
      </td>
      <td className="r d-hide-sm">
        <span className="d-num">{fmtInt(row.warningCount)}</span>
      </td>
    </tr>
  );
}

function Table({
  rows,
  locale,
}: Readonly<{ rows: readonly RedistributionProposalSummary[]; locale: Locale }>) {
  const t = useT();
  return (
    <ScrollRegion caption={t("redistribution.list.caption")}>
      <table className="d-table">
        <caption className="d-sr">{t("redistribution.list.caption")}</caption>
        <thead>
          <tr>
            <th>{t("redistribution.list.col.created")}</th>
            <th>{t("redistribution.list.col.state")}</th>
            <th className="r">{t("redistribution.list.col.objective")}</th>
            <th className="r">{t("redistribution.objective.lines")}</th>
            <th className="r d-hide-sm">{t("redistribution.list.col.excluded")}</th>
            <th className="r d-hide-sm">{t("redistribution.list.col.warnings")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={row.id} row={row} locale={locale} />
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function ListBody({
  s,
  list,
  locale,
}: Readonly<{ s: StockCopy; list: RedistributionListValue; locale: Locale }>) {
  const t = useT();
  if (list.isLoading) return <Loading c={s} height={160} />;
  if (list.error && list.rows.length === 0) {
    return (
      <div className="d-stock-pad">
        <ProposalReadError error={list.error} retry={list.retry} retryLabel={s.retry} />
      </div>
    );
  }
  if (list.rows.length === 0) {
    return (
      <div className="d-empty">
        <h3>{t("redistribution.list.empty")}</h3>
        <p>{t("redistribution.list.emptyHint")}</p>
      </div>
    );
  }
  return (
    <>
      <Table rows={list.rows} locale={locale} />
      {list.error ? (
        <div className="d-stock-pad">
          <ProposalReadError error={list.error} retry={list.retry} retryLabel={s.retry} />
        </div>
      ) : null}
      <LoadMore c={s} list={list} label={t("redistribution.list.more")} />
    </>
  );
}

function ComputeNote({
  outcome,
}: Readonly<{ outcome: RedistributionOutcome<ComputeAnswer> | null }>) {
  const t = useT();
  if (outcome?.kind !== "ok" || "id" in outcome.data) return <ProposalOutcome outcome={outcome} />;
  return <Note>{t(nothingKey(outcome.data))}</Note>;
}

export function Redistribution({
  s,
  locale,
}: Readonly<{ s: StockCopy; locale: Locale }>): React.JSX.Element {
  const t = useT();
  const { tenantId } = useOverviewSession();
  const list = useRedistributionList(tenantId, undefined, true);
  const action = useCompute(tenantId);
  const off = list.error?.kind === "notAvailable";
  return (
    <>
      <div className="d-count-head">
        <h2 className="d-count-title">{t("redistribution.title")}</h2>
        {off ? null : (
          <Button
            id="d-redistribution-compute"
            variant="primary"
            aria-busy={action.busy || undefined}
            disabled={action.busy}
            onClick={() => void action.compute()}
          >
            {t("redistribution.compute.action")}
          </Button>
        )}
      </div>
      <p className="d-muted d-count-notes">{t("redistribution.note.advice")}</p>
      <ComputeNote outcome={action.outcome} />
      <Panel id={LIST_H} title={t("redistribution.list.caption")}>
        <ListBody s={s} list={list} locale={locale} />
      </Panel>
    </>
  );
}
