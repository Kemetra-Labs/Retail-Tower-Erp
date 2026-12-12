/**
 * RT-1338 offers and brands route registration. Mounts inside the protected layout route
 * (`/` → ProtectedArea → AppShell → <Outlet/>), behind RF-1's context gate. Each surface owns its
 * no-active-tenant prompt and its role gate. `offers/new` is a static segment, so it wins over
 * `offers/:offerId`. «العلامات التجارية» sits beside the items it classifies.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { PlOpsPage } from "@/shell/PlOpsPage";
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const OfferPage = lazyPage(() => import("@/offers/OfferPage"), "OfferPage");

export const offerRoutes = (
  <Route element={<PlOpsPage />}>
    {/* RT-1750: the classic offers list is retired for VNext Sales › Offers; the editor stays. */}
    <Route path="offers" element={<ClassicMoved to="/next/sales/offers" />} />
    <Route path="offers/new" element={<OfferPage />} />
    <Route path="offers/:offerId" element={<OfferPage />} />
  </Route>
);

/** RT-1750: the classic brands list is retired for VNext Products › Brands (outside the scoped pair). */
export const brandRoutes = (
  <Route path="catalog/brands" element={<ClassicMoved to="/next/products/brands" />} />
);
