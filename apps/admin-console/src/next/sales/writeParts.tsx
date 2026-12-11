import { type MessageKey, useLocale, useT } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import { type ReactNode, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { panelCopyFor } from "../panel/copy";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { useFocusFirstInvalid } from "../panel/formParts";
import { ScrollRegion } from "../table";
import type { ScopeStores } from "../types";
import { Button } from "../ui";
import { LoadingPanel } from "../workspace";

/**
 * RT-1761..1763 (W7 to W9) the small parts the Sales write views (Vouchers, Payers, Offers) share.
 * Every message reads from the classic catalog by key, never the server's words; the request id is
 * machine data in its own left-to-right run.
 */

/** Machine data (an id, a code) in its own left-to-right run. */
export function Mono({ value }: Readonly<{ value: string }>): React.JSX.Element {
  return (
    <bdi dir="ltr" className="d-mono">
      {value}
    </bdi>
  );
}

/** A view's heading row: the title and, for who may write, its one action. */
export function ViewHead({
  title,
  children,
}: Readonly<{ title: string; children?: ReactNode }>): React.JSX.Element {
  return (
    <div className="d-sw-head">
      <h2 className="d-sw-title">{title}</h2>
      {children}
    </div>
  );
}

/** Back to a view's list, above a record page. */
export function BackLink({ to, label }: Readonly<{ to: string; label: string }>) {
  return (
    <Link className="d-btn d-btn--text d-btn--sm d-sw-back" to={to}>
      <Ic name="arrow" size="sm" className="d-sw-backic" />
      {label}
    </Link>
  );
}

/**
 * A line that says what happened: a refusal, a read that failed or a state worth knowing. `alert`
 * lines interrupt; the rest are polite. A retry shows only where one can help.
 */
export function NoticeLine({
  messageKey,
  params,
  requestId,
  tone = "warn",
  retry,
  retryLabel,
  children,
}: Readonly<{
  messageKey: MessageKey;
  params?: Record<string, string | number>;
  requestId?: string;
  tone?: "warn" | "info" | "ok";
  retry?: () => void;
  retryLabel?: string;
  children?: ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const cls = tone === "warn" ? "d-linebanner d-linebanner--warn" : "d-linebanner";
  return (
    <div className={`${cls} d-sw-notice`} role={tone === "warn" ? "alert" : "status"}>
      <Ic name={tone === "warn" ? "alert" : tone === "ok" ? "check" : "info"} size="sm" />
      <span className="sp">
        {t(messageKey, params)}
        {requestId ? (
          <>
            {" "}
            <Mono value={requestId} />
          </>
        ) : null}
      </span>
      {retry && retryLabel ? (
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {retryLabel}
        </button>
      ) : null}
      {children}
    </div>
  );
}

/** A record's facts as label and value pairs. */
export function Facts({
  rows,
}: Readonly<{ rows: ReadonlyArray<readonly [string, ReactNode] | null> }>): React.JSX.Element {
  return (
    <dl className="d-sw-facts">
      {rows
        .filter((r): r is readonly [string, ReactNode] => r !== null)
        .map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** A store checklist for a write (issue, pause): the caller's stores, with the field's error on each box. */
export function StoreChoices({
  legend,
  empty,
  stores,
  chosen,
  error,
  disabled,
  onChange,
}: Readonly<{
  legend: string;
  /** Said when the caller has no store to choose. */
  empty: string;
  stores: ScopeStores;
  chosen: readonly string[];
  error?: string;
  disabled: boolean;
  onChange: (next: string[]) => void;
}>) {
  const t = useT();
  const errId = useId();
  const toggle = (id: string) =>
    onChange(chosen.includes(id) ? chosen.filter((s) => s !== id) : [...chosen, id]);
  return (
    <fieldset className="d-sw-choices" disabled={disabled}>
      <legend>{legend}</legend>
      {stores.state === "loading" ? <p className="d-muted">{t("common.loading")}</p> : null}
      {stores.state === "error" ? (
        <NoticeLine
          messageKey="inventory.stores.loadFailed"
          retry={stores.retry}
          retryLabel={t("catalog.picker.retry")}
        />
      ) : null}
      {stores.state === "ready" && stores.rows.length === 0 ? (
        <p className="d-muted">{empty}</p>
      ) : null}
      {stores.rows.map((store) => (
        <label key={store.id} className="d-check">
          <input
            type="checkbox"
            // The error rides on each box, so the first-invalid focus lands here and reads it.
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errId : undefined}
            checked={chosen.includes(store.id)}
            onChange={() => toggle(store.id)}
          />
          <bdi dir="auto">{store.name ?? store.id}</bdi>
        </label>
      ))}
      {error ? (
        <p id={errId} className="d-sw-err">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

/** A choice of one, as radios in a fieldset: `[value, label, disabled?]`. */
export function ChoiceRadios<V extends string>({
  legend,
  name,
  value,
  options,
  disabled,
  onChange,
}: Readonly<{
  legend: string;
  name: string;
  value: V;
  options: ReadonlyArray<readonly [V, string, boolean?]>;
  disabled: boolean;
  onChange: (value: V) => void;
}>) {
  return (
    <fieldset className="d-sw-choices" disabled={disabled}>
      <legend>{legend}</legend>
      {options.map(([v, label, off]) => (
        <label key={v} className="d-check">
          <input
            type="radio"
            name={name}
            checked={value === v}
            disabled={off}
            onChange={() => onChange(v)}
          />
          <span>{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** Names read as one list in the page's language, with what the roster does not name. */
export function NameList({
  names,
  rest,
  locale,
}: Readonly<{ names: readonly string[]; rest?: string; locale: string }>) {
  const parts = rest ? [...names, rest] : [...names];
  return <bdi dir="auto">{new Intl.ListFormat(locale, { type: "unit" }).format(parts)}</bdi>;
}

/** What a paged list body needs of its read. */
interface PagedRead {
  isLoading: boolean;
  rows: readonly unknown[];
  hasMore: boolean;
  isFetchingNextPage: boolean;
  loadMore: () => void;
}

/**
 * A keyset-paged list: loading, the read error (a failed later page keeps the rows), the empty
 * words, the table, and "Load more".
 */
export function PagedBody({
  list,
  failure,
  empty,
  caption,
  loadMore,
  head,
  children,
}: Readonly<{
  list: PagedRead;
  /** The read's error, in catalog words, with a retry where one can help. */
  failure?: { messageKey: MessageKey; requestId?: string; retry?: () => void };
  empty: string;
  caption: string;
  loadMore: string;
  head: ReactNode;
  children: ReactNode;
}>) {
  const t = useT();
  if (list.isLoading) return <LoadingPanel label={t("common.loading")} height={160} />;
  const failed = failure ? (
    <div className="d-sw-pad">
      <NoticeLine
        messageKey={failure.messageKey}
        requestId={failure.requestId}
        retry={failure.retry}
        retryLabel={t("catalog.picker.retry")}
      />
    </div>
  ) : null;
  const more = list.hasMore ? (
    <div className="d-sw-pad">
      <Button onClick={list.loadMore} disabled={list.isFetchingNextPage}>
        {list.isFetchingNextPage ? t("common.loading") : loadMore}
      </Button>
    </div>
  ) : null;
  if (list.rows.length === 0) {
    if (failed) return failed;
    return (
      <>
        <p className="d-muted d-sw-pad">{empty}</p>
        {more}
      </>
    );
  }
  return (
    <>
      <ScrollRegion caption={caption}>
        <table className="d-table">
          <caption className="d-sr">{caption}</caption>
          <thead>
            <tr>{head}</tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </ScrollRegion>
      {failed}
      {more}
    </>
  );
}

/**
 * One write per press for a sheet form: a second press while the first is on its way (or while
 * the shared rate-limit window is open) sends nothing, and the panel is held while it runs.
 */
export function useSheetSubmit(formId: string) {
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const waiting = useRateLimit().active;
  const focusInvalid = useFocusFirstInvalid(formId);
  return {
    pending,
    waiting,
    focusInvalid,
    /** True when a press must send nothing. */
    blocked: () => inFlight.current || waiting,
    run: async (
      form: { track: (write: () => Promise<boolean>, thrown: () => void) => Promise<void> },
      write: () => Promise<boolean>,
      thrown: () => void,
    ) => {
      inFlight.current = true;
      setPending(true);
      try {
        await form.track(write, thrown);
      } finally {
        inFlight.current = false;
        setPending(false);
      }
    },
  };
}

/** One list filter: a label and a select of `[value, text]` pairs ("" is no filter). */
export function FilterSelect({
  label,
  value,
  options,
  onChange,
  className = "d-sw-filter",
}: Readonly<{
  label: string;
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  onChange: (value: string) => void;
  /** The workspace's own layout class (RT-1785: Books passes `d-books-sel`). */
  className?: string;
}>) {
  return (
    <label className={`d-input ${className}`}>
      <span className="d-muted">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** What every write sheet starts from: its copy, form id, draft and one-write-per-press submit. */
export function useWriteSheet<T>(draft: DraftRef, panel: string) {
  const c = panelCopyFor(useLocale());
  const formId = useId();
  const form = useDraftForm<T>(draft, panel);
  return { c, formId, form, ...useSheetSubmit(formId) };
}
