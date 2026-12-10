import { type MessageKey, useT } from "@/i18n";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";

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
