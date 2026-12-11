import { rf2QueryKeys } from "@/lib/rf2-queries";
import { useStoreDetail } from "@/lib/useStoreDetail";
import type { Store } from "@/lib/useStoreList";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { Ic } from "../icons";
import { allowedLink } from "../links";
import type { NetworkCopy } from "../network/copy";
import { STORES_PATH, canWriteStores, classicDevicesOf } from "../network/logic";
import {
  Loading,
  type NetworkScope,
  StoreReadFailure,
  StoreStatePill,
  ZoneLabel,
} from "../network/parts";
import { BackLink, Mono } from "../sales/writeParts";
import { Panel } from "../today/parts";
import { useWorkspaceTitle } from "../workspace";
import "../network/network.css";
import "../sales/writes.css";

/**
 * RT-1779 (N1) a store's page in VNext (RT-1747 section 3.1): `GET /stores/:id` (any member; the
 * server narrows `specific` access and answers the uniform 404). Sections in the classic board's
 * order: 01 store details, 02 timing, 03 this store's devices, 04 status, 05 what stays in the
 * current console (D3 deletion, D4 open shifts, D5 variance policy: the classic store page shows
 * each only to the roles that may use it). Read only: the edit links go to the classic edit page
 * for the roles the server serves (D10) until N3 brings the VNext sheets.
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

function Sections({
  c,
  store,
  writer,
  classic,
  devices,
}: Readonly<{
  c: NetworkCopy;
  store: Store;
  writer: boolean;
  classic: boolean;
  devices: string | null;
}>) {
  const edit = `/stores/${encodeURIComponent(store.id)}/edit`;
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
      </Panel>
      <Panel id="d-net-s2" title={`02 · ${c.sTiming}`}>
        <dl className="d-kv d-net-kv">
          <dt>{c.colZone}</dt>
          <dd>
            <ZoneLabel c={c} zone={store.timezone} />
          </dd>
        </dl>
        {writer && classic ? <ActionLink to={edit}>{c.editInClassic}</ActionLink> : null}
      </Panel>
      {devices ? (
        <Panel id="d-net-s3" title={`03 · ${c.sDevices}`}>
          <p className="d-net-pad d-muted">{c.devicesBody}</p>
          <ActionLink to={devices}>{c.devicesOfStore}</ActionLink>
        </Panel>
      ) : null}
      <Panel id="d-net-s4" title={`04 · ${c.sStatus}`}>
        <p className="d-net-pad">{suspended ? c.statusSuspendedBody : c.statusActiveBody}</p>
        {writer && classic ? <ActionLink to={edit}>{c.editInClassic}</ActionLink> : null}
      </Panel>
      {classic ? (
        <Panel id="d-net-s5" title={`05 · ${c.sClassic}`}>
          {writer ? <p className="d-net-pad d-muted">{c.classicBody}</p> : null}
          <ActionLink to={`/stores/${encodeURIComponent(store.id)}`}>
            {c.openClassicStore}
          </ActionLink>
        </Panel>
      ) : null}
    </div>
  );
}

export function StorePage({
  c,
  scope,
  storeId,
}: Readonly<{ c: NetworkCopy; scope: NetworkScope; storeId: string }>): React.JSX.Element {
  const qc = useQueryClient();
  const { adapter } = useShell();
  const read = useStoreDetail(scope.tenantId ? storeId : undefined);
  const store = read.result?.kind === "store" ? read.result.store : undefined;
  const classic = adapter.allowedPaths.has("/stores");
  useWorkspaceTitle(c.title, store?.name ?? c.tStores, true);
  let body: React.ReactNode = null;
  if (read.isLoading) body = <Loading label={c.loadingStore} height={360} />;
  else if (read.result?.kind === "error" || (read.isError && !read.result)) {
    body = (
      <StoreReadFailure
        c={c}
        render={read.result?.kind === "error" ? read.result.render : null}
        retry={() => void qc.invalidateQueries({ queryKey: rf2QueryKeys.store(storeId) })}
        notAvailable={c.storeNotAvailable}
      />
    );
  } else if (store) {
    body = (
      <Sections
        c={c}
        store={store}
        writer={canWriteStores(scope.role)}
        classic={classic}
        devices={allowedLink(classicDevicesOf(store.id), adapter.allowedPaths)}
      />
    );
  }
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
      {body}
    </div>
  );
}
