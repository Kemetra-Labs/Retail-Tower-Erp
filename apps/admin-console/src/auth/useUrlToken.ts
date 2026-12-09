/**
 * Read a single-use token from the query string, then remove it from the URL.
 *
 * Emailed links carry a one-time token (`?t=` / `?token=`). Left in the address
 * bar it lands in browser history and can leak through screenshots or a shared
 * URL, so once it is read into state the current history entry is replaced with
 * the same path and hash minus the token keys (other params are kept).
 *
 * The token lives in component state, so it survives re-renders and
 * StrictMode's double-invoked effects, and the form still submits it. A reload
 * after the strip has no token: callers render their "missing/invalid link"
 * state for an empty string.
 */
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";

export function useUrlToken(
  read: (params: URLSearchParams) => string,
  keys: readonly string[],
): string {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { pathname, hash } = useLocation();
  const fromUrl = read(params);
  const [token, setToken] = useState(fromUrl);
  // A new link opened on the still-mounted screen replaces the held token.
  if (fromUrl.length > 0 && fromUrl !== token) setToken(fromUrl);

  useEffect(() => {
    if (!keys.some((key) => params.has(key))) return;
    const next = new URLSearchParams(params);
    for (const key of keys) next.delete(key);
    // Not `setSearchParams`: a search-only navigation drops the hash.
    const search = next.size > 0 ? `?${next.toString()}` : "";
    navigate({ pathname, search, hash }, { replace: true });
  }, [params, navigate, pathname, hash, keys]);

  return token;
}
