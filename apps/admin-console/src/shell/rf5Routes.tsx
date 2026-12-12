/**
 * RF-5 nested route registration (T015). Mounts inside the protected layout
 * route (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's context
 * gate. The public accept-invitation route (SF5-4) is NOT here — it registers in
 * App.tsx alongside `/signin`, outside the gate (`security: []`).
 *
 * One reviewable seam per slice (sibling of rf2Routes).
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { PlOpsPage } from "@/shell/PlOpsPage";
import { Route } from "react-router";

/** RT-1750: the team list moved to VNext Stores & team › Team. */
export const rf5Routes = (
  <Route element={<PlOpsPage />}>
    <Route path="operators" element={<ClassicMoved to="/next/network/team" />} />
  </Route>
);
