/**
 * RT-1750 retirement: a classic address whose screen was deleted after its VNext workspace replaced
 * it. It sends the person to the VNext address, keeping the query and hash (the VNext views read
 * the classic parameter names, such as `from` and `to`), and replaces the history entry so Back
 * does not bounce. Old links, bookmarks and the classic sidebar keep working. `to` may read the
 * route's own parameters (a product id); `add` sets extra query values (a panel to open).
 */
import { Navigate, type Params, useLocation, useParams } from "react-router";

export function ClassicMoved({
  to,
  add,
}: Readonly<{ to: string | ((params: Params) => string); add?: Record<string, string> }>) {
  const { search, hash } = useLocation();
  const params = useParams();
  const query = new URLSearchParams(search);
  for (const [key, value] of Object.entries(add ?? {})) query.set(key, value);
  const q = query.toString();
  const path = typeof to === "string" ? to : to(params);
  return <Navigate to={`${path}${q ? `?${q}` : ""}${hash}`} replace />;
}
