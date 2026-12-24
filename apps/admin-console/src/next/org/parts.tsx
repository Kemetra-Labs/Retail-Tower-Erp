import { Money, useT } from "@/i18n";
import type { CashVariancePolicyValue } from "@/lib/cash-variance-policy-queries";
import { useState } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { Field, TextInput } from "../ui";
import { useOrgCopy } from "./copy";
import type { SettingsCopy } from "./settingsCopy";

/**
 * RT-1788/RT-1790 small parts the Organization views share: a labelled value, a copyable request
 * id, the state of a settings read (loading, not available, failed with its request id and a retry)
 * and the link to the classic screen that still owns a change.
 */
export function Line({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="d-org-kv">
      <dt className="d-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function CopyRef({ value }: Readonly<{ value: string }>) {
  const c = useOrgCopy();
  const [done, setDone] = useState(false);
  return (
    <span className="d-org-ref">
      <bdi dir="ltr" className="d-mono">
        {value}
      </bdi>
      <button
        type="button"
        className="d-btn d-btn--sm"
        onClick={() => {
          // "Copied" only after the write succeeded; the id stays visible to copy by hand.
          navigator.clipboard?.writeText(value).then(
            () => setDone(true),
            () => setDone(false),
          );
        }}
      >
        {done ? c.copied : c.copy}
      </button>
      <output className="d-sr">{done ? c.copied : ""}</output>
    </span>
  );
}

/** A settings read that has nothing to show yet: loading, not available here, or failed. */
export type ReadIssue =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; status: number; requestId?: string };

/** The common read result shape (`ok`, the non-disclosing `unavailable`, or `error`) as an issue. */
export function issueOfResult(
  isLoading: boolean,
  read:
    | { kind: "ok" }
    | { kind: "unavailable" }
    | { kind: "error"; status: number; requestId?: string }
    | undefined,
): ReadIssue | null {
  if (isLoading || !read) return { kind: "loading" };
  if (read.kind === "ok") return null;
  return read.kind === "unavailable"
    ? read
    : { kind: "error", status: read.status, requestId: read.requestId };
}

const NO_RETRY = new Set([401, 403, 429]);

function failText(s: SettingsCopy, section: string, status: number): string {
  if (status === 401) return s.sessionExpired;
  if (status === 403) return s.forbidden;
  if (status === 429) return s.rateLimited;
  return s.failed(section);
}

export function ReadLine({
  s,
  section,
  issue,
  onRetry,
}: Readonly<{ s: SettingsCopy; section: string; issue: ReadIssue; onRetry: () => void }>) {
  const c = useOrgCopy();
  if (issue.kind === "loading") {
    return (
      <output className="d-org-loading d-muted" aria-busy="true">
        {s.loading(section)}
      </output>
    );
  }
  // The non-disclosing 404: "not available here", never "not found".
  if (issue.kind === "unavailable") return <p className="d-muted">{s.unavailable}</p>;
  return (
    <div className="d-today-readerr" role="alert">
      <Ic name="alert" size="sm" />
      <span>
        {failText(s, section, issue.status)}
        {issue.requestId ? (
          <>
            {" "}
            {c.requestId}: <CopyRef value={issue.requestId} />
          </>
        ) : null}
      </span>
      {/* No retry: a session, access or rate-limit answer would only repeat (plan §1, §3.2). */}
      {NO_RETRY.has(issue.status) ? null : (
        <button type="button" className="d-btn d-btn--sm" onClick={onRetry}>
          {c.retry}
        </button>
      )}
    </div>
  );
}

/** A user id as a name when the people directory has one, else the id as machine data. */
export function Person({
  id,
  names,
}: Readonly<{ id: string | null | undefined; names: ReadonlyMap<string, string> }>) {
  if (!id) return <>—</>;
  const name = names.get(id.toLowerCase());
  return name ? (
    <bdi>{name}</bdi>
  ) : (
    <bdi dir="ltr" className="d-mono">
      {id}
    </bdi>
  );
}

/** The classic screen that still owns the change (O3 to O6 bring the writes to VNext). */
export function ClassicChange({ s, to }: Readonly<{ s: SettingsCopy; to: string }>) {
  return (
    <Link className="d-btn d-btn--sm d-org-classiclink" to={to}>
      {s.changeClassic}
      <Ic name="arrow" size="sm" flip />
    </Link>
  );
}

/** A settings panel: a heading, then the read's issue or its body. */
export function SettingsPanel({
  id,
  title,
  children,
}: Readonly<{ id: string; title: string; children: React.ReactNode }>) {
  return (
    <section id={id} className="d-panel d-org-setting" aria-labelledby={`${id}-h`}>
      <div className="d-panel__h">
        <h2 id={`${id}-h`}>{title}</h2>
      </div>
      <div className="d-org-setting__body">{children}</div>
    </section>
  );
}

/** `none`, or `limit` with the amount and currency, in the classic catalog's words. */
export function PolicyValue({ value }: Readonly<{ value: CashVariancePolicyValue }>) {
  const t = useT();
  const amount = value.mode === "limit" ? value.limitAmount : undefined;
  const words =
    amount === undefined
      ? t("cashPolicy.value.none")
      : t.rich("cashPolicy.value.limit", {
          amount: <Money value={amount} currency={value.currencyCode} />,
        });
  return <span>{words}</span>;
}

/** A write's answer above a sheet's form: the words, then the code and the request id if any. */
export function WriteLine({
  text,
  code,
  requestId,
}: Readonly<{ text: string; code?: string; requestId?: string }>) {
  return (
    <div className="d-linebanner d-linebanner--warn" role="alert">
      <Ic name="alert" size="sm" />
      <span className="sp">
        {text}
        {code ? (
          <>
            {" "}
            <bdi dir="ltr" className="d-mono">
              ({code})
            </bdi>
          </>
        ) : null}
        {requestId ? (
          <>
            {" "}
            <CopyRef value={requestId} />
          </>
        ) : null}
      </span>
    </div>
  );
}

/** The value a sheet needs could not be read again: nothing is sent until it is. */
export function RereadLine({
  text,
  retry,
  onRetry,
}: Readonly<{ text: string; retry: string; onRetry: () => void }>) {
  return (
    <div className="d-linebanner d-linebanner--warn" role="alert">
      <Ic name="alert" size="sm" />
      <span className="sp">{text}</span>
      <button type="button" className="d-btn d-btn--sm" onClick={onRetry}>
        {retry}
      </button>
    </div>
  );
}

/**
 * The last value that was not undefined. A read that answers failures as data drops its setting on a
 * failed re-read; an open sheet keeps the last good one (and says it could not be read again).
 */
export function useLastRead<T>(value: T | undefined): T | undefined {
  const [last, setLast] = useState(value);
  if (value !== undefined && value !== last) setLast(value);
  return value ?? last;
}

/** A side-sheet form's text field: a label, a hint, its error, and a free-text or decimal input. */
export function SheetText({
  label,
  hint,
  error,
  value,
  disabled,
  decimal = false,
  onChange,
}: Readonly<{
  label: string;
  hint?: string;
  error?: string;
  value: string;
  disabled: boolean;
  /** An amount: a decimal keypad, always left to right. */
  decimal?: boolean;
  onChange: (value: string) => void;
}>) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(f) => (
        <TextInput
          id={f.id}
          aria-describedby={f.describedBy}
          invalid={f.invalid}
          value={value}
          disabled={disabled}
          inputMode={decimal ? "decimal" : undefined}
          dir={decimal ? "ltr" : "auto"}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}
