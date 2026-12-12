/**
 * RT-1601 redistribution proposals route registration. Mounts inside the protected layout route
 * (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's context gate, under the Inventory
 * section (the Inventory nav entry stays selected by its prefix match). Each page owns its
 * no-active-tenant prompt and its role gate; Backend-Core answers the non-disclosing 404 otherwise.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { Route } from "react-router";

/** RT-1750: the classic redistribution list and proposal are retired for VNext Stock. */
export const redistributionRoutes = (
  <>
    <Route
      path="inventory/redistribution"
      element={<ClassicMoved to="/next/stock/redistribution" />}
    />
    <Route
      path="inventory/redistribution/:proposalId"
      element={
        <ClassicMoved
          to={(p) => `/next/stock/redistribution/${encodeURIComponent(p.proposalId ?? "")}`}
        />
      }
    />
  </>
);
