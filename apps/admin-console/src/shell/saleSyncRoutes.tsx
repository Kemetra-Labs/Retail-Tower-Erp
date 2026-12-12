/**
 * RT-1312: the sale quarantine queue (`quarantined-sales`, sales a till could not send) and its
 * item page register here too: they share the sync-ops roles and the Integration group, and stay
 * separate pages from the ERP-sync queue.
 *
 * RT-726 sale sync-ops route registration (spec 032 §9). Mounts inside the
 * protected layout (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's
 * context gate. Pure additive registration. The API is the authority on who
 * may read; the page and the sidebar entry mirror its roles (owner /
 * tenant_admin). The sync status, timeline and repair live on the sale detail.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const QuarantineDetail = lazyPage(
  () => import("@/sale-quarantine/QuarantineDetail"),
  "QuarantineDetail",
);

export const saleSyncRoutes = (
  <>
    {/* RT-1750: the two queues are retired for VNext Books › Repair and › Refused; a refused
        sale's detail stays classic (device, source and captured-sale facts are only there). */}
    <Route path="sales-needing-repair" element={<ClassicMoved to="/next/books/repair" />} />
    <Route path="quarantined-sales" element={<ClassicMoved to="/next/books/refused" />} />
    <Route path="quarantined-sales/:quarantineRef" element={<QuarantineDetail />} />
  </>
);
