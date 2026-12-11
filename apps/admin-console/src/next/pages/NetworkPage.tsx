import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { Stores } from "../network/Stores";
import { Team } from "../network/Team";
import { type NetworkCopy, useNetworkCopy } from "../network/copy";
import { type NetworkView, STORES_PATH, TEAM_PATH, canSeeTeam, viewOf } from "../network/logic";
import { useNetworkScope } from "../network/parts";
import { Message } from "../products/parts";
import { useScopedFreshness } from "../useScopedFreshness";
import { ClassicLinks, StaleBanners, useRefreshState, useWorkspaceTitle } from "../workspace";
import { StorePage } from "./StorePage";
import { WorkspaceHead } from "./parts";

/**
 * RT-1779 (N1) the Stores & team workspace (RT-1747 design; owner decisions D1–D13, RT-1747
 * c20210). Stores (default, D2) and Team tabs; a store's page at `/next/network/stores/:storeId`.
 * Read only in N1, on the existing Backend-Core reads and the existing permissions: the store roster
 * and detail (every member) and the member list (owner and organization admin, D10). Every write
 * stays in the current console behind the tab row's links until N3/N4. Reads happen on view load
 * and Refresh: never on a timer.
 */

/** The reads this page owns: the store roster and detail (`rf2`) and the member list (`rf5`). */
const isNetworkRead = (key: readonly unknown[]): boolean =>
  (key[0] === "rf2" && (key[1] === "stores" || key[1] === "store")) ||
  (key[0] === "rf5" && key[1] === "members");

/**
 * A selection belongs to the organization it was made in (RT-1747 section 3.2): when the active
 * organization changes, drop `?sel=` and leave a store's page for the roster, in place (no new entry).
 */
function useDropSelectionOnScopeChange(tenantId: string | null, item: string | undefined): void {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const last = useRef(tenantId);
  useEffect(() => {
    if (last.current === tenantId) return;
    const had = last.current;
    last.current = tenantId;
    if (had === null) return;
    if (item) navigate(STORES_PATH, { replace: true });
    else if (params.has("sel")) {
      const next = new URLSearchParams(params);
      next.delete("sel");
      setParams(next, { replace: true });
    }
  }, [tenantId, item, params, navigate, setParams]);
}

/** The tab title for the roster and Team views; a store's page sets its own (the store's name). */
function ListTitle({ c, view }: Readonly<{ c: NetworkCopy; view: NetworkView }>): null {
  useWorkspaceTitle(c.title, view === "team" ? c.tTeam : c.tStores, true);
  return null;
}

function Tabs({
  c,
  view,
  team,
  links,
}: Readonly<{ c: NetworkCopy; view: NetworkView; team: boolean; links: string[][] }>) {
  return (
    <nav className="d-tabs d-net-tabs" aria-label={c.views}>
      <Link to={STORES_PATH} aria-current={view !== "team" ? "page" : undefined}>
        {c.tStores}
      </Link>
      {team ? (
        <Link to={TEAM_PATH} aria-current={view === "team" ? "page" : undefined}>
          {c.tTeam}
        </Link>
      ) : null}
      <ClassicLinks className="d-net-classic" label={c.classic} links={links} />
    </nav>
  );
}

export default function NetworkPage(): React.JSX.Element {
  const shell = useCopy();
  const c = useNetworkCopy();
  const { adapter } = useShell();
  const qc = useQueryClient();
  const scope = useNetworkScope();
  const { view: urlView, item } = useParams();
  const view = viewOf(urlView, item);
  const team = canSeeTeam(scope.role);
  useDropSelectionOnScopeChange(scope.tenantId, item);
  const { readAt, fetching } = useScopedFreshness(isNetworkRead);
  const freshness = useRefreshState(readAt, fetching);
  const refresh = useCallback(
    () => void qc.invalidateQueries({ predicate: (q) => isNetworkRead(q.queryKey) }),
    [qc],
  );

  const banners = <StaleBanners c={c} state={freshness} refresh={refresh} />;
  if (view === "store" && item) {
    return (
      <div className="d-today-body">
        {banners}
        <StorePage key={`${scope.tenantId}:${item}`} c={c} scope={scope} storeId={item} />
      </div>
    );
  }

  const links = [
    ["/stores", c.linkStores],
    ["/operators", c.linkOperators],
    ["/devices", c.linkDevices],
  ].filter(([to]) => adapter.allowedPaths.has(to));
  return (
    <>
      <WorkspaceHead
        c={c}
        showing={shell.showing}
        // The roster and the team are the organization's whole lists, whatever the active store.
        scopeName={adapter.tenantName}
        readAt={readAt}
        state={freshness}
        fetching={fetching}
        onRefresh={refresh}
      />
      <ListTitle c={c} view={view} />
      <Tabs c={c} view={view} team={team} links={links} />
      <div className="d-today-body">
        {banners}
        {view === "stores" ? <Stores key={scope.tenantId ?? ""} c={c} scope={scope} /> : null}
        {view === "team" && team ? (
          <Team
            key={scope.tenantId ?? ""}
            c={c}
            scope={scope}
            manage={adapter.allowedPaths.has("/operators")}
          />
        ) : null}
        {view === "team" && !team ? (
          <Message title={c.noAccessTitle} body={c.teamNoAccessBody} />
        ) : null}
      </div>
    </>
  );
}
