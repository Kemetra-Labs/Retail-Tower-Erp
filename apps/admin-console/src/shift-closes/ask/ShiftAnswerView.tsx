/**
 * RT-1849: renders the typed `answer` of the Manager Shift & Cash Ask/Explain contract.
 *
 * Every figure is the server's value as recorded: an amount is shown left to right exactly as
 * received (never summed, rounded or re-signed), a state through its label's copy, a missing value
 * as Unknown, never zero. Each cell carries a citation chip into the read-only source list. A store
 * is shown by its name from the caller's own store list; untrusted text is rendered as text in
 * `<bdi>`. Signals are never presented as proof of anyone's misconduct, and nobody is named.
 */
import type { FigureProps } from "@/components/ai-answer/AnswerBlocks";
import { AnswerLayout, type LayoutCopy } from "@/components/ai-answer/AnswerLayout";
import { CopyOrMachine } from "@/components/ai-answer/AnswerLists";
import { plainName } from "@/components/ai-answer/answerRefs";
import { DateTime, formatNumber, useT } from "@/i18n";
import type {
  ManagerShiftAnswer,
  ShiftAnswerDecline,
  ShiftAnswerNotice,
  ShiftSourceGap,
  ShiftTableCell,
} from "@/lib/ai-manager-shift-queries";
import { createContext, useContext } from "react";
import {
  SHIFT_COLUMN_COPY,
  SHIFT_DECLINE_COPY,
  SHIFT_GAP_COPY,
  SHIFT_NOTICE_COPY,
  SHIFT_OPERATION_COPY,
  STATEMENT_COPY,
  STATE_COPY,
  type StoreOption,
  shiftCellKind,
} from "./shiftAskLogic";

/**
 * The caller's stores by id, for the `store` column (the server sends ids only) and for each
 * instant's time zone (the store's own local time, as the shift closes list shows it). On a
 * close's page `pageStoreId` is that close's store.
 */
interface StoreLookup {
  byId: ReadonlyMap<string, StoreOption>;
  pageStoreId: string | null;
}
const StoreNames = createContext<StoreLookup>({ byId: new Map(), pageStoreId: null });

function zoneOf(
  lookup: StoreLookup,
  row: readonly ShiftTableCell[] | undefined,
  columns: readonly string[] | undefined,
): string | undefined {
  const at = columns?.indexOf("store") ?? -1;
  const fromRow = at >= 0 ? row?.[at]?.value : null;
  const storeId = typeof fromRow === "string" ? fromRow : lookup.pageStoreId;
  return (storeId ? lookup.byId.get(storeId)?.timezone : null) ?? undefined;
}

function ShiftLabel({ name }: Readonly<{ name: string }>): React.JSX.Element {
  return <CopyOrMachine name={name} copy={SHIFT_COLUMN_COPY} />;
}

function ShiftHeading({ statementKey }: Readonly<{ statementKey: string }>): React.JSX.Element {
  return (
    <p className="ams-statement__head">
      <CopyOrMachine name={statementKey} copy={STATEMENT_COPY} />
    </p>
  );
}

function ShiftFigure({
  cell,
  name,
  row,
  columns,
}: Readonly<FigureProps<ShiftTableCell>>): React.JSX.Element {
  const t = useT();
  const lookup = useContext(StoreNames);
  const text = String(cell.value);
  switch (shiftCellKind(cell, name)) {
    case "state": {
      const key = STATE_COPY[cell.label ?? ""];
      return key ? <>{t(key)}</> : <bdi dir="ltr">{plainName(cell.label ?? "")}</bdi>;
    }
    case "unknown":
      return <>{t("aiManagerShift.figure.unknown")}</>;
    case "count":
      return <span className="ams-num">{formatNumber(cell.value as number, t.locale)}</span>;
    case "store":
      return <bdi>{plainName(lookup.byId.get(text)?.name ?? text)}</bdi>;
    case "instant":
      return <DateTime value={text} timeZone={zoneOf(lookup, row, columns)} />;
    case "amount":
    case "date":
      // Shown exactly as recorded, left to right: no sign is moved, nothing is rounded.
      return (
        <bdi dir="ltr" className="ams-num">
          {text}
        </bdi>
      );
    default:
      return <bdi>{plainName(text)}</bdi>;
  }
}

const LAYOUT_COPY = {
  notices: SHIFT_NOTICE_COPY,
  noticesLabel: "aiManagerShift.notices.label",
  declines: SHIFT_DECLINE_COPY,
  declinesLabel: "aiManagerShift.declines.label",
  gaps: SHIFT_GAP_COPY,
  gapsLabel: "aiManagerShift.gaps.label",
  blocks: {
    citeOpen: "aiManagerShift.cite.open",
    tableRegion: "aiManagerShift.table.region",
    tableCaption: "aiManagerShift.table.caption",
    seeSource: "aiManagerShift.figure.seeSource",
  },
  sources: {
    title: "aiManagerShift.sources.title",
    asOf: "aiManagerShift.source.asOf",
    noAsOf: "aiManagerShift.source.noAsOf",
    operations: SHIFT_OPERATION_COPY,
  },
} as const satisfies LayoutCopy<ShiftAnswerNotice, ShiftAnswerDecline, ShiftSourceGap>;

export function ShiftAnswerView({
  answer,
  stores,
  pageStoreId = null,
}: Readonly<{
  answer: ManagerShiftAnswer;
  stores: readonly StoreOption[];
  pageStoreId?: string | null;
}>): React.JSX.Element {
  const t = useT();
  return (
    <StoreNames.Provider value={{ byId: new Map(stores.map((s) => [s.id, s])), pageStoreId }}>
      <AnswerLayout
        answer={answer}
        copy={LAYOUT_COPY}
        Figure={ShiftFigure}
        Label={ShiftLabel}
        Heading={ShiftHeading}
        lead={
          <p className="ams-context">
            {answer.asOf
              ? t.rich("aiManagerShift.ctx.asOf", { asOf: <DateTime value={answer.asOf} /> })
              : t("aiManagerShift.ctx.noAsOf")}
          </p>
        }
      />
    </StoreNames.Provider>
  );
}
