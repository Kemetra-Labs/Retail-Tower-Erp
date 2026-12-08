import type { ReactNode } from "react";
import { timeLabel } from "../today/format";
import { RefreshAction, type RefreshState } from "../workspace";

/**
 * Shared workspace page parts (Sales, Products). They write the page's `<h1>`, so they live in the
 * routed pages folder (vnext-guardrails).
 */

/** A role that may not read the workspace: its title and a sentence, never a request. */
export function NoAccessPage({
  title,
  heading,
  body,
}: Readonly<{ title: string; heading: string; body: string }>): React.JSX.Element {
  return (
    <>
      <div className="d-wshead">
        <h1>{title}</h1>
      </div>
      <section className="d-panel">
        <div className="d-empty">
          <h3>{heading}</h3>
          <p>{body}</p>
        </div>
      </section>
    </>
  );
}

/** The page title with the line under it: the scope it shows, then what the page adds (freshness). */
export function HeadTitle({
  title,
  showing,
  scopeName,
  children,
}: Readonly<{ title: string; showing: string; scopeName: string; children?: ReactNode }>) {
  return (
    <div>
      <h1>{title}</h1>
      <div className="sub">
        <span className="d-scopenote">
          {showing}: <bdi>{scopeName}</bdi>
        </span>
        {children}
      </div>
    </div>
  );
}

/**
 * The workspace header: the title, the scope it shows and, once a read has succeeded, when it was
 * updated (a page that never loaded must not say so); Refresh at the inline end. The title and its
 * line are one block, so on a phone the line wraps under the title instead of beside it.
 */
export function WorkspaceHead({
  c,
  showing,
  scopeName,
  readAt,
  state,
  fetching,
  onRefresh,
}: Readonly<{
  c: { title: string; updated: (time: string) => string; refresh: string; refreshing: string };
  showing: string;
  scopeName: string;
  readAt: number | null;
  state: RefreshState;
  fetching: boolean;
  onRefresh: () => void;
}>): React.JSX.Element {
  return (
    <div className="d-wshead">
      <HeadTitle title={c.title} showing={showing} scopeName={scopeName}>
        {readAt === null ? null : (
          <span className={state.stale ? "d-crit" : undefined}>{c.updated(timeLabel(readAt))}</span>
        )}
      </HeadTitle>
      <RefreshAction
        refresh={onRefresh}
        refreshing={fetching}
        disabled={state.disabled}
        label={c.refresh}
        busyLabel={c.refreshing}
      />
    </div>
  );
}
