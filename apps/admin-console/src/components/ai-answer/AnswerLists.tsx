/**
 * RT-1850: answer parts the Shift & Cash and sync-doctor panels share (extracted from the Shift &
 * Cash answer view, RT-1849, with no change to what it renders): a list of server codes through a
 * copy map, a name through a copy map or as machine text, the read-only source list with its
 * focusable citation entries, and the quiet error boundary of an Ask panel.
 */
import { DateTime, type MessageKey, useT } from "@/i18n";
import { Component, type ReactNode } from "react";
import { plainName } from "./answerRefs";

/** Server codes as copy, one per line; nothing when there are none. */
export function CodeList<C extends string>({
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

/** A name through its copy, or the name itself as left-to-right machine text when it has none. */
export function CopyOrMachine({
  name,
  copy,
}: Readonly<{ name: string; copy: Readonly<Record<string, MessageKey>> }>): React.JSX.Element {
  const t = useT();
  const key = copy[name];
  return key ? <>{t(key)}</> : <bdi dir="ltr">{plainName(name)}</bdi>;
}

interface CitationEntry {
  ref: string;
  operationId: string;
  fieldPath: string;
}

interface SourceEntry {
  operationId: string;
  asOf: string | null;
  readAt: string;
}

/** The message keys of a panel's source list. */
export interface SourceCopy {
  title: MessageKey;
  asOf: MessageKey;
  noAsOf: MessageKey;
  operations: Readonly<Record<string, MessageKey>>;
}

/**
 * The collapsible source list: one line per read (its own "as of", or the read time when it has
 * none, plus `extraOf` when the panel adds a detail), then each citation, focusable by number.
 */
export function SourceDetails<S extends SourceEntry>({
  copy,
  sources,
  extraOf,
  citations,
  detailsRef,
  focusRef,
}: Readonly<{
  copy: SourceCopy;
  sources: readonly S[];
  extraOf?: (source: S) => ReactNode;
  citations: readonly CitationEntry[];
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
      <summary>{t(copy.title)}</summary>
      <ul className="ams-sources__reads">
        {sources.map((s) => {
          const op = copy.operations[s.operationId];
          return (
            <li key={s.operationId}>
              {op ? t(op) : <bdi dir="ltr">{plainName(s.operationId)}</bdi>} ·{" "}
              {s.asOf
                ? t.rich(copy.asOf, { asOf: <DateTime value={s.asOf} /> })
                : t.rich(copy.noAsOf, { readAt: <DateTime value={s.readAt} /> })}
              {extraOf ? <> · {extraOf(s)}</> : null}
            </li>
          );
        })}
      </ul>
      <ol className="ams-sources__list">
        {citations.map((c, i) => (
          <li key={c.ref} tabIndex={-1} ref={register(i + 1)}>
            <bdi dir="ltr">{`${c.operationId} · ${c.fieldPath}`}</bdi>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Crashed({ messageKey }: Readonly<{ messageKey: MessageKey }>): React.JSX.Element {
  const t = useT();
  return <output className="ams-crashed">{t(messageKey)}</output>;
}

/**
 * Everything an optional Ask panel does sits inside this boundary: a crash shows one quiet line and
 * never reaches the page around it. The error is not forwarded anywhere, so no question or figure
 * can leave with it.
 */
export class AskBoundary extends Component<
  { crashedKey: MessageKey; onCrash?: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(): void {
    this.props.onCrash?.();
  }

  override render(): ReactNode {
    return this.state.failed ? <Crashed messageKey={this.props.crashedKey} /> : this.props.children;
  }
}
