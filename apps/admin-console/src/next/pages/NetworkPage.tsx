import { canReadDevices } from "@/lib/deviceLogic";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { useCopy } from "../copy";
import { useShell } from "../frame/context";
import { Devices } from "../network/Devices";
import { PairingCodes } from "../network/PairingCodes";
import { Stores } from "../network/Stores";
import { Team } from "../network/Team";
import { type NetworkCopy, useNetworkCopy } from "../network/copy";
import {
  DEVICES_PATH,
  type NetworkView,
  PAIRING_PATH,
  STORES_PATH,
  TEAM_PATH,
  canSeeTeam,
  viewOf,
} from "../network/logic";
import { type NetworkScope, useNetworkScope } from "../network/parts";
import { SavedToast, useToast } from "../panel/Toast";
import { Message } from "../products/parts";
import { useScopedFreshness } from "../useScopedFreshness";
import { ClassicLinks, StaleBanners, useRefreshState, useWorkspaceTitle } from "../workspace";
import { DevicePage } from "./DevicePage";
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
  (key[0] === "rf5" && key[1] === "members") ||
  key[0] === "devices";

/**
 * A selection belongs to the organization it was made in (RT-1747 section 3.2): when the active
 * organization changes, drop `?sel=` and leave a store's page for the roster, in place (no new entry).
 */
function useDropSelectionOnScopeChange(
  tenantId: string | null,
  view: NetworkView,
  item: string | undefined,
): void {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const last = useRef(tenantId);
  useEffect(() => {
    if (last.current === tenantId) return;
    const had = last.current;
    last.current = tenantId;
    if (had === null) return;
    if (item) navigate(view === "device" ? DEVICES_PATH : STORES_PATH, { replace: true });
    else if (params.has("sel") || params.has("store") || params.has("panel")) {
      // A store of the old organization would read as "not available" in the new one, and a sheet
      // opened there (an invitation, RT-1797) must not carry over into the new organization.
      const next = new URLSearchParams(params);
      next.delete("sel");
      next.delete("store");
      next.delete("panel");
      setParams(next, { replace: true });
    }
  }, [tenantId, view, item, params, navigate, setParams]);
}

/** The tab title for the roster and Team views; a store's page sets its own (the store's name). */
const VIEW_TITLE: Record<NetworkView, keyof NetworkCopy> = {
  stores: "tStores",
  store: "tStores",
  team: "tTeam",
  devices: "tDevices",
  device: "tDevices",
  pairing: "tPairing",
};

function ListTitle({ c, view }: Readonly<{ c: NetworkCopy; view: NetworkView }>): null {
  useWorkspaceTitle(c.title, c[VIEW_TITLE[view]] as string, true);
  return null;
}

function Tabs({
  c,
  view,
  team,
  devices,
  links,
}: Readonly<{
  c: NetworkCopy;
  view: NetworkView;
  team: boolean;
  devices: boolean;
  links: string[][];
}>) {
  const at = (v: NetworkView) => (VIEW_TITLE[view] === VIEW_TITLE[v] ? "page" : undefined);
  return (
    <nav className="d-tabs d-net-tabs" aria-label={c.views}>
      <Link to={STORES_PATH} aria-current={at("stores")}>
        {c.tStores}
      </Link>
      {team ? (
        <Link to={TEAM_PATH} aria-current={at("team")}>
          {c.tTeam}
        </Link>
      ) : null}
      {devices ? (
        <>
          <Link to={DEVICES_PATH} aria-current={at("devices")}>
            {c.tDevices}
          </Link>
          <Link to={PAIRING_PATH} aria-current={at("pairing")}>
            {c.tPairing}
          </Link>
        </>
      ) : null}
      <ClassicLinks className="d-net-classic" label={c.classic} links={links} />
    </nav>
  );
}

/** Issue and cancel stay in the current console until N5a. */
const CLASSIC_CODES = "/devices/pairing-codes";

/** The roster, Team, Devices or Pairing codes view, or the no-access words for a view the role lacks. */
function ListBody({
  c,
  view,
  scope,
  team,
  devices,
  note,
}: Readonly<{
  c: NetworkCopy;
  view: NetworkView;
  scope: NetworkScope;
  team: boolean;
  devices: boolean;
  note: (text: string) => void;
}>) {
  const allowed = useShell().adapter.allowedPaths;
  const key = scope.tenantId ?? "";
  if (view === "team") {
    if (!team) return <Message title={c.noAccessTitle} body={c.teamNoAccessBody} />;
    return <Team key={key} c={c} scope={scope} note={note} />;
  }
  if (view === "devices" || view === "device" || view === "pairing") {
    if (!devices) return <Message title={c.noAccessTitle} body={c.devicesNoAccessBody} />;
    if (view === "pairing") {
      return (
        <PairingCodes key={key} c={c} manage={allowed.has("/devices") ? CLASSIC_CODES : null} />
      );
    }
    return <Devices key={key} c={c} download={allowed.has("/devices")} />;
  }
  return <Stores key={key} c={c} scope={scope} note={note} />;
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
  const devices = canReadDevices(scope.role);
  useDropSelectionOnScopeChange(scope.tenantId, view, item);
  // The success note of a store write: kept here, so a new store's note shows on its page.
  const toast = useToast();
  const { readAt, fetching } = useScopedFreshness(isNetworkRead);
  const freshness = useRefreshState(readAt, fetching);
  const refresh = useCallback(
    () => void qc.invalidateQueries({ predicate: (q) => isNetworkRead(q.queryKey) }),
    [qc],
  );

  const banners = <StaleBanners c={c} state={freshness} refresh={refresh} />;
  const saved = <SavedToast note={toast.toast} onDone={toast.clear} />;
  if (view === "store" && item) {
    return (
      <div className="d-today-body">
        {banners}
        <StorePage
          key={`${scope.tenantId}:${item}`}
          c={c}
          scope={scope}
          storeId={item}
          note={toast.note}
        />
        {saved}
      </div>
    );
  }
  if (view === "device" && item && devices) {
    return (
      <div className="d-today-body">
        {banners}
        <DevicePage key={`${scope.tenantId}:${item}`} c={c} deviceId={item} />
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
      <Tabs c={c} view={view} team={team} devices={devices} links={links} />
      <div className="d-today-body">
        {banners}
        <ListBody c={c} view={view} scope={scope} team={team} devices={devices} note={toast.note} />
      </div>
      {saved}
    </>
  );
}
