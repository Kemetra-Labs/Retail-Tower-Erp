/**
 * RT-560 ERP connection & sync status route registration (spec 016 Phase A).
 * Mounts inside the protected layout (`/` → ProtectedArea → AppShell →
 * <Outlet/>), behind RF-1's context gate. Pure additive registration. The API
 * is the authority on who may read; the page and the sidebar entry mirror its
 * roles (owner / tenant_admin).
 *
 * RT-725 added the ERPNext item and warehouse mappings as a child of the same
 * area; RT-1750 moved them to VNext Books › Links, and the old path redirects.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const ErpStatus = lazyPage(() => import("@/erp-status/ErpStatus"), "ErpStatus");

export const erpStatusRoutes = (
  <>
    <Route path="erp-connection" element={<ErpStatus />} />
    {/* RT-1750: the classic mappings screen is retired for VNext Books › Links. */}
    <Route path="erp-connection/mappings" element={<ClassicMoved to="/next/books/links" />} />
  </>
);
