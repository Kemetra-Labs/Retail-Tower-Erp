/**
 * RT-727 ERPNext product-master reconciliation route registration. Mounts
 * inside the protected layout (`/` → ProtectedArea → AppShell → <Outlet/>),
 * behind RF-1's context gate. Pure additive registration. The API is the
 * authority on who may use it (a non-disclosing 404 otherwise); the page and
 * the sidebar entry mirror its roles (owner / tenant_admin).
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const ProductReconciliation = lazyPage(
  () => import("@/product-reconciliation/ProductReconciliation"),
  "ProductReconciliation",
);

export const productReconciliationRoutes = (
  <>
    <Route path="product-reconciliation" element={<ProductReconciliation />} />
    {/* RT-1750: a run's results are retired for VNext Books › Reconcile (the list stays classic). */}
    <Route
      path="product-reconciliation/runs/:runId"
      element={
        <ClassicMoved to={(p) => `/next/books/reconcile/${encodeURIComponent(p.runId ?? "")}`} />
      }
    />
  </>
);
