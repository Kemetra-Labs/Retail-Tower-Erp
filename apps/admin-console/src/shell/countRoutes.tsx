/**
 * RT-1425 Count Session route registration. Mounts inside the protected layout
 * behind RF-1's context gate, beside the inventory routes it hangs off: a store's
 * counts (list and open) and one session. The API is the authority on who may use
 * them (non-disclosing 404 outside the caller's stores); the pages mirror the
 * inventory read roles.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const CountSessionDetail = lazyPage(
  () => import("@/count-sessions/CountSessionPage"),
  "CountSessionDetail",
);

export const countRoutes = (
  <>
    {/* RT-1750: a store's count list is retired for VNext Stock › Counts; the session page stays
        classic (late findings and ERP posting are only there). */}
    <Route
      path="inventory/stores/:storeId/counts"
      element={
        <ClassicMoved to={(p) => `/next/stock/counts/${encodeURIComponent(p.storeId ?? "")}`} />
      }
    />
    <Route path="inventory/stores/:storeId/counts/:sessionId" element={<CountSessionDetail />} />
  </>
);
