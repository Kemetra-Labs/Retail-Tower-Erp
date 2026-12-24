/**
 * RT-587 sales route registration (spec 012). Mounts inside the protected
 * layout (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's context
 * gate. Pure additive registration. The API is the authority on who may read
 * (non-disclosing 404 otherwise); the sidebar entry mirrors its roles.
 * RT-821: the daily received-sales report is a Sales sibling (RT-751 D6),
 * reached from the Sales screen, not from its own sidebar entry (UX-09).
 * RT-1020: the Reports index (`/reports`) is the one sidebar entry that lists
 * it, with the review screens and the proposed reports.
 * RT-1054: the sales-by-store report (`/sales-by-store`) is listed there too.
 * RT-1750: those classic screens and posting health are retired; their addresses go to VNext Insights.
 * RT-1835: lost demand never had a classic screen; its navigator address opens VNext Insights.
 * RT-1838: nor did cashier exceptions; `/cashier-exceptions` opens VNext Insights too.
 * RTV-144: so does `/cash-differences`.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const SaleDetail = lazyPage(() => import("@/sales/SaleDetail"), "SaleDetail");
const SaleList = lazyPage(() => import("@/sales/SaleList"), "SaleList");

export const saleRoutes = (
  <>
    <Route path="sales" element={<SaleList />} />
    <Route path="sales/:saleRef" element={<SaleDetail />} />
    <Route path="reports" element={<ClassicMoved to="/next/insights" />} />
    <Route path="sales-daily" element={<ClassicMoved to="/next/insights/daily" />} />
    <Route path="sales-by-store" element={<ClassicMoved to="/next/insights/stores" />} />
    <Route path="posting-health" element={<ClassicMoved to="/next/insights/posting" />} />
    <Route path="lost-demand" element={<ClassicMoved to="/next/insights/lost-demand" />} />
    <Route
      path="cashier-exceptions"
      element={<ClassicMoved to="/next/insights/cashier-exceptions" />}
    />
    <Route
      path="cash-differences"
      element={<ClassicMoved to="/next/insights/cash-differences" />}
    />
  </>
);
