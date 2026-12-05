/**
 * RT-1717: the `/next` route subtree (VNext shell preview). A sibling of the protected "/" route,
 * never a child of it: `/` renders the legacy AppShell, `/next` renders the VNext shell, and both
 * sit behind the same `ProtectedGate`. Unknown children fall back to Today.
 */
import { ShellRouteErrorFallback } from "@/observability/ShellRouteErrorFallback";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const NextArea = lazyPage(() => import("@/shell/NextArea"), "NextArea");
const WorkspacePage = lazyPage(() => import("@/next"), "WorkspacePage");
const FoundationGallery = lazyPage(() => import("@/next"), "FoundationGallery");

export const nextRoutes = (
  <Route path="/next" element={<NextArea />}>
    <Route errorElement={<ShellRouteErrorFallback />}>
      <Route index element={<WorkspacePage />} />
      <Route path="components" element={<FoundationGallery />} />
      <Route path=":workspace" element={<WorkspacePage />} />
    </Route>
  </Route>
);
