import { formatEvidenceTime, useT } from "@/i18n";
import { auditActionLabelKey } from "@/lib/auditActionLabel";
import type { AuditRow } from "@/lib/useAuditSearch";
import { useEffect, useRef, useState } from "react";
import { Ic } from "../icons";
import { isSheet, useSheetContainment } from "../today/RecordPanel";
import { trapTab } from "../ui";
import type { OrgCopy } from "./copy";

/**
 * RT-1788 the audit record panel (RT-1749 section 3.1). It shows the row already loaded and never
 * fetches: there is no single-event read (gap G2). An id that is not in the loaded pages (an old
 * link, a reload) says so. `metadata` is untrusted: every key and value renders as text, never as
 * HTML or a link. An end-edge inspector on a desktop, a full-height sheet below 1024px.
 */
interface Props {
  c: OrgCopy;
  row: AuditRow | null;
  actor: string;
  store: string;
  onClose: () => void;
}

function Line({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="d-org-kv">
      <dt className="d-muted">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function CopyRef({ c, value }: Readonly<{ c: OrgCopy; value: string }>) {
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
          void navigator.clipboard?.writeText(value);
          setDone(true);
        }}
      >
        {done ? c.copied : c.copy}
      </button>
      <output className="d-sr">{done ? c.copied : ""}</output>
    </span>
  );
}

/** A metadata value as text: strings as they are, anything else as JSON. */
export function metaText(v: unknown): string {
  return typeof v === "string" ? v : (JSON.stringify(v) ?? "");
}

function Body({ c, row, actor, store }: Readonly<Omit<Props, "onClose"> & { row: AuditRow }>) {
  const t = useT();
  const key = auditActionLabelKey(row);
  const meta = Object.entries(row.metadata ?? {});
  return (
    <>
      <dl className="d-org-kvs">
        <Line label={c.time}>
          <bdi dir="ltr" className="d-num">
            {formatEvidenceTime(row.occurred_at)}
          </bdi>
        </Line>
        <Line label={c.actionCol}>
          {key ? <span className="d-org-actlabel">{t(key)}</span> : null}
          <bdi dir="ltr" className="d-mono">
            {row.action}
          </bdi>
        </Line>
        <Line label={c.actorCol}>
          <bdi>{actor}</bdi>
          {row.actor_user_id ? (
            <bdi dir="ltr" className="d-mono d-org-sub">
              {row.actor_user_id}
            </bdi>
          ) : null}
        </Line>
        <Line label={c.storeCol}>
          <bdi>{store}</bdi>
          {row.store_id ? (
            <bdi dir="ltr" className="d-mono d-org-sub">
              {row.store_id}
            </bdi>
          ) : null}
        </Line>
        <Line label={c.targetCol}>
          {row.target_type ? (
            <bdi dir="ltr" className="d-mono">{`${row.target_type} · ${row.target_id ?? "—"}`}</bdi>
          ) : (
            "—"
          )}
        </Line>
        <Line label={c.requestId}>
          {row.request_id ? <CopyRef c={c} value={row.request_id} /> : "—"}
        </Line>
      </dl>
      <section aria-labelledby="d-org-meta-h">
        <h3 id="d-org-meta-h" className="d-org-h3">
          {c.metadata}
        </h3>
        {meta.length === 0 ? (
          <p className="d-muted">{c.noMetadata}</p>
        ) : (
          <dl className="d-org-meta">
            {meta.map(([k, v]) => (
              <div key={k}>
                <dt>
                  <bdi dir="ltr" className="d-mono">
                    {k}
                  </bdi>
                </dt>
                <dd>
                  <bdi dir="ltr" className="d-mono">
                    {metaText(v)}
                  </bdi>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>
    </>
  );
}

export function AuditRecord({ c, row, actor, store, onClose }: Readonly<Props>): React.JSX.Element {
  const ref = useRef<HTMLElement>(null);
  // Opening the panel moves focus into it; closing returns it to the row that opened it.
  useEffect(() => {
    // The row link that opened the panel is the current one now; it loses that mark on close.
    // From a deep link no row is marked (or the row isn't loaded): fall back to the results heading.
    const opener =
      document.querySelector<HTMLElement>(`a[aria-current="true"].d-org-rowlink`) ??
      document.getElementById("d-org-audit-h");
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useSheetContainment(ref);
  // Escape closes; as a sheet, Tab stays inside the panel.
  const onKey = (e: React.KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    } else if (e.key === "Tab" && isSheet()) {
      trapTab(e.currentTarget, e.nativeEvent);
    }
  };
  return (
    <aside
      ref={ref}
      className="d-insp d-org-panel"
      aria-labelledby="d-org-panel-h"
      tabIndex={-1}
      onKeyDown={onKey}
    >
      <div className="d-insp__h">
        <h2 id="d-org-panel-h">{c.record}</h2>
        <span className="sp" />
        <button
          type="button"
          className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
          aria-label={c.close}
          onClick={onClose}
        >
          <Ic name="x" size="sm" />
        </button>
      </div>
      <div className="d-insp__b">
        {row ? (
          <Body c={c} row={row} actor={actor} store={store} />
        ) : (
          <p className="d-muted">{c.notLoaded}</p>
        )}
      </div>
    </aside>
  );
}
