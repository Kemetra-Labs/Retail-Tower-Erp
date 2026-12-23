/**
 * RTV-56: renders the typed `answer` of the Manager Catalog Ask/Explain contract through the shared
 * answer layout. Every value is the server's as read; an untrusted cell (an identifier value, an
 * import product name) is plain text isolated in `<bdi>`, never a link. A store cell is shown by its
 * name when the page knows it. The only links are the server's cleanup screens, checked against the
 * Console routes the contract names.
 */
import type { FigureProps } from "@/components/ai-answer/AnswerBlocks";
import { AnswerLayout, type LayoutCopy } from "@/components/ai-answer/AnswerLayout";
import { CopyOrMachine } from "@/components/ai-answer/AnswerLists";
import { plainName } from "@/components/ai-answer/answerRefs";
import { DateTime, formatNumber, useT } from "@/i18n";
import type {
  CatalogAnswerDecline,
  CatalogAnswerNotice,
  CatalogSourceGap,
  CatalogTableCell,
  ManagerCatalogAnswer,
} from "@/lib/ai-manager-catalog-queries";
import { createContext, useContext } from "react";
import { Link } from "react-router";
import {
  CATALOG_COLUMN_COPY,
  CATALOG_DECLINE_COPY,
  CATALOG_GAP_COPY,
  CATALOG_NOTICE_COPY,
  CATALOG_OPERATION_COPY,
  CATALOG_STATEMENT_COPY,
  CATALOG_STATE_COPY,
  type CatalogLink,
  ISSUE_COPY,
  catalogCellKind,
  keyedColumnOf,
  safeLinks,
} from "./catalogAskLogic";

/** Store names by id, for `store` cells; an unknown id stays as the server sent it. */
const StoreNames = createContext<ReadonlyMap<string, string>>(new Map());

export function CatalogLinks({
  links,
}: Readonly<{ links: readonly CatalogLink[] }>): React.JSX.Element | null {
  const t = useT();
  if (links.length === 0) return null;
  return (
    <ul className="ams-links" aria-label={t("aiManagerCatalog.links.label")}>
      {links.map((link) => (
        <li key={link.route}>
          <Link to={link.route}>{t(link.labelKey)}</Link>
        </li>
      ))}
    </ul>
  );
}

function CatalogLabel({ name }: Readonly<{ name: string }>): React.JSX.Element {
  const t = useT();
  const keyed = keyedColumnOf(name);
  if (!keyed) return <CopyOrMachine name={name} copy={CATALOG_COLUMN_COPY} />;
  return <>{keyed.wrap ? t(keyed.wrap, { name: t(keyed.key) }) : t(keyed.key)}</>;
}

function CatalogHeading({ statementKey }: Readonly<{ statementKey: string }>): React.JSX.Element {
  return (
    <p className="ams-statement__head">
      <CopyOrMachine name={statementKey} copy={CATALOG_STATEMENT_COPY} />
    </p>
  );
}

function CatalogFigure({ cell, name }: Readonly<FigureProps<CatalogTableCell>>): React.JSX.Element {
  const t = useT();
  const storeNames = useContext(StoreNames);
  const text = String(cell.value);
  switch (catalogCellKind(cell, name)) {
    case "state":
      return <CopyOrMachine name={cell.label ?? ""} copy={CATALOG_STATE_COPY} />;
    case "unknown":
      return <>{t("aiManagerCatalog.figure.unknown")}</>;
    case "issue":
      return <CopyOrMachine name={text} copy={ISSUE_COPY} />;
    case "store":
      return <bdi>{plainName(storeNames.get(text) ?? text)}</bdi>;
    case "count":
      return <span className="ams-num">{formatNumber(cell.value as number, t.locale)}</span>;
    case "instant":
      return <DateTime value={text} />;
    case "untrusted":
      return <bdi className="ams-untrusted">{plainName(text)}</bdi>;
    default:
      return <bdi>{plainName(text)}</bdi>;
  }
}

const LAYOUT_COPY = {
  notices: CATALOG_NOTICE_COPY,
  noticesLabel: "aiManagerCatalog.notices.label",
  declines: CATALOG_DECLINE_COPY,
  declinesLabel: "aiManagerCatalog.declines.label",
  gaps: CATALOG_GAP_COPY,
  gapsLabel: "aiManagerCatalog.gaps.label",
  blocks: {
    citeOpen: "aiManagerCatalog.cite.open",
    tableRegion: "aiManagerCatalog.table.region",
    tableCaption: "aiManagerCatalog.table.caption",
    seeSource: "aiManagerCatalog.figure.seeSource",
  },
  sources: {
    title: "aiManagerCatalog.sources.title",
    asOf: "aiManagerCatalog.source.asOf",
    noAsOf: "aiManagerCatalog.source.noAsOf",
    operations: CATALOG_OPERATION_COPY,
  },
} as const satisfies LayoutCopy<CatalogAnswerNotice, CatalogAnswerDecline, CatalogSourceGap>;

export function CatalogAnswerView({
  answer,
  storeNames,
}: Readonly<{
  answer: ManagerCatalogAnswer;
  storeNames: ReadonlyMap<string, string>;
}>): React.JSX.Element {
  const t = useT();
  return (
    <StoreNames.Provider value={storeNames}>
      <AnswerLayout
        answer={answer}
        copy={LAYOUT_COPY}
        Figure={CatalogFigure}
        Label={CatalogLabel}
        Heading={CatalogHeading}
        beforeBlocks={<CatalogLinks links={safeLinks(answer.links)} />}
        extraOf={(s) => (s.complete ? null : <>{t("aiManagerCatalog.source.partial")}</>)}
      />
    </StoreNames.Provider>
  );
}
