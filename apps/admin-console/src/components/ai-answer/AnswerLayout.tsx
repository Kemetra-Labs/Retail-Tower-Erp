/**
 * RT-1850: the layout of a Tier-0 answer the Shift & Cash and sync-doctor panels share (extracted
 * from the Shift & Cash answer view, RT-1849, with no change to what it renders): notices, declines,
 * the blocks with their citation chips, gaps, then the read-only source list. Each panel supplies
 * its copy, how a cell and a name read, and what comes before the notices or the blocks.
 */
import type { MessageKey } from "@/i18n";
import type { ComponentType, ReactNode } from "react";
import { AnswerBlocks, type AnswerBlocksCopy, type FigureProps } from "./AnswerBlocks";
import { CodeList, type SourceCopy, SourceDetails } from "./AnswerLists";
import { useCitationFocus } from "./AskParts";
import { type GenericBlock, type Reffed, citationNumbers } from "./answerRefs";

interface LayoutAnswer<C extends Reffed, S, N extends string, D extends string, G extends string> {
  notices: readonly N[];
  declined: readonly D[];
  gaps: readonly G[];
  blocks: readonly GenericBlock<C>[];
  citations: readonly { ref: string; operationId: string; fieldPath: string }[];
  sources: readonly S[];
}

export interface LayoutCopy<N extends string, D extends string, G extends string> {
  notices: Readonly<Record<N, MessageKey>>;
  noticesLabel: MessageKey;
  declines: Readonly<Record<D, MessageKey>>;
  declinesLabel: MessageKey;
  gaps: Readonly<Record<G, MessageKey>>;
  gapsLabel: MessageKey;
  blocks: AnswerBlocksCopy;
  sources: SourceCopy;
}

export function AnswerLayout<
  C extends Reffed,
  S extends { operationId: string; asOf: string | null; readAt: string },
  N extends string,
  D extends string,
  G extends string,
>({
  answer,
  copy,
  Figure,
  Label,
  Heading,
  lead,
  beforeBlocks,
  extraOf,
}: Readonly<{
  answer: LayoutAnswer<C, S, N, D, G>;
  copy: LayoutCopy<N, D, G>;
  Figure: ComponentType<FigureProps<C>>;
  Label: ComponentType<{ name: string }>;
  Heading: ComponentType<{ statementKey: string }>;
  lead?: ReactNode;
  beforeBlocks?: ReactNode;
  extraOf?: (source: S) => ReactNode;
}>): React.JSX.Element {
  const numbers = citationNumbers(answer.citations);
  const { detailsRef, entries, open } = useCitationFocus();
  return (
    <div className="ams-answer">
      {lead}
      <CodeList
        codes={answer.notices}
        copy={copy.notices}
        labelKey={copy.noticesLabel}
        className="ams-notices"
      />
      <CodeList
        codes={answer.declined}
        copy={copy.declines}
        labelKey={copy.declinesLabel}
        className="ams-declines"
      />
      {beforeBlocks}
      <AnswerBlocks
        blocks={answer.blocks}
        numbers={numbers}
        onOpen={open}
        copy={copy.blocks}
        Figure={Figure}
        Label={Label}
        Heading={Heading}
      />
      <CodeList
        codes={answer.gaps}
        copy={copy.gaps}
        labelKey={copy.gapsLabel}
        className="ams-gaps"
      />
      <SourceDetails
        copy={copy.sources}
        sources={answer.sources}
        extraOf={extraOf}
        citations={answer.citations}
        detailsRef={detailsRef}
        focusRef={entries}
      />
    </div>
  );
}
