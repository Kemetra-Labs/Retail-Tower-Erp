import { LandingGate } from "@/shell/HomeRoute";
import { PlOpsPage } from "@/shell/PlOpsPage";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const AlertsPage = lazyPage(() => import("@/alerts/AlertsPage"), "AlertsPage");

export const alertsRoutes = (
  <Route element={<PlOpsPage />}>
    <Route
      path="alerts"
      element={
        <LandingGate>
          <AlertsPage />
        </LandingGate>
      }
    />
  </Route>
);
