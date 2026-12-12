/**
 * 017 payer-accounts route registration. RT-1750: the classic payer list (with its create drawer) is
 * retired for VNext Sales › Payers; the address redirects there.
 */
import { ClassicMoved } from "@/shell/ClassicMoved";
import { Route } from "react-router";

export const payerRoutes = (
  <Route path="payer-accounts" element={<ClassicMoved to="/next/sales/payers" />} />
);
