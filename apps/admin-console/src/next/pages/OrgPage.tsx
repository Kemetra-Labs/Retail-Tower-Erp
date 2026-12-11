import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useEffect, useRef } from "react";
import { Link, NavLink, Navigate, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { scopeLabel } from "../frame/scopeLabel";
import { Audit } from "../org/Audit";
import { Overview } from "../org/Overview";
import { type OrgCopy, useOrgCopy } from "../org/copy";
import { type OrgView, orgViewAllowed, orgViewOf, orgViewsFor } from "../org/orgLogic";
import { ClassicLinks, useWorkspaceTitle } from "../workspace";
import { HeadTitle } from "./parts";
import "../org/org.css";

/**
 * RT-1788 the Organization workspace (RT-1749 design record). The footer workspace for tenant
 * settings and the audit log. O1 ships Overview and the Audit log; the settings views come in O2.
 * A view is listed only from the console destinations the role may open; a direct link to a view
 * the role cannot open shows why, never an empty page. A tenant switch returns to Overview.
 */
function Tabs({
  c,
  view,
  views,
  links,
}: Readonly<{ c: OrgCopy; view: OrgView; views: readonly OrgView[]; links: string[][] }>) {
  const label: Record<OrgView, string> = { overview: c.tOverview, audit: c.tAudit };
  return (
    <nav className="d-tabs d-org-tabs" aria-label={c.views}>
      {views.map((id) => (
        <NavLink
          key={id}
          to={id === "overview" ? "/next/org" : `/next/org/${id}`}
          end
          aria-current={view === id ? "page" : undefined}
        >
          {label[id]}
        </NavLink>
      ))}
      <ClassicLinks className="d-org-classic" label={c.classic} links={links} />
    </nav>
  );
}

function Blocked({
  title,
  body,
  action,
}: Readonly<{ title: string; body: string; action?: React.ReactNode }>) {
  return (
    <section className="d-panel">
      <div className="d-empty">
        <h3>{title}</h3>
        <p>{body}</p>
        {action}
      </div>
    </section>
  );
}

/** No active tenant: a prompt, with the tenant picker when the role can open it. */
function NoTenant({ c, canChoose }: Readonly<{ c: OrgCopy; canChoose: boolean }>) {
  const action = canChoose ? (
    <Link className="d-btn d-btn--sm" to="/tenants">
      {c.chooseTenant}
    </Link>
  ) : null;
  return <Blocked title={c.noTenantTitle} body={c.noTenantBody} action={action} />;
}

/**
 * A tenant switch after the page opened sends the person back to Overview (section 3.2). It is
 * decided during render, so no view (and no audit read) ever runs under the new tenant with the old
 * tenant's URL.
 */
function useTenantMoved(tenantId: string | null): boolean {
  const first = useRef(tenantId);
  const moved = first.current !== tenantId;
  useEffect(() => {
    first.current = tenantId;
  }, [tenantId]);
  return moved;
}

export default function OrgPage(): React.JSX.Element {
  const c = useOrgCopy();
  const shell = useCopy();
  const { adapter } = useShell();
  const { context } = useActiveContextValue();
  const { view: urlView, item } = useParams();
  const tenant = context?.active_tenant ?? null;
  const tenantId = tenant?.id ?? null;
  const tenantMoved = useTenantMoved(tenantId);
  const view = orgViewOf(urlView);
  const views = orgViewsFor(adapter.allowedPaths);
  const viewLabel = view === "audit" ? c.tAudit : c.tOverview;
  useWorkspaceTitle(c.title, viewLabel, true);

  if (tenantMoved) return <Navigate to="/next/org" replace />;
  // An unknown view or a deeper level is a stale link: back to Overview / the view.
  if (view === null) return <Navigate to="/next/org" replace />;
  if (item !== undefined) return <Navigate to={`/next/org/${view}`} replace />;

  const links = [
    ["/settings", c.linkSettings],
    ["/audit", c.linkAudit],
  ].filter(([to]) => adapter.allowedPaths.has(to));
  const scopeName = scopeLabel(adapter.scope, shell).name;
  const tenantName = tenant?.name ?? adapter.tenantName;

  return (
    <>
      <div className="d-wshead">
        <HeadTitle title={c.title} showing={shell.showing} scopeName={scopeName} />
      </div>
      <Tabs c={c} view={view} views={views} links={links} />
      <div className="d-org-body">
        {tenantId === null ? (
          <NoTenant c={c} canChoose={adapter.allowedPaths.has("/tenants")} />
        ) : !orgViewAllowed(view, adapter.allowedPaths) ? (
          <Blocked title={c.noAccessTitle} body={c.auditNoAccess} />
        ) : view === "audit" ? (
          <Audit
            key={tenantId}
            c={c}
            tenantId={tenantId}
            tenantName={tenantName}
            storeId={context?.active_store?.id ?? null}
          />
        ) : (
          <Overview
            c={c}
            tenantName={tenantName}
            roleLabel={adapter.roleLabel}
            scopeName={scopeName}
            views={views}
          />
        )}
      </div>
    </>
  );
}
