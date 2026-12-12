/**
 * RF-2 nested route registration (T009). These routes mount inside the
 * protected layout route (`/` → ProtectedArea → AppShell → <Outlet/>), so they
 * sit behind RF-1's context gate with no new public route. Added incrementally
 * as each surface lands under TDD:
 *   - tenant surfaces (SF-T1/T2/T3) — Phase 3  ✓
 *   - store surfaces (SF-S1/S2/S3) — Phase 4  ✓
 *
 * Kept as a single fragment so route registration is one reviewable seam, not
 * scattered edits across App.tsx per surface.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { PlOpsPage } from "@/shell/PlOpsPage";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const StoreDetail = lazyPage(() => import("@/stores/StoreDetail"), "StoreDetail");
const TenantBrandingPage = lazyPage(
  () => import("@/branding/TenantBrandingPage"),
  "TenantBrandingPage",
);
const TenantDetail = lazyPage(() => import("@/tenants/TenantDetail"), "TenantDetail");
const TenantFormRoute = lazyPage(() => import("@/tenants/TenantFormRoute"), "TenantFormRoute");
const TenantList = lazyPage(() => import("@/tenants/TenantList"), "TenantList");

export const rf2Routes = (
  <Route element={<PlOpsPage />}>
    <Route path="tenants" element={<TenantList />} />
    <Route path="tenants/new" element={<TenantFormRoute mode="create" />} />
    <Route path="tenants/:tenantId" element={<TenantDetail />} />
    <Route path="tenants/:tenantId/edit" element={<TenantFormRoute mode="edit" />} />
    {/* RT-474: the tenant logo page (owner / tenant_admin of the active tenant). */}
    <Route path="tenants/:tenantId/branding" element={<TenantBrandingPage />} />
    {/* RT-1750: the store list, create and edit moved to VNext Stores & team. The store page stays
        (store deletion, the shift variance policy and the open-shifts link are not in VNext yet). */}
    <Route path="stores" element={<ClassicMoved to="/next/network/stores" />} />
    <Route
      path="stores/new"
      element={<ClassicMoved to="/next/network/stores" add={{ panel: "store-new" }} />}
    />
    <Route path="stores/:storeId" element={<StoreDetail />} />
    <Route
      path="stores/:storeId/edit"
      element={
        <ClassicMoved
          to={(p) => `/next/network/stores/${encodeURIComponent(p.storeId ?? "")}`}
          add={{ panel: "store-edit" }}
        />
      }
    />
  </Route>
);
