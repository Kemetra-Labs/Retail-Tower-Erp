/**
 * RT-1109 vouchers route registration. RT-1750: the classic vouchers list (with its issue and detail
 * drawers) is retired for VNext Sales › Vouchers; the address redirects there.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { Route } from "react-router";

export const voucherRoutes = (
  <Route path="vouchers" element={<ClassicMoved to="/next/sales/vouchers" />} />
);
