/**
 * RT-1693 purchasing route registration. Mounts inside the protected layout route, behind RF-1's
 * context gate. `/purchasing` is one section with local tabs; the layout owns the scope prompt, the
 * role gate and the redirect to the first tab the role may open.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const load = () => import("@/purchasing/routes");
const PurchasingLayout = lazyPage(load, "PurchasingLayout");
const InvoicesTab = lazyPage(load, "InvoicesTab");
const PaymentsTab = lazyPage(load, "PaymentsTab");

export const purchasingRoutes = (
  <Route path="purchasing" element={<PurchasingLayout />}>
    <Route index element={null} />
    {/* RT-1750: suppliers, receipts and returns are retired for VNext Stock › Purchasing. */}
    <Route path="suppliers" element={<ClassicMoved to="/next/stock/purchasing/suppliers" />} />
    <Route path="receipts" element={<ClassicMoved to="/next/stock/purchasing/receipts" />} />
    <Route path="invoices" element={<InvoicesTab />} />
    <Route path="payments" element={<PaymentsTab />} />
    <Route path="returns" element={<ClassicMoved to="/next/stock/purchasing/returns" />} />
  </Route>
);
