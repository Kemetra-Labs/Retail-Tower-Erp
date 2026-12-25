import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { Ic } from "./icons";
import { Skeleton } from "./ui";

/**
 * RT-1717: the ledger table of Concept D v2. Presentational: rows, sort and selection are owned by
 * the caller. Rules it keeps: the currency unit sits in the column head (not in each cell); numbers
 * are tabular and end-aligned (`Num`); the total row uses the double rule; a column head that sorts
 * is a button and announces `aria-sort`; a row opens through its primary cell's button, so the
 * keyboard path is a real control, and the whole row is also a mouse target.
 */

export type SortDir = "asc" | "desc";

export interface Column<R> {
  key: string;
  header: string;
  /** Unit or currency, written once in the head. */
  unit?: string;
  align?: "start" | "end" | "center";
  sortable?: boolean;
  /** The cell that opens the row when the table has `onOpen`; rendered as a button. */
  primary?: boolean;
  emphasis?: boolean;
  cell: (row: R) => ReactNode;
  /** Content of the total row for this column. */
  total?: ReactNode;
}

export interface DataTableProps<R> {
  /** Accessible name of the table; also read while loading. */
  caption: string;
  columns: readonly Column<R>[];
  rows: readonly R[];
  rowKey: (row: R) => string;
  sort?: { key: string; dir: SortDir };
  onSort?: (key: string) => void;
  /** `${header}` is appended: "Sort by Total". */
  sortLabel?: string;
  selectedKey?: string | null;
  onOpen?: (row: R) => void;
  loading?: boolean;
  loadingLabel?: string;
  skeletonRows?: number;
  /** Shown instead of the table: an empty or error state that says what to do next. */
  stateNode?: ReactNode;
  /** Adds a total row from each column's `total`. */
  totals?: boolean;
}

const ALIGN: Record<NonNullable<Column<unknown>["align"]>, string | undefined> = {
  start: undefined,
  end: "r",
  center: "c",
};

function Head<R>({
  col,
  sort,
  onSort,
  sortLabel,
}: Readonly<{
  col: Column<R>;
  sort?: DataTableProps<R>["sort"];
  onSort?: (key: string) => void;
  sortLabel?: string;
}>): React.JSX.Element {
  const active = sort?.key === col.key;
  const label = (
    <>
      {col.header}
      {col.unit ? <small className="d-tunit">{col.unit}</small> : null}
    </>
  );
  return (
    <th
      scope="col"
      className={ALIGN[col.align ?? "start"]}
      aria-sort={active ? (sort?.dir === "asc" ? "ascending" : "descending") : undefined}
    >
      {col.sortable && onSort ? (
        <button
          type="button"
          onClick={() => onSort(col.key)}
          aria-label={`${sortLabel ?? ""} ${col.header}`.trim()}
        >
          {label}
          <Ic name={active && sort?.dir === "desc" ? "chevd" : "sort"} size="sm" />
        </button>
      ) : (
        label
      )}
    </th>
  );
}

function BodyRow<R>({
  row,
  columns,
  selected,
  onOpen,
}: Readonly<{
  row: R;
  columns: readonly Column<R>[];
  selected: boolean;
  onOpen?: (row: R) => void;
}>): React.JSX.Element {
  // The mouse target is the whole row; the keyboard target is the primary cell's button.
  const click = (e: MouseEvent): void => {
    if (!onOpen || (e.target as HTMLElement).closest("button,a")) return;
    onOpen(row);
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the row's keyboard path is its primary cell's button; the row click is a mouse convenience.
    <tr aria-current={selected ? "true" : undefined} onClick={click}>
      {columns.map((col) => (
        <td
          key={col.key}
          className={
            [ALIGN[col.align ?? "start"], col.emphasis && "em"].filter(Boolean).join(" ") ||
            undefined
          }
        >
          {col.primary && onOpen ? (
            <button type="button" className="d-rowbtn" onClick={() => onOpen(row)}>
              {col.cell(row)}
            </button>
          ) : (
            col.cell(row)
          )}
        </td>
      ))}
    </tr>
  );
}

/**
 * A table wider than its box scrolls sideways (a phone). A scrollable region needs a keyboard stop
 * (axe: scrollable-region-focusable), but only while it really scrolls, so a table that fits adds no
 * extra tab stop.
 */
function useScrolls(): [(el: HTMLDivElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [scrolls, setScrolls] = useState(false);
  useEffect(() => {
    if (!el) return;
    const measure = (): void => setScrolls(el.scrollWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, scrolls];
}

/**
 * The wrap of a table that is not a DataTable (a workspace's own columns): the same measured keyboard
 * stop, named by `caption`, only while the table really scrolls sideways.
 */
export function ScrollRegion({
  caption,
  className,
  children,
}: Readonly<{ caption: string; className?: string; children: ReactNode }>): React.JSX.Element {
  const [wrap, scrolls] = useScrolls();
  return (
    <div
      ref={wrap}
      className={className ? `d-tablewrap ${className}` : "d-tablewrap"}
      data-scrolls={scrolls ? "" : undefined}
      role={scrolls ? "region" : undefined}
      aria-label={scrolls ? caption : undefined}
      tabIndex={scrolls ? 0 : undefined}
    >
      {children}
    </div>
  );
}

/** A captioned table in a scroll region; `head` is the header cells, `children` the body rows. */
export function DocTable({
  caption,
  className,
  head,
  children,
}: Readonly<{ caption: string; className?: string; head: ReactNode; children: ReactNode }>) {
  return (
    <ScrollRegion caption={caption}>
      <table className={className ? `d-table ${className}` : "d-table"}>
        <caption className="d-sr">{caption}</caption>
        <thead>
          <tr>{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </ScrollRegion>
  );
}

export function DataTable<R>({
  caption,
  columns,
  rows,
  rowKey,
  sort,
  onSort,
  sortLabel,
  selectedKey,
  onOpen,
  loading,
  loadingLabel,
  skeletonRows = 3,
  stateNode,
  totals,
}: Readonly<DataTableProps<R>>): React.JSX.Element {
  const [wrap, scrolls] = useScrolls();
  if (stateNode) return <>{stateNode}</>;
  return (
    <div
      ref={wrap}
      className="d-tablewrap"
      data-scrolls={scrolls ? "" : undefined}
      aria-busy={loading || undefined}
      // A region that scrolls sideways is named and takes focus, so the keyboard can scroll it (WCAG 2.1.1).
      role={scrolls ? "region" : undefined}
      aria-label={scrolls ? caption : undefined}
      tabIndex={scrolls ? 0 : undefined}
    >
      <table className="d-table">
        <caption className="d-sr">{loading && loadingLabel ? loadingLabel : caption}</caption>
        <thead>
          <tr>
            {columns.map((col) => (
              <Head key={col.key} col={col} sort={sort} onSort={onSort} sortLabel={sortLabel} />
            ))}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: skeletonRows }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
                <tr key={i}>
                  {columns.map((col) => (
                    <td key={col.key} className={ALIGN[col.align ?? "start"]}>
                      <Skeleton style={{ inlineSize: 40 + ((i + col.key.length) % 4) * 18 }} />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row) => (
                <BodyRow
                  key={rowKey(row)}
                  row={row}
                  columns={columns}
                  selected={selectedKey === rowKey(row)}
                  onOpen={onOpen}
                />
              ))}
        </tbody>
        {totals && !loading ? (
          <tfoot>
            <tr>
              {columns.map((col) => (
                <td key={col.key} className={ALIGN[col.align ?? "start"]}>
                  {col.total}
                </td>
              ))}
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}
