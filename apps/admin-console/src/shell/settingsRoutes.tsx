/**
 * RF-7 (spec 016) route registration: the Settings destination at `/settings`.
 *
 * RT-1750: the classic Settings hub moved to VNext Organization (cash policy, tax, features and
 * brand). The address stays, behind the same guard, and sends the person there (VNext gates the
 * views on the same `/settings` nav entry). The logo upload stays on the classic branding page,
 * linked from VNext Brand.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { PlOpsPage } from "@/shell/PlOpsPage";
import { Route } from "react-router";

export const settingsRoutes = (
  <Route element={<PlOpsPage />}>
    <Route path="settings" element={<ClassicMoved to="/next/org" />} />
  </Route>
);
