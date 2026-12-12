/**
 * RT-1708 phase 5: the Premium Living layout route for the Settings area and the tenant screens
 * the earlier phases left on the legacy look (tenants, stores, users, audit, devices, the offer
 * editor, unknown items, alerts, search, account, the import and edit pages; RT-1750 retired the
 * vouchers, payer accounts, offers list and brands screens for VNext).
 *
 * It renders the scoped pair (`pl-scope pl-ops`, plus the `pl-page` marker that limits the phase 5
 * stylesheet to these routes) around the route's `<Outlet />`, so the roles, the ivory canvas and
 * the scoped layers reach the page in EVERY state it can show: the lazy-load fallback, loading,
 * empty, error, no-access and the scope prompt are all children of this element. Nothing here
 * reads data, decides a gate or changes a route path; a route's own element, guards and errors are
 * exactly as before. Phases 1 to 4 and the Products screens carry the pair on their own surface and
 * are not wrapped (a double wrapper would add the ops layer to Products).
 */
import { Outlet } from "react-router";

export function PlOpsPage(): React.JSX.Element {
  return (
    <div className="pl-scope pl-ops pl-page">
      <Outlet />
    </div>
  );
}
