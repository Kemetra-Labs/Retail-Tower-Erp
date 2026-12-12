/**
 * RF-6 nested route registration (T009). Mounts inside the protected layout
 * route (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's context
 * gate (FR-006-005).
 *
 * RT-1750: the classic audit search moved to VNext Organization › Audit. The address stays,
 * behind the same guard, and sends the person there (VNext gates the view on the same `/audit`
 * nav entry).
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { PlOpsPage } from "@/shell/PlOpsPage";
import { Route } from "react-router";

export const rf6Routes = (
  <Route element={<PlOpsPage />}>
    <Route path="audit" element={<ClassicMoved to="/next/org/audit" />} />
  </Route>
);
