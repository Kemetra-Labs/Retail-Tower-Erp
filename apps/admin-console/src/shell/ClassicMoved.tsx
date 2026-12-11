/**
 * RT-1750 retirement: a classic address whose screen was deleted after its VNext workspace replaced
 * it. It sends the person to the VNext address, keeping the query and hash (the VNext views read
 * the classic parameter names, such as `from` and `to`), and replaces the history entry so Back
 * does not bounce. Old links, bookmarks and the classic sidebar keep working.
 */
import { Navigate, useLocation } from "react-router";

export function ClassicMoved({ to }: Readonly<{ to: string }>): React.JSX.Element {
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${search}${hash}`} replace />;
}
