import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { canConfigurePolicy } from "@/lib/cashPolicyAccess";
import { useEffect, useRef } from "react";
import { Link, NavLink, Navigate, useParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { scopeLabel } from "../frame/scopeLabel";
import { OrgOfflinePrices } from "../offline-prices/OfflinePrices";
import { canEditOrgOffline } from "../offline-prices/logic";
import { Audit } from "../org/Audit";
import { Brand } from "../org/Brand";
import { CashPolicy } from "../org/CashPolicy";
import { Features } from "../org/Features";
import { Overview } from "../org/Overview";
import { Setup } from "../org/Setup";
import { Tax } from "../org/Tax";
import { WriteOffLimit } from "../org/WriteOffLimit";
import { type OrgCopy, useOrgCopy, viewLabelsOf } from "../org/copy";
import { type OrgView, orgViewAllowed, orgViewOf, orgViewsFor } from "../org/orgLogic";
import { useSettingsCopy } from "../org/settingsCopy";
import { ClassicLinks, useWorkspaceTitle } from "../workspace";
import { HeadTitle } from "./parts";
import "../org/org.css";

/**
 * RT-1788 the Organization workspace (RT-1749 design record). The footer workspace for tenant
 * settings and the audit log. O1 shipped Overview and the Audit log; O2 (RT-1790) adds the settings
 * views (read only; the writes stay on the classic screens until O3 to O6).
 * A view is listed only from the console destinations the role may open; a direct link to a view
 * the role cannot open shows why, never an empty page. A tenant switch returns to Overview.
 */
function Tabs({
  c,
  view,
  views,
  links,
}: Readonly<{ c: OrgCopy; view: OrgView; views: readonly OrgView[]; links: string[][] }>) {
  const label = viewLabelsOf(c);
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

/** A view the role may not open: why, never an empty page. */
function NoView({ c, view }: Readonly<{ c: OrgCopy; view: OrgView }>) {
  const s = useSettingsCopy();
  return (
    <Blocked
      title={c.noAccessTitle}
      body={view === "audit" ? c.auditNoAccess : s.settingsNoAccess}
    />
  );
}

/** One settings view or the audit log, for the active tenant (remounted on a tenant switch). */
function ViewBody({
  c,
  view,
  tenantId,
  tenantName,
}: Readonly<{
  c: OrgCopy;
  view: Exclude<OrgView, "overview">;
  tenantId: string;
  tenantName: string;
}>) {
  const { adapter } = useShell();
  const { context } = useActiveContextValue();
  const role = roleCodeOf(context);
  const storeId = context?.active_store?.id ?? null;
  switch (view) {
    case "setup":
      return (
        <Setup tenantId={tenantId} limited={adapter.scope.limited} allowed={adapter.allowedPaths} />
      );
    case "cash-policy":
      return (
        <CashPolicy
          tenantId={tenantId}
          tenantName={tenantName}
          canSeeStores={adapter.allowedPaths.has("/stores")}
          canPublish={canConfigurePolicy(role)}
        />
      );
    case "write-offs":
      // The raw role: `roleCodeOf` reads platform staff as owner, and only the merchant's own
      // owner changes this limit.
      return (
        <WriteOffLimit
          tenantId={tenantId}
          tenantName={tenantName}
          owner={context?.active_role_code === "owner"}
        />
      );
    case "offline-prices":
      return (
        <OrgOfflinePrices
          tenantId={tenantId}
          tenantName={tenantName}
          canEdit={canEditOrgOffline(role)}
        />
      );
    case "tax":
      return (
        <Tax
          tenantId={tenantId}
          tenantName={tenantName}
          owner={role === "owner"}
          allowed={adapter.allowedPaths}
        />
      );
    case "features":
      return (
        <Features
          access={{
            tenantId,
            tenantName,
            role,
            owner: role === "owner",
            ownerMember: context?.active_role_code === "owner",
            limited: adapter.scope.limited,
            activeStoreId: storeId,
          }}
        />
      );
    case "brand":
      return <Brand tenantId={tenantId} />;
    default:
      return <Audit c={c} tenantId={tenantId} tenantName={tenantName} storeId={storeId} />;
  }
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
  const viewLabel = viewLabelsOf(c)[view ?? "overview"];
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
          <NoView c={c} view={view} />
        ) : view === "overview" ? (
          <Overview
            c={c}
            tenantName={tenantName}
            roleLabel={adapter.roleLabel}
            scopeName={scopeName}
            views={views}
          />
        ) : (
          <ViewBody key={tenantId} c={c} view={view} tenantId={tenantId} tenantName={tenantName} />
        )}
      </div>
    </>
  );
}
