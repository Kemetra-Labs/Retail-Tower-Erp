import { ScopedNoAccess } from "@/auth/NoAccess";
import { ListHeaderBand } from "@/components/ListHeaderBand";
import { useT } from "@/i18n";
import { type PurchasingTab, TAB_KEY, tabsFor } from "@/lib/purchasingLogic";
import { useSignOut } from "@/shell/useSignOut";
/**
 * RT-1693 purchasing section: one sidebar destination with local tabs (UX-09: tabs absorb depth).
 * Gate first: no active tenant gives the scope prompt, a role with no purchasing tab gets NoAccess
 * and nothing is requested. The tabs mirror the contract's roles; the server stays the authority
 * and answers the non-disclosing 404 otherwise.
 *
 * RT-1750: suppliers, receipts and returns are retired for VNext Stock › Purchasing; their routes
 * redirect there (purchasingRoutes). Only supplier invoices and payments stay here until Books
 * (RT-1746). A role with neither (a store manager) is sent to VNext Purchasing.
 */
import { Link, Navigate, Outlet, useLocation } from "react-router";
import { type PurchasingScope, usePurchasingScope } from "./usePurchasing";
import "../shell/surface.css";
import "./purchasing.css";

export type PurchasingOutlet = PurchasingScope;

/** The tabs still on the classic console (RT-1750); the rest redirect to VNext. */
const CLASSIC_TABS: ReadonlySet<PurchasingTab> = new Set(["invoices", "payments"]);
const MOVED = /\/purchasing\/(suppliers|receipts|returns)\/?$/;

export function PurchasingLayout(): React.JSX.Element {
  const t = useT();
  const signOut = useSignOut();
  const scope = usePurchasingScope();
  const { pathname } = useLocation();
  const all = tabsFor(scope.role);
  const tabs = all.filter((tab) => CLASSIC_TABS.has(tab));

  if (!scope.tenantId) {
    return (
      <div className="surface pl-scope pl-ops">
        <p className="content__sub">{t("purchasing.scopePrompt")}</p>
      </div>
    );
  }
  if (all.length === 0) return <ScopedNoAccess onSignOut={signOut} />;
  // A retired tab's child route redirects to VNext.
  if (MOVED.test(pathname)) return <Outlet context={scope satisfies PurchasingOutlet} />;
  if (tabs.length === 0) return <Navigate to="/next/stock/purchasing" replace />;

  const current = tabs.find((tab) => pathname.endsWith(`/purchasing/${tab}`));
  if (!current) return <Navigate to={`/purchasing/${tabs[0]}`} replace />;

  return (
    <div className="surface pl-scope pl-ops">
      <ListHeaderBand
        group={t("shell.nav.section.stock")}
        title={t("purchasing.title")}
        subtitle={t.rich("purchasing.subtitle", { tenant: <bdi>{scope.tenantName}</bdi> })}
      />
      <nav className="purchasing__tabs" aria-label={t("purchasing.tabs.label")}>
        {tabs.map((tab) => (
          <Link
            key={tab}
            to={`/purchasing/${tab}`}
            className={tab === current ? "btn-primary" : "btn-secondary"}
            aria-current={tab === current ? "page" : undefined}
          >
            {t(TAB_KEY[tab])}
          </Link>
        ))}
      </nav>
      <Outlet context={scope satisfies PurchasingOutlet} />
    </div>
  );
}
