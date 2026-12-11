import { Suspense, lazy, useEffect } from "react";
import { Link, Navigate, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { scopeLabel } from "../frame/scopeLabel";
import { Ic } from "../icons";
import { EmptyState, Pill } from "../ui";
import { type WorkspaceId, workspaceById } from "../workspaces";

// RT-1721: Today is its own lazy chunk, so none of its code is in the frame chunk.
const TodayPage = lazy(() => import("./TodayPage"));
// RT-1729: so is Sales.
const SalesPage = lazy(() => import("./SalesPage"));
// RT-1733: and Stock.
const StockPage = lazy(() => import("./StockPage"));
// RT-1735: and Products.
const ProductsPage = lazy(() => import("./ProductsPage"));
// RT-1779: and Stores & team.
const NetworkPage = lazy(() => import("./NetworkPage"));

/**
 * RT-1717: the page every workspace route renders until its own issue builds it. It is a real,
 * navigable page of the shell (title, scope note, the console screens it will replace), not a
 * mock-up. A workspace the role is not offered shows the access state, not an empty frame.
 */
export function WorkspacePage(): React.JSX.Element {
  const c = useCopy();
  const { workspace, sub } = useParams();
  const { adapter, workspaces } = useShell();
  const id: WorkspaceId = (workspace as WorkspaceId | undefined) ?? "today";
  const def = workspaceById(id);
  const offered = workspaces.some((w) => w.id === id);
  const label = def ? c[def.label] : c.today;

  // A route change names the document (the shell moves focus to the content, for every VNext page).
  useEffect(() => {
    document.title = `${offered ? label : c.noAccessTitle} · ${c.previewTitle}`;
  }, [label, offered, c.noAccessTitle, c.previewTitle]);

  // A name that is no workspace is a stale link: send it to Today rather than show a dead page.
  if (!def) return <Navigate to="/next" replace />;
  // RT-1753: only Stock has a fourth level (a store's count session); elsewhere it is a stale link.
  if (sub !== undefined && id !== "stock") return <Navigate to="/next" replace />;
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

  if (id === "today") {
    return (
      <Suspense fallback={<output className="d-sr">{c.previewTitle}</output>}>
        <TodayPage />
      </Suspense>
    );
  }

  if (id === "sales") {
    return (
      <Suspense fallback={<output className="d-sr">{c.previewTitle}</output>}>
        <SalesPage />
      </Suspense>
    );
  }

  if (id === "products") {
    return (
      <Suspense fallback={<output className="d-sr">{c.previewTitle}</output>}>
        <ProductsPage />
      </Suspense>
    );
  }

  if (id === "stock") {
    return (
      <Suspense fallback={<output className="d-sr">{c.previewTitle}</output>}>
        <StockPage />
      </Suspense>
    );
  }

  if (id === "network") {
    return (
      <Suspense fallback={<output className="d-sr">{c.previewTitle}</output>}>
        <NetworkPage />
      </Suspense>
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
              {c.showing}: <bdi>{scopeLabel(adapter.scope, c).name}</bdi>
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
        </div>
      </section>
    </>
  );
}
