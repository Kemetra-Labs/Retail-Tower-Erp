import { rf2QueryKeys } from "@/lib/rf2-queries";
import { useStoreDetail } from "@/lib/useStoreDetail";
import type { Store } from "@/lib/useStoreList";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { EditStoreSheet, StatusControls, ZoneSheet } from "../network/StoreSheets";
import type { NetworkCopy } from "../network/copy";
import { STORES_PATH, canWriteStores, devicesOf } from "../network/logic";
import {
  Loading,
  type NetworkScope,
  StoreReadFailure,
  StoreStatePill,
  ZoneLabel,
} from "../network/parts";
import { OPENERS, STORE_EDIT, STORE_ZONE, isStorePanel } from "../network/storeWriteLogic";
import { StoreOfflinePrices } from "../offline-prices/OfflinePrices";
import { canSetStoreOverride, isOfflineStorePanel } from "../offline-prices/logic";
import { usePanelDraft } from "../panel/draft";
import { usePanel } from "../panel/usePanel";
import { BackLink, Mono } from "../sales/writeParts";
import { Panel } from "../today/parts";
import { Button } from "../ui";
import { useWorkspaceTitle } from "../workspace";
import "../network/network.css";
import "../sales/writes.css";

/**
 * RT-1779 (N1) a store's page in VNext (RT-1747 section 3.1): `GET /stores/:id` (any member; the
 * server narrows `specific` access and answers the uniform 404). Sections in the classic board's
 * order: 01 store details, 02 timing, 03 this store's devices, 04 status, 05 what stays in the
 * current console (D3 deletion, D4 open shifts, D5 variance policy: the classic store page shows
 * each only to the roles that may use it). RTV-20 B6: 06 is this store's offline price settings
 * (owner sets or clears; organization admin and store manager read). RT-1796 (N3): owner and organization admin rename the
 * store (`?panel=store-edit`), change its time zone behind the impact review (`?panel=store-timezone`)
 * and suspend or activate it here; delete, policy and open shifts stay in the current console.
 */

function ActionLink({ to, children }: Readonly<{ to: string; children: React.ReactNode }>) {
  return (
    <p className="d-net-act">
      <Link to={to}>
        {children}
        <Ic name="arrow" size="sm" flip />
      </Link>
    </p>
  );
}

/** The page's writes (owner, organization admin): the sheet opener and the success note. */
interface Writes {
  tenantId: string;
  open: (panel: string) => void;
  note: (text: string) => void;
}

function Sections({
  c,
  store,
  writes,
  classic,
  devices,
  offline,
}: Readonly<{
  c: NetworkCopy;
  store: Store;
  writes: Writes | null;
  classic: boolean;
  devices: string | null;
  offline: React.ReactNode;
}>) {
  const suspended = store.is_active === false;
  return (
    <div className="d-net-grid">
      <Panel id="d-net-s1" title={`01 · ${c.sData}`}>
        <dl className="d-kv d-net-kv">
          <dt>{c.colCode}</dt>
          <dd>
            <Mono value={store.code} />
          </dd>
          <dt>{c.storeId}</dt>
          <dd>
            <Mono value={store.id} />
          </dd>
        </dl>
        {writes ? (
          <p className="d-net-act">
            <Button id="d-net-edit" onClick={() => writes.open(STORE_EDIT)}>
              {c.editName}
            </Button>
          </p>
        ) : null}
      </Panel>
      <Panel id="d-net-s2" title={`02 · ${c.sTiming}`}>
        <dl className="d-kv d-net-kv">
          <dt>{c.colZone}</dt>
          <dd>
            <ZoneLabel c={c} zone={store.timezone} />
          </dd>
        </dl>
        {writes ? (
          <p className="d-net-act">
            <Button id="d-net-zone" onClick={() => writes.open(STORE_ZONE)}>
              {c.changeZone}
            </Button>
          </p>
        ) : null}
      </Panel>
      {devices ? (
        <Panel id="d-net-s3" title={`03 · ${c.sDevices}`}>
          <p className="d-net-pad d-muted">{c.devicesBody}</p>
          <ActionLink to={devices}>{c.devicesOfStore}</ActionLink>
        </Panel>
      ) : null}
      <Panel id="d-net-s4" title={`04 · ${c.sStatus}`}>
        <p className="d-net-pad">{suspended ? c.statusSuspendedBody : c.statusActiveBody}</p>
        {writes ? (
          <StatusControls c={c} tenantId={writes.tenantId} store={store} onDone={writes.note} />
        ) : null}
      </Panel>
      {classic ? (
        <Panel id="d-net-s5" title={`05 · ${c.sClassic}`}>
          {writes ? <p className="d-net-pad d-muted">{c.classicBody}</p> : null}
          <ActionLink to={`/stores/${encodeURIComponent(store.id)}`}>
            {c.openClassicStore}
          </ActionLink>
        </Panel>
      ) : null}
      {offline}
    </div>
  );
}

/** The open sheet of a loaded store, if the URL names one. */
function StoreSheet({
  c,
  tenantId,
  store,
  panel,
  draft,
  note,
}: Readonly<{
  c: NetworkCopy;
  tenantId: string;
  store: Store;
  panel: ReturnType<typeof usePanel>;
  draft: ReturnType<typeof usePanelDraft>;
  note: (text: string) => void;
}>) {
  const saved = (text: string) => () => {
    note(text);
    panel.close();
  };
  const common = { c, tenantId, store, draft, onClose: panel.close };
  if (panel.panel === STORE_EDIT)
    return <EditStoreSheet {...common} onSaved={saved(c.storeRenamed)} />;
  if (panel.panel === STORE_ZONE) return <ZoneSheet {...common} onSaved={saved(c.zoneChanged)} />;
  return null;
}

/** The store's sections once read, or what stands instead: loading, or why it could not be read. */
function PageBody({
  c,
  read,
  store,
  writes,
  classic,
  devices,
  offline,
  retry,
}: Readonly<{
  c: NetworkCopy;
  read: ReturnType<typeof useStoreDetail>;
  store: Store | undefined;
  writes: Writes | null;
  classic: boolean;
  devices: string | null;
  offline: (store: Store) => React.ReactNode;
  retry: () => void;
}>) {
  if (read.isLoading) return <Loading label={c.loadingStore} height={360} />;
  if (read.result?.kind === "error" || (read.isError && !read.result)) {
    return (
      <StoreReadFailure
        c={c}
        render={read.result?.kind === "error" ? read.result.render : null}
        retry={retry}
        notAvailable={c.storeNotAvailable}
      />
    );
  }
  if (!store) return null;
  return (
    <Sections
      c={c}
      store={store}
      writes={writes}
      classic={classic}
      devices={devices}
      offline={offline(store)}
    />
  );
}

export function StorePage({
  c,
  scope,
  storeId,
  note,
}: Readonly<{
  c: NetworkCopy;
  scope: NetworkScope;
  storeId: string;
  /** A write's success note, kept by the workspace so it outlives a page change. */
  note: (text: string) => void;
}>): React.JSX.Element {
  const qc = useQueryClient();
  const { adapter } = useShell();
  const read = useStoreDetail(scope.tenantId ? storeId : undefined);
  const store = read.result?.kind === "store" ? read.result.store : undefined;
  const classic = adapter.allowedPaths.has("/stores");
  const writer = canWriteStores(scope.role);
  // A linked sheet shows only for the roles that may write (RT-1744: decided before the read).
  const shows = (v: string) =>
    (writer && isStorePanel(v)) || (canSetStoreOverride(scope.role) && isOfflineStorePanel(v));
  const panel = usePanel(OPENERS, shows);
  const draft = usePanelDraft(panel, shows);
  useWorkspaceTitle(c.title, store?.name ?? c.tStores, true);
  const writes =
    writer && scope.tenantId ? { tenantId: scope.tenantId, open: panel.open, note } : null;
  return (
    <div className="d-stack">
      <div className="d-net-backrow">
        <BackLink to={STORES_PATH} label={c.back} />
      </div>
      <div className="d-wshead d-net-pagehead">
        <div>
          <h1 tabIndex={-1}>{store ? <bdi dir="auto">{store.name}</bdi> : c.title}</h1>
          {store ? (
            <div className="sub">
              <StoreStatePill c={c} store={store} />
            </div>
          ) : null}
        </div>
      </div>
      <PageBody
        c={c}
        read={read}
        store={store}
        writes={writes}
        classic={classic}
        devices={store && adapter.allowedPaths.has("/devices") ? devicesOf(store.id) : null}
        offline={(shown) =>
          scope.tenantId ? (
            <StoreOfflinePrices
              tenantId={scope.tenantId}
              store={shown}
              role={scope.role}
              panel={panel}
              draft={draft}
              note={note}
            />
          ) : null
        }
        retry={() => void qc.invalidateQueries({ queryKey: rf2QueryKeys.store(storeId) })}
      />
      {store && scope.tenantId && panel.panel && shows(panel.panel) ? (
        <StoreSheet
          c={c}
          tenantId={scope.tenantId}
          store={store}
          panel={panel}
          draft={draft}
          note={note}
        />
      ) : null}
    </div>
  );
}
