import type { SaleScope } from "@/sales-core/useSales";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ScrollRegion } from "../table";
import type { ScopeStoreRow } from "../types";
import { type SetParams, rowSearch } from "./Inspector";
import type { BooksCopy } from "./copy";
import {
  type BooksFailure,
  BooksPanel,
  FailureBlock,
  ListFoot,
  Loading,
  Mono,
  StoreName,
} from "./parts";

/**
 * RT-1785 (Books B1) the list parts every Books table shares: the keyset list's states (loading,
 * failure, empty, rows with a foot), a row's reference and store cells, and the queue layout (the
 * list panel with the inspector at its end edge).
 */

/** What a Books keyset list hook returns (the Sync, Repair and Refused reads all fit it). */
export interface CursorList<T> {
  rows: readonly T[];
  isLoading: boolean;
  error?: BooksFailure;
  inlineError?: unknown;
  hasMore: boolean;
  isFetchingNextPage: boolean;
  loadMore: () => void;
  retry: () => void;
}

/** What the page hands a queue view: its scope, the store filter and the URL params. */
export interface QueueProps {
  c: BooksCopy;
  scope: SaleScope;
  storeId: string;
  /** False when the URL's store filter is malformed. */
  valid: boolean;
  stores: readonly ScopeStoreRow[];
  params: URLSearchParams;
  set: SetParams;
}

/** The props of a queue's row component. */
export interface QueueRowProps<T> {
  c: BooksCopy;
  item: T;
  stores: readonly ScopeStoreRow[];
  selected: boolean;
  params: URLSearchParams;
}

/** A header cell: its text, with a class when it hides on a phone, or a control (a select-all). */
export type HeadCell = string | readonly [string, string] | { key: string; control: ReactNode };

function Head({ cell }: Readonly<{ cell: HeadCell }>) {
  if (typeof cell === "string") return <th>{cell}</th>;
  if ("control" in cell) return <th>{cell.control}</th>;
  return <th className={cell[1]}>{cell[0]}</th>;
}

const headKey = (cell: HeadCell): string => {
  if (typeof cell === "string") return cell;
  return "control" in cell ? cell.key : cell[0];
};

export function QueueBody<T>({
  c,
  list,
  enabled = true,
  disabledText,
  notFound,
  empty,
  caption,
  head,
  row,
}: Readonly<{
  c: BooksCopy;
  list: CursorList<T>;
  /** False when the URL's filter is malformed: nothing is read. */
  enabled?: boolean;
  /** What a disabled list reads ("this store is not available" by default). */
  disabledText?: string;
  notFound?: string;
  empty: ReactNode;
  caption: string;
  head: readonly HeadCell[];
  row: (item: T) => ReactNode;
}>): React.JSX.Element {
  if (!enabled) return <p className="d-muted">{disabledText ?? c.storeNotAvailable}</p>;
  if (list.isLoading) return <Loading c={c} height={200} />;
  if (list.error) {
    return <FailureBlock c={c} failure={list.error} retry={list.retry} notFound={notFound} />;
  }
  if (list.rows.length === 0) return <>{empty}</>;
  return (
    <>
      <ScrollRegion caption={caption} className="d-books-tablewrap">
        <table className="d-table">
          <caption className="d-sr">{caption}</caption>
          <thead>
            <tr>
              {head.map((h) => (
                <Head key={headKey(h)} cell={h} />
              ))}
            </tr>
          </thead>
          <tbody>{list.rows.map(row)}</tbody>
        </table>
      </ScrollRegion>
      <ListFoot
        c={c}
        count={list.rows.length}
        hasMore={list.hasMore}
        busy={list.isFetchingNextPage}
        inlineError={Boolean(list.inlineError)}
        onLoad={list.loadMore}
        onRetry={list.retry}
      />
    </>
  );
}

/** A queue row's first two cells: the reference that opens the inspector, and the store. */
export function RefCells({
  c,
  linkClass,
  params,
  recordRef,
  externalId,
  label,
  selected,
  stores,
  storeId,
}: Readonly<{
  c: BooksCopy;
  linkClass: string;
  params: URLSearchParams;
  recordRef: string;
  externalId: string;
  label: string;
  selected: boolean;
  stores: readonly ScopeStoreRow[];
  storeId: string;
}>): React.JSX.Element {
  return (
    <>
      <td className="em">
        <Link
          className={linkClass}
          to={{ search: rowSearch(params, recordRef) }}
          replace
          aria-current={selected ? "true" : undefined}
          aria-label={label}
        >
          <Mono value={externalId} />
        </Link>
      </td>
      <td>
        <StoreName c={c} stores={stores} id={storeId} />
      </td>
    </>
  );
}

/** A queue: its list panel (with a link to the other queue) and, when a row is open, the inspector. */
export function QueueLayout({
  id,
  title,
  note,
  other,
  inspector,
  children,
}: Readonly<{
  id: string;
  title: string;
  note: string;
  other: readonly [string, string];
  inspector: ReactNode;
  children: ReactNode;
}>): React.JSX.Element {
  return (
    <div className={inspector ? "d-books-split" : undefined}>
      <BooksPanel
        id={id}
        title={title}
        note={note}
        aside={
          <Link className="d-books-aside" to={other[0]}>
            {other[1]}
          </Link>
        }
      >
        {children}
      </BooksPanel>
      {inspector}
    </div>
  );
}
