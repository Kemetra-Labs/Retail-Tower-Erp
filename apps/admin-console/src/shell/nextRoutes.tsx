/**
 * RT-1717: the `/next` route subtree (VNext shell preview). A sibling of the protected "/" route,
 * never a child of it: `/` renders the legacy AppShell, `/next` renders the VNext shell, and both
 * sit behind the same `ProtectedGate`. Unknown children fall back to Today.
 *
 * RT-1718: the preview switch is a compile-time constant here. Vite replaces
 * `import.meta.env.VITE_VNEXT_PREVIEW` while building, so in a preview-off build the branch that
 * names `@/shell/NextArea` and `@/next` (and with them `vnext.css` and the VNext font files) is
 * dead code and is dropped. Since the RT-1750 cutover VNext is on unless the build sets
 * `VITE_VNEXT_PREVIEW=off` (the rollback build); switched off, `/next` and everything under it go
 * to `/`. Keep the comparison inline: hiding it behind
 * a helper (`nextPreviewEnabled()`) would stop the bundler from seeing the constant.
 */
import { ShellRouteErrorFallback } from "@/observability/ShellRouteErrorFallback";
import { lazyPage } from "@/shell/lazyPage";
import { Navigate, Route } from "react-router";

function previewRoutes() {
  const NextArea = lazyPage(() => import("@/shell/NextArea"), "NextArea");
  const WorkspacePage = lazyPage(() => import("@/next"), "WorkspacePage");
  const FoundationGallery = lazyPage(() => import("@/next"), "FoundationGallery");
  return (
    <Route path="/next" element={<NextArea />}>
      <Route errorElement={<ShellRouteErrorFallback />}>
        <Route index element={<WorkspacePage />} />
        <Route path="components" element={<FoundationGallery />} />
        <Route path=":workspace" element={<WorkspacePage />} />
        {/* RT-1729: a workspace's own view (Sales: day, stores, receipts) */}
        <Route path=":workspace/:view" element={<WorkspacePage />} />
        {/* RT-1733: one item of a view (Stock: a store's differences) */}
        <Route path=":workspace/:view/:item" element={<WorkspacePage />} />
        {/* RT-1753: a part of that item (Stock: one count session of a store) */}
        <Route path=":workspace/:view/:item/:sub" element={<WorkspacePage />} />
      </Route>
    </Route>
  );
}

/** Called where the route tree is built, so the switch is read when the tree is, not at import. */
export function nextRoutes() {
  if (import.meta.env.VITE_VNEXT_PREVIEW !== "off") return previewRoutes();
  return <Route path="/next/*" element={<Navigate to="/" replace />} />;
}
