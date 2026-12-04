import { NoAccess } from "@/auth/NoAccess";
import { ListHeaderBand } from "@/components/ListHeaderBand";
import { useT } from "@/i18n";
import { useSignOut } from "@/shell/useSignOut";
/**
 * RT-1693 purchasing section: one sidebar destination with local tabs (UX-09: tabs absorb depth).
 * Gate first: no active tenant gives the scope prompt, a role with no purchasing tab gets NoAccess
 * and nothing is requested. The tabs mirror the contract's roles; the server stays the authority
 * and answers the non-disclosing 404 otherwise.
 */
import { Link, Navigate, Outlet, useLocation } from "react-router";
import { TAB_KEY, tabsFor } from "./purchasingLogic";
import { type PurchasingScope, usePurchasingScope } from "./usePurchasing";
import "../shell/surface.css";
import "./purchasing.css";

export type PurchasingOutlet = PurchasingScope;

export function PurchasingLayout(): React.JSX.Element {
  const t = useT();
  const signOut = useSignOut();
  const scope = usePurchasingScope();
  const { pathname } = useLocation();
  const tabs = tabsFor(scope.role);

  if (!scope.tenantId) {
    return (
      <div className="surface pl-scope pl-ops">
        <p className="content__sub">{t("purchasing.scopePrompt")}</p>
      </div>
    );
  }
  if (tabs.length === 0)
    return (
      <div className="pl-scope pl-ops">
        <NoAccess onSignOut={signOut} />
      </div>
    );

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
