/**
 * RT-1849: renders the typed `answer` of the Manager Shift & Cash Ask/Explain contract.
 *
 * Every figure is the server's value as recorded: an amount is shown left to right exactly as
 * received (never summed, rounded or re-signed), a state through its label's copy, a missing value
 * as Unknown, never zero. Each cell carries a citation chip into the read-only source list. A store
 * is shown by its name from the caller's own store list; untrusted text is rendered as text in
 * `<bdi>`. Signals are never presented as proof of anyone's misconduct, and nobody is named.
 */
import {
  AnswerBlocks,
  type AnswerBlocksCopy,
  type FigureProps,
} from "@/components/ai-answer/AnswerBlocks";
import { useCitationFocus } from "@/components/ai-answer/AskParts";
import { citationNumbers, plainName } from "@/components/ai-answer/answerRefs";
import { DateTime, type MessageKey, formatNumber, useT } from "@/i18n";
import type { ManagerShiftAnswer, ShiftTableCell } from "@/lib/ai-manager-shift-queries";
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

const BLOCKS_COPY: AnswerBlocksCopy = {
  citeOpen: "aiManagerShift.cite.open",
  tableRegion: "aiManagerShift.table.region",
  tableCaption: "aiManagerShift.table.caption",
  seeSource: "aiManagerShift.figure.seeSource",
};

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
  const t = useT();
  const key = SHIFT_COLUMN_COPY[name];
  return key ? <>{t(key)}</> : <bdi dir="ltr">{plainName(name)}</bdi>;
}

function ShiftHeading({ statementKey }: Readonly<{ statementKey: string }>): React.JSX.Element {
  const t = useT();
  const key = STATEMENT_COPY[statementKey];
  return (
    <p className="ams-statement__head">
      {key ? t(key) : <bdi dir="ltr">{plainName(statementKey)}</bdi>}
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

function SourceList({
  answer,
  detailsRef,
  focusRef,
}: Readonly<{
  answer: ManagerShiftAnswer;
  detailsRef: React.RefObject<HTMLDetailsElement | null>;
  focusRef: React.RefObject<Map<number, HTMLLIElement>>;
}>): React.JSX.Element {
  const t = useT();
  const register = (n: number) => (el: HTMLLIElement | null) => {
    if (el) focusRef.current.set(n, el);
    else focusRef.current.delete(n);
  };
  return (
    <details className="ams-sources" ref={detailsRef}>
      <summary>{t("aiManagerShift.sources.title")}</summary>
      <ul className="ams-sources__reads">
        {answer.sources.map((s) => (
          <li key={s.operationId}>
            {t(SHIFT_OPERATION_COPY[s.operationId])} ·{" "}
            {s.asOf
              ? t.rich("aiManagerShift.source.asOf", { asOf: <DateTime value={s.asOf} /> })
              : t.rich("aiManagerShift.source.noAsOf", { readAt: <DateTime value={s.readAt} /> })}
          </li>
        ))}
      </ul>
      <ol className="ams-sources__list">
        {answer.citations.map((c, i) => (
          <li key={c.ref} tabIndex={-1} ref={register(i + 1)}>
            <bdi dir="ltr">{`${c.operationId} · ${c.fieldPath}`}</bdi>
          </li>
        ))}
      </ol>
    </details>
  );
}

function CodeList<C extends string>({
  codes,
  copy,
  labelKey,
  className,
}: Readonly<{
  codes: readonly C[];
  copy: Readonly<Record<C, MessageKey>>;
  labelKey: MessageKey;
  className: string;
}>): React.JSX.Element | null {
  const t = useT();
  if (codes.length === 0) return null;
  return (
    <ul className={className} aria-label={t(labelKey)}>
      {codes.map((code) => (
        <li key={code}>{t(copy[code])}</li>
      ))}
    </ul>
  );
}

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
  const numbers = citationNumbers(answer.citations);
  const { detailsRef, entries, open } = useCitationFocus();
  return (
    <StoreNames.Provider value={{ byId: new Map(stores.map((s) => [s.id, s])), pageStoreId }}>
      <div className="ams-answer">
        <p className="ams-context">
          {answer.asOf
            ? t.rich("aiManagerShift.ctx.asOf", { asOf: <DateTime value={answer.asOf} /> })
            : t("aiManagerShift.ctx.noAsOf")}
        </p>
        <CodeList
          codes={answer.notices}
          copy={SHIFT_NOTICE_COPY}
          labelKey="aiManagerShift.notices.label"
          className="ams-notices"
        />
        <CodeList
          codes={answer.declined}
          copy={SHIFT_DECLINE_COPY}
          labelKey="aiManagerShift.declines.label"
          className="ams-declines"
        />
        <AnswerBlocks
          blocks={answer.blocks}
          numbers={numbers}
          onOpen={open}
          copy={BLOCKS_COPY}
          Figure={ShiftFigure}
          Label={ShiftLabel}
          Heading={ShiftHeading}
        />
        <CodeList
          codes={answer.gaps}
          copy={SHIFT_GAP_COPY}
          labelKey="aiManagerShift.gaps.label"
          className="ams-gaps"
        />
        <SourceList answer={answer} detailsRef={detailsRef} focusRef={entries} />
      </div>
    </StoreNames.Provider>
  );
}
