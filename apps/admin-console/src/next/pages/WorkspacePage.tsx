import { useEffect } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { EmptyState, Pill } from "../ui";
import { type WorkspaceId, workspaceById } from "../workspaces";

/**
 * RT-1717: the page every workspace route renders until its own issue builds it. It is a real,
 * navigable page of the shell (title, scope note, the console screens it will replace), not a
 * mock-up. A workspace the role is not offered shows the access state, not an empty frame.
 */
export function WorkspacePage(): React.JSX.Element {
  const c = useCopy();
  const { workspace } = useParams();
  const { adapter, workspaces } = useShell();
  const id: WorkspaceId = (workspace as WorkspaceId | undefined) ?? "today";
  const def = workspaceById(id);
  const offered = workspaces.some((w) => w.id === id);
  const label = def ? c[def.label] : c.today;
  const { pathname } = useLocation();

  // A route change names the document and moves focus to the content (keyboard and screen-reader users).
  useEffect(() => {
    document.title = `${offered ? label : c.noAccessTitle} · ${c.previewTitle}`;
    const main = document.getElementById("d-main");
    if (main && main !== document.activeElement && pathname) main.focus({ preventScroll: true });
  }, [label, offered, c.noAccessTitle, c.previewTitle, pathname]);

  // A name that is no workspace is a stale link: send it to Today rather than show a dead page.
  if (!def) return <Navigate to="/next" replace />;
  if (!offered) {
    return (
      <>
        <div className="d-wshead">
          <div>
            <h1>{c.noAccessTitle}</h1>
          </div>
        </div>
        <EmptyState title={c.noAccessTitle} action={null}>
          {c.noAccessBody}
        </EmptyState>
      </>
    );
  }

  const here = adapter.destinations.filter((d) => def.replaces.includes(d.to));
  return (
    <>
      <div className="d-wshead">
        <div>
          <h1>{label}</h1>
          <div className="sub">
            <span className="d-scopenote">
              {c.showing}: <bdi>{adapter.scope.storeName ?? c.allStores}</bdi>
            </span>
            <Pill kind="unknown">{c.notBuilt}</Pill>
          </div>
        </div>
      </div>
      <section className="d-panel" aria-labelledby="d-prev-h">
        <div className="d-panel__h">
          <h2 id="d-prev-h">{c.previewTitle}</h2>
          <span className="m">{c.previewBadge}</span>
        </div>
        <div style={{ padding: "0 var(--d-5) var(--d-5)", display: "grid", gap: "var(--d-4)" }}>
          <p>{c.previewBody}</p>
          {here.length > 0 ? (
            <ul style={{ display: "grid", gap: 4 }} aria-label={c.classicLink}>
              {here.map((d) => (
                <li key={d.to}>
                  <Link className="d-btn d-btn--text" to={d.to}>
                    {d.label}
                    <Ic name="arrow" size="sm" flip />
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          {id === "today" ? (
            <div>
              <Link className="d-btn" to="/next/components">
                <Ic name="grid" />
                {c.foundation}
              </Link>
            </div>
          ) : null}
        </div>
      </section>
    </>
  );
}
