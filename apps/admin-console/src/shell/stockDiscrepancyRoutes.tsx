/**
 * RT-178 ERPNext stock discrepancy route registration. Mounts inside the
 * protected layout (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's
 * context gate. Pure additive registration. The API is the authority on who
 * may read (non-disclosing 404 otherwise); the sidebar entry mirrors its roles.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { Route } from "react-router";

/** RT-1750: the classic stock discrepancy screens are retired for VNext Stock › Differences. */
export const stockDiscrepancyRoutes = (
  <>
    <Route path="stock-discrepancies" element={<ClassicMoved to="/next/stock/diff" />} />
    <Route
      path="stock-discrepancies/:storeId"
      element={
        <ClassicMoved to={(p) => `/next/stock/diff/${encodeURIComponent(p.storeId ?? "")}`} />
      }
    />
  </>
);
