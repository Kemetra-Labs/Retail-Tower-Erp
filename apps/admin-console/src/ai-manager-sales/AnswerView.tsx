/**
 * RT-1541: renders the strictly typed `answer` of the Manager Sales Ask/Explain contract
 * (RT-1526 §5, U-3 .. U-5b).
 *
 * The first line restates scope and period (X-2). Statements and tables are rendered from typed
 * slots and cells: every figure is the server's value, formatted for locale and currency only
 * (never summed, converted or rounded), with a citation chip into the read-only source list
 * (X-4). Untrusted text (a store name, a label) is rendered as text in `<bdi>`, never as markup.
 * No chart, no colour for direction, no count-up.
 */
import {
  AnswerBlocks,
  type AnswerBlocksCopy,
  type FigureProps,
} from "@/components/ai-answer/AnswerBlocks";
import { useCitationFocus } from "@/components/ai-answer/AskParts";
import { DateTime, Money, formatNumber, useT } from "@/i18n";
import type { MessageKey } from "@/i18n";
import type { ManagerSalesAnswer, TableCell } from "@/lib/ai-manager-sales-queries";
import { BusinessDate, BusinessDateRange } from "@/sales/SaleParts";
import {
  COLUMN_COPY,
  GAP_COPY,
  NOTICE_COPY,
  OPERATION_COPY,
  type StoreOption,
  cellKind,
  citationNumbers,
  earliestAsOf,
  orderedNotices,
  plainName,
} from "./managerSalesLogic";

interface AnswerContextProps {
  answer: ManagerSalesAnswer;
  stores: readonly StoreOption[];
}

/** A column or slot name: catalogue copy when known, else machine text (never hidden). */
function Label({ name }: Readonly<{ name: string }>): React.JSX.Element {
  const t = useT();
  const key = COLUMN_COPY[name];
  return key ? <>{t(key)}</> : <bdi dir="ltr">{plainName(name)}</bdi>;
}

function Figure({ cell }: Readonly<{ cell: TableCell }>): React.JSX.Element {
  const t = useT();
  switch (cellKind(cell)) {
    case "count":
      return <span className="ams-num">{formatNumber(cell.value as number, t.locale)}</span>;
    case "money":
      return <Money value={cell.value as string} currency={cell.currency} className="ams-num" />;
    case "ratio":
      // A ratio is shown exactly as the server served it (four digits), never as a computed percent.
      return (
        <bdi dir="ltr" className="ams-num">
          {cell.value as string}
        </bdi>
      );
    case "date":
      return <BusinessDate value={cell.value as string} />;
    default:
      return <bdi>{plainName(String(cell.value))}</bdi>;
  }
}

const BLOCKS_COPY: AnswerBlocksCopy = {
  citeOpen: "aiManagerSales.cite.open",
  tableRegion: "aiManagerSales.table.region",
  tableCaption: "aiManagerSales.table.caption",
  seeSource: "aiManagerSales.figure.seeSource",
};

function SalesFigure({ cell }: Readonly<FigureProps<TableCell>>): React.JSX.Element {
  return <Figure cell={cell} />;
}

/** U-3: scope, period, "as of" and the received-only marker; the first line of every answer. */
function ContextLine({ answer, stores }: Readonly<AnswerContextProps>): React.JSX.Element {
  const t = useT();
  const names = new Map(stores.map((s) => [s.id, s.name]));
  const refs = answer.scope.storeRefs;
  const single = answer.scope.mode === "store" && refs.length === 1;
  const scope = single ? (
    <bdi>{plainName(names.get(refs[0]) ?? refs[0])}</bdi>
  ) : answer.scope.mode === "all_in_scope" ? (
    t("aiManagerSales.ctx.scopeAll")
  ) : (
    t("aiManagerSales.ctx.scopeStores", { count: refs.length })
  );
  const asOf = earliestAsOf(answer.sources);
  const zones = new Set(refs.map((id) => stores.find((s) => s.id === id)?.timezone ?? "UTC"));
  const zone = zones.size === 1 ? [...zones][0] : undefined;
  return (
    <p className="ams-context">
      {t.rich(single ? "aiManagerSales.ctx.line.store" : "aiManagerSales.ctx.line.stores", {
        scope,
        period: <BusinessDateRange from={answer.period.from} to={answer.period.to} />,
        asOf: asOf ? <DateTime value={asOf} timeZone={zone} /> : "—",
      })}
    </p>
  );
}

function Notices({ answer }: Readonly<{ answer: ManagerSalesAnswer }>): React.JSX.Element {
  const t = useT();
  const asOf = earliestAsOf(answer.sources);
  const time = asOf ? <DateTime value={asOf} /> : "—";
  return (
    <ul className="ams-notices" aria-label={t("aiManagerSales.notices.label")}>
      {orderedNotices(answer.notices).map((notice) => (
        <li key={notice}>
          {notice === "parameters_from_controls_only"
            ? t.rich(NOTICE_COPY[notice], {
                scope: t("aiManagerSales.ctx.scopeAnswer", {
                  count: answer.scope.storeRefs.length,
                }),
                period: <BusinessDateRange from={answer.period.from} to={answer.period.to} />,
              })
            : notice === "day_in_progress"
              ? t.rich(NOTICE_COPY[notice], { time })
              : t(NOTICE_COPY[notice])}
        </li>
      ))}
    </ul>
  );
}

/** Declines inside a successful answer: the figures stay, with their notices (§4.2). */
function Declines({ answer }: Readonly<{ answer: ManagerSalesAnswer }>): React.JSX.Element | null {
  const t = useT();
  if (answer.declined.length === 0) return null;
  const reasonKey: MessageKey = answer.notices.includes("day_in_progress")
    ? "aiManagerSales.reason.dayInProgress"
    : "aiManagerSales.reason.receivedOnly";
  return (
    <ul className="ams-declines" aria-label={t("aiManagerSales.declines.label")}>
      {answer.declined.map((decline) => (
        <li key={decline}>
          {decline === "causal_not_supported"
            ? t("aiManagerSales.decline.causal")
            : t("aiManagerSales.decline.conclusive", { reason: t(reasonKey) })}
        </li>
      ))}
    </ul>
  );
}

function Sources({
  answer,
  detailsRef,
  focusRef,
}: Readonly<{
  answer: ManagerSalesAnswer;
  detailsRef: React.RefObject<HTMLDetailsElement | null>;
  focusRef: React.RefObject<Map<number, HTMLLIElement>>;
}>): React.JSX.Element {
  const t = useT();
  return (
    <details className="ams-sources" ref={detailsRef}>
      <summary>{t("aiManagerSales.sources.title")}</summary>
      <ul className="ams-sources__reads">
        {answer.sources.map((source) => (
          <li key={source.operationId}>
            {t(OPERATION_COPY[source.operationId])} · <bdi dir="ltr">{source.operationId}</bdi> ·{" "}
            {t.rich("metrics.context.asOf", { asOf: <DateTime value={source.asOf} /> })}
          </li>
        ))}
      </ul>
      <ol className="ams-sources__list">
        {answer.citations.map((citation, i) => (
          <li
            key={citation.ref}
            tabIndex={-1}
            ref={(el) => {
              if (el) focusRef.current.set(i + 1, el);
              else focusRef.current.delete(i + 1);
            }}
          >
            <bdi dir="ltr">{citation.operationId}</bdi> · <bdi dir="ltr">{citation.fieldPath}</bdi>
          </li>
        ))}
      </ol>
    </details>
  );
}

export function AnswerView({ answer, stores }: Readonly<AnswerContextProps>): React.JSX.Element {
  const t = useT();
  const numbers = citationNumbers(answer.citations);
  const { detailsRef, entries, open } = useCitationFocus();
  return (
    <div className="ams-answer">
      <ContextLine answer={answer} stores={stores} />
      <Notices answer={answer} />
      <Declines answer={answer} />
      <AnswerBlocks
        blocks={answer.blocks}
        numbers={numbers}
        onOpen={open}
        copy={BLOCKS_COPY}
        Figure={SalesFigure}
        Label={Label}
      />
      {answer.gaps.length > 0 ? (
        <ul className="ams-gaps" aria-label={t("aiManagerSales.gaps.label")}>
          {answer.gaps.map((gap) => (
            <li key={gap}>{t(GAP_COPY[gap])}</li>
          ))}
        </ul>
      ) : null}
      <Sources answer={answer} detailsRef={detailsRef} focusRef={entries} />
    </div>
  );
}
