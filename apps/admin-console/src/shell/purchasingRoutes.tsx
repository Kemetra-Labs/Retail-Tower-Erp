/**
 * RT-1693 purchasing route registration. Mounts inside the protected layout route, behind RF-1's
 * context gate. `/purchasing` is one section with local tabs; the layout owns the scope prompt, the
 * role gate and the redirect to the first tab the role may open.
 */
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const load = () => import("@/purchasing/routes");
const PurchasingLayout = lazyPage(load, "PurchasingLayout");
const SuppliersTab = lazyPage(load, "SuppliersTab");
const ReceiptsTab = lazyPage(load, "ReceiptsTab");
const InvoicesTab = lazyPage(load, "InvoicesTab");
const PaymentsTab = lazyPage(load, "PaymentsTab");
const ReturnsTab = lazyPage(load, "ReturnsTab");

export const purchasingRoutes = (
  <Route path="purchasing" element={<PurchasingLayout />}>
    <Route index element={null} />
    <Route path="suppliers" element={<SuppliersTab />} />
    <Route path="receipts" element={<ReceiptsTab />} />
    <Route path="invoices" element={<InvoicesTab />} />
    <Route path="payments" element={<PaymentsTab />} />
    <Route path="returns" element={<ReturnsTab />} />
  </Route>
);
