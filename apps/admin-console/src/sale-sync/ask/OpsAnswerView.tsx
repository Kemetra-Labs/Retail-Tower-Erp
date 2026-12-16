/**
 * RT-1850: renders the typed `answer` of the Manager Ops (sync doctor) Ask/Explain contract.
 *
 * Every value is the server's as read: a count or an age as the integer returned, money exactly as
 * received with its currency, left to right (never summed, rounded or converted), a state through its
 * label's copy, a missing value as Unknown, never zero, and never "not posted". An untrusted
 * identifier (an external id, an ERP document ref) is fenced: plain text, isolated in `<bdi>`, never
 * a link. Each cell carries a citation chip into the read-only source list. Nothing here offers a
 * retry, a repair or any other write.
 */
import type { FigureProps } from "@/components/ai-answer/AnswerBlocks";
import { AnswerLayout, type LayoutCopy } from "@/components/ai-answer/AnswerLayout";
import { CopyOrMachine } from "@/components/ai-answer/AnswerLists";
import { plainName } from "@/components/ai-answer/answerRefs";
import { DateTime, formatNumber, useT } from "@/i18n";
import type {
  ManagerOpsAnswer,
  OpsAnswerDecline,
  OpsAnswerNotice,
  OpsDiagnosis,
  OpsSourceGap,
  OpsTableCell,
} from "@/lib/ai-manager-ops-queries";
import {
  OPS_AS_OF_KIND_COPY,
  OPS_BOUNDARY_COPY,
  OPS_COLUMN_COPY,
  OPS_COMPLETENESS_COPY,
  OPS_DECLINE_COPY,
  OPS_ERP_STATE_COPY,
  OPS_GAP_COPY,
  OPS_NOTICE_COPY,
  OPS_OPERATION_COPY,
  OPS_STATEMENT_COPY,
  OPS_STATE_COPY,
  OPS_SYNC_STATE_COPY,
  opsCellKind,
} from "./opsAskLogic";

function OpsLabel({ name }: Readonly<{ name: string }>): React.JSX.Element {
  return <CopyOrMachine name={name} copy={OPS_COLUMN_COPY} />;
}

function OpsHeading({ statementKey }: Readonly<{ statementKey: string }>): React.JSX.Element {
  return (
    <p className="ams-statement__head">
      <CopyOrMachine name={statementKey} copy={OPS_STATEMENT_COPY} />
    </p>
  );
}

function OpsFigure({ cell, name }: Readonly<FigureProps<OpsTableCell>>): React.JSX.Element {
  const t = useT();
  const text = String(cell.value);
  switch (opsCellKind(cell, name)) {
    case "state":
      return <CopyOrMachine name={cell.label ?? ""} copy={OPS_STATE_COPY} />;
    case "unknown":
      return <>{t("aiManagerOps.figure.unknown")}</>;
    case "code":
      return <CopyOrMachine name={text} copy={OPS_AS_OF_KIND_COPY} />;
    case "count":
      return <span className="ams-num">{formatNumber(cell.value as number, t.locale)}</span>;
    case "instant":
      return <DateTime value={text} />;
    case "money":
      // Exactly as received, left to right, with its own currency: nothing is moved or rounded.
      return (
        <bdi dir="ltr" className="ams-num">
          {`${text} ${plainName(cell.currency ?? "")}`}
        </bdi>
      );
    case "untrusted":
      return (
        <bdi dir="ltr" className="ams-untrusted">
          {plainName(text)}
        </bdi>
      );
    default:
      return <bdi>{plainName(text)}</bdi>;
  }
}

function DiagnosisList({ diagnosis }: Readonly<{ diagnosis: OpsDiagnosis }>): React.JSX.Element {
  const t = useT();
  return (
    <div className="ams-diagnosis">
      <h3 className="ams-legend">{t("aiManagerOps.diag.title")}</h3>
      <dl className="ams-statement">
        <div className="ams-statement__row">
          <dt>{t("aiManagerOps.diag.syncState")}</dt>
          <dd>{t(OPS_SYNC_STATE_COPY[diagnosis.syncState])}</dd>
        </div>
        <div className="ams-statement__row">
          <dt>{t("aiManagerOps.diag.erpState")}</dt>
          <dd>{t(OPS_ERP_STATE_COPY[diagnosis.erpPostingState])}</dd>
        </div>
        <div className="ams-statement__row">
          <dt>{t("aiManagerOps.diag.boundary")}</dt>
          <dd>{t(OPS_BOUNDARY_COPY[diagnosis.firstFailingBoundary])}</dd>
        </div>
        <div className="ams-statement__row">
          <dt>{t("aiManagerOps.diag.rule")}</dt>
          <dd>
            <bdi dir="ltr">{diagnosis.rule}</bdi>
          </dd>
        </div>
      </dl>
    </div>
  );
}

const LAYOUT_COPY = {
  notices: OPS_NOTICE_COPY,
  noticesLabel: "aiManagerOps.notices.label",
  declines: OPS_DECLINE_COPY,
  declinesLabel: "aiManagerOps.declines.label",
  gaps: OPS_GAP_COPY,
  gapsLabel: "aiManagerOps.gaps.label",
  blocks: {
    citeOpen: "aiManagerOps.cite.open",
    tableRegion: "aiManagerOps.table.region",
    tableCaption: "aiManagerOps.table.caption",
    seeSource: "aiManagerOps.figure.seeSource",
  },
  sources: {
    title: "aiManagerOps.sources.title",
    asOf: "aiManagerOps.source.asOf",
    noAsOf: "aiManagerOps.source.noAsOf",
    operations: OPS_OPERATION_COPY,
  },
} as const satisfies LayoutCopy<OpsAnswerNotice, OpsAnswerDecline, OpsSourceGap>;

export function OpsAnswerView({
  answer,
}: Readonly<{ answer: ManagerOpsAnswer }>): React.JSX.Element {
  const t = useT();
  return (
    <AnswerLayout
      answer={answer}
      copy={LAYOUT_COPY}
      Figure={OpsFigure}
      Label={OpsLabel}
      Heading={OpsHeading}
      beforeBlocks={answer.diagnosis ? <DiagnosisList diagnosis={answer.diagnosis} /> : null}
      extraOf={(s) => t(OPS_COMPLETENESS_COPY[s.completeness])}
    />
  );
}
