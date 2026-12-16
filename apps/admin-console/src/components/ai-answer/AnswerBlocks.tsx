/**
 * RT-1849: the statement and table renderer every Tier-0 Ask/Explain answer shares (extracted from
 * the Manager Sales panel, RT-1541, with no change to what it renders).
 *
 * Each skill supplies how one cell is shown (`Figure`) and how a column or slot name reads
 * (`Label`): the figures themselves stay the server's values, never summed, converted or rounded.
 * Every cell carries a citation chip into the read-only source list (X-4). A statement may also
 * carry a heading sentence (`Heading`), chosen by its key.
 */
import { formatNumber, useT } from "@/i18n";
import type { MessageKey } from "@/i18n";
import type { ComponentType } from "react";
import { type GenericBlock, type Reffed, figuresByRef } from "./answerRefs";

/** The message keys of the shared chrome; each panel keeps its own catalogue. */
export interface AnswerBlocksCopy {
  citeOpen: MessageKey;
  tableRegion: MessageKey;
  tableCaption: MessageKey;
  seeSource: MessageKey;
}

/** One cell, with the name of its column or slot (some skills format by it). */
export interface FigureProps<C extends Reffed> {
  cell: C;
  name: string;
  row?: readonly C[];
  columns?: readonly string[];
}

export interface AnswerBlocksProps<C extends Reffed> {
  blocks: readonly GenericBlock<C>[];
  numbers: Map<string, number>;
  onOpen: (n: number) => void;
  copy: AnswerBlocksCopy;
  Figure: ComponentType<FigureProps<C>>;
  Label: ComponentType<{ name: string }>;
  Heading?: ComponentType<{ statementKey: string }>;
}

function CiteChip({
  n,
  onOpen,
  labelKey,
}: Readonly<{
  n: number | undefined;
  onOpen: (n: number) => void;
  labelKey: MessageKey;
}>): React.JSX.Element | null {
  const t = useT();
  if (n === undefined) return null;
  return (
    <button
      type="button"
      className="ams-cite"
      aria-label={t(labelKey, { n })}
      onClick={() => onOpen(n)}
    >
      <span aria-hidden="true">{formatNumber(n, t.locale)}</span>
    </button>
  );
}

function Statement<C extends Reffed>({
  block,
  figures,
  props,
}: Readonly<{
  block: Extract<GenericBlock<C>, { type: "statement" }>;
  figures: Map<string, C>;
  props: AnswerBlocksProps<C>;
}>): React.JSX.Element {
  const t = useT();
  const { numbers, onOpen, copy, Figure, Label, Heading } = props;
  const slots = Object.entries(block.slots);
  return (
    <>
      {Heading ? <Heading statementKey={block.key} /> : null}
      {slots.length > 0 ? (
        <dl className="ams-statement">
          {slots.map(([name, slot]) => {
            const figure = figures.get(slot.ref);
            return (
              <div key={name} className="ams-statement__row">
                <dt>
                  <Label name={name} />
                </dt>
                <dd>
                  {figure ? <Figure cell={figure} name={name} /> : t(copy.seeSource)}
                  <CiteChip n={numbers.get(slot.ref)} onOpen={onOpen} labelKey={copy.citeOpen} />
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}
    </>
  );
}

function Table<C extends Reffed>({
  block,
  props,
}: Readonly<{
  block: Extract<GenericBlock<C>, { type: "table" }>;
  props: AnswerBlocksProps<C>;
}>): React.JSX.Element {
  const t = useT();
  const { numbers, onOpen, copy, Figure, Label } = props;
  const cellOf = (cell: C, c: number, row: readonly C[]) => (
    <>
      <Figure cell={cell} name={block.columns[c] ?? ""} row={row} columns={block.columns} />
      <CiteChip n={numbers.get(cell.ref)} onOpen={onOpen} labelKey={copy.citeOpen} />
    </>
  );
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll container must be keyboard-focusable
    <section className="ams-table-wrap" aria-label={t(copy.tableRegion)} tabIndex={0}>
      <table className="ams-table">
        <caption className="sr-only">{t(copy.tableCaption)}</caption>
        <thead>
          <tr>
            {block.columns.map((column, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional; a key may repeat
              <th key={`${column}-${i}`} scope="col">
                <Label name={column} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional, as the server ordered them
            <tr key={r}>
              {row.map((cell, c) =>
                c === 0 ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                  <th key={c} scope="row">
                    {cellOf(cell, c, row)}
                  </th>
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
                  <td key={c}>{cellOf(cell, c, row)}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** The blocks in display order. A statement slot finds its figure in the answer's tables. */
export function AnswerBlocks<C extends Reffed>(
  props: Readonly<AnswerBlocksProps<C>>,
): React.JSX.Element {
  const figures = figuresByRef(props.blocks);
  return (
    <>
      {props.blocks.map((block, i) =>
        block.type === "table" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional, in display order
          <Table key={i} block={block} props={props} />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: blocks are positional, in display order
          <Statement key={i} block={block} figures={figures} props={props} />
        ),
      )}
    </>
  );
}
