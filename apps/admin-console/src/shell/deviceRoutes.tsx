/**
 * RT-371 device registry route registration (RT-372 adds the pending pairing codes). Mounts inside the protected
 * layout (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's context
 * gate. Pure additive registration. The API is the authority on who may read
 * (non-disclosing 404 otherwise); the sidebar entry mirrors its roles.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { PlOpsPage } from "@/shell/PlOpsPage";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const DownloadPos = lazyPage(() => import("@/devices/DownloadPos"), "DownloadPos");

/**
 * RT-1750: the device list, device page and pairing codes moved to VNext Stores & team; their
 * addresses redirect (`?store=`, `?state=` and `?tab=` keep their names). Download POS stays (D6).
 */
export const deviceRoutes = (
  <Route element={<PlOpsPage />}>
    <Route path="devices" element={<ClassicMoved to="/next/network/devices" />} />
    <Route path="devices/pairing-codes" element={<ClassicMoved to="/next/network/pairing" />} />
    <Route path="devices/download-pos" element={<DownloadPos />} />
    <Route
      path="devices/:deviceId"
      element={
        <ClassicMoved to={(p) => `/next/network/devices/${encodeURIComponent(p.deviceId ?? "")}`} />
      }
    />
  </Route>
);
