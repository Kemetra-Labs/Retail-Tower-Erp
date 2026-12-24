/**
 * RTV-64: renders the typed `answer` of the Manager Stock Ask/Explain contract through the shared
 * answer layout. Every value is the server's as read. Tenant text (a product name, a unit) is plain
 * text isolated in `<bdi>`, never a link. A store cell is shown by its name when the page knows it.
 */
import type { FigureProps } from "@/components/ai-answer/AnswerBlocks";
import { AnswerLayout, type LayoutCopy } from "@/components/ai-answer/AnswerLayout";
import { CopyOrMachine } from "@/components/ai-answer/AnswerLists";
import { PlainFigure, type StoreAnswerProps, StoreNames } from "@/components/ai-answer/PlainFigure";
import { useT } from "@/i18n";
import type {
  ManagerStockAnswer,
  StockAnswerDecline,
  StockAnswerNotice,
  StockSourceGap,
  StockTableCell,
} from "@/lib/ai-manager-stock-queries";
import { trimQuantity } from "@/lib/quantity";
import {
  STOCK_COLUMN_COPY,
  STOCK_DECLINE_COPY,
  STOCK_GAP_COPY,
  STOCK_NOTICE_COPY,
  STOCK_OPERATION_COPY,
  STOCK_STATEMENT_COPY,
  stockCellKind,
  stockMissingKey,
  stockStateKey,
} from "./stockAskLogic";

const StockLabel = ({ name }: Readonly<{ name: string }>): React.JSX.Element => (
  <CopyOrMachine name={name} copy={STOCK_COLUMN_COPY} />
);

const StockHeading = ({ statementKey }: Readonly<{ statementKey: string }>): React.JSX.Element => (
  <p className="ams-statement__head">
    <CopyOrMachine name={statementKey} copy={STOCK_STATEMENT_COPY} />
  </p>
);

function StockFigure({
  cell,
  name,
  columns,
}: Readonly<FigureProps<StockTableCell>>): React.JSX.Element {
  const t = useT();
  if (cell.value === null) return <>{t(stockMissingKey(name, columns))}</>;
  const kind = stockCellKind(cell, name);
  if (kind === "state") return <>{t(stockStateKey(cell.label ?? ""))}</>;
  if (kind !== "quantity") return <PlainFigure kind={kind} value={cell.value} />;
  // The server's decimal text without padding zeros, or a plain day.
  return (
    <bdi dir="ltr" className="ams-num">
      {trimQuantity(String(cell.value))}
    </bdi>
  );
}

const LAYOUT_COPY = {
  notices: STOCK_NOTICE_COPY,
  noticesLabel: "aiManagerStock.notices.label",
  declines: STOCK_DECLINE_COPY,
  declinesLabel: "aiManagerStock.declines.label",
  gaps: STOCK_GAP_COPY,
  gapsLabel: "aiManagerStock.gaps.label",
  blocks: {
    citeOpen: "aiManagerStock.cite.open",
    tableRegion: "aiManagerStock.table.region",
    tableCaption: "aiManagerStock.table.caption",
    seeSource: "aiManagerStock.figure.seeSource",
  },
  sources: {
    title: "aiManagerStock.sources.title",
    asOf: "aiManagerStock.source.asOf",
    noAsOf: "aiManagerStock.source.noAsOf",
    operations: STOCK_OPERATION_COPY,
  },
} as const satisfies LayoutCopy<StockAnswerNotice, StockAnswerDecline, StockSourceGap>;

export function StockAnswerView({
  answer,
  storeNames,
}: StoreAnswerProps<ManagerStockAnswer>): React.JSX.Element {
  const t = useT();
  return (
    <StoreNames.Provider value={storeNames}>
      <AnswerLayout
        answer={answer}
        copy={LAYOUT_COPY}
        Figure={StockFigure}
        Label={StockLabel}
        Heading={StockHeading}
        extraOf={(s) => (s.complete ? null : <>{t("aiManagerStock.source.partial")}</>)}
      />
    </StoreNames.Provider>
  );
}
