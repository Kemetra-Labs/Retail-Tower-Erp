/**
 * RT-1704 route registration: the books cutover page at `/books-cutover`, inside the protected
 * layout behind RF-1's context gate. Lab and synthetic tenants only (the server's allowlist), so
 * the sidebar omits it; the navigator lists it for owner / tenant_admin.
 */
import { lazyPage } from "@/shell/lazyPage";
import { Route } from "react-router";

const BooksCutoverPage = lazyPage(
  () => import("@/books-cutover/BooksCutoverPage"),
  "BooksCutoverPage",
);

export const booksCutoverRoutes = <Route path="books-cutover" element={<BooksCutoverPage />} />;
