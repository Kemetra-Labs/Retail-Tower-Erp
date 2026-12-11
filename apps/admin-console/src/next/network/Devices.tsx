import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useT } from "@/i18n";
import type { DeviceSummary, TrustState } from "@/lib/device-queries";
import {
  type DeviceFilters,
  buildListQuery,
  filtersFromSearch,
  filtersToSearch,
  isFiltered,
} from "@/lib/deviceFilters";
import { hasStrandedSales, saleQueueStateOf } from "@/lib/saleQueueLogic";
import { type DeviceHealthIndex, useDeviceHealthIndex } from "@/lib/useDeviceHealth";
import { type DeviceListState, useDeviceList, useDeviceScope } from "@/lib/useDevices";
import { type Store, useStoreList } from "@/lib/useStoreList";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ScrollRegion } from "../table";
import { useTodayCopy } from "../today/copy";
import { Panel, ReadError } from "../today/parts";
import { Segmented } from "../ui";
import type { NetworkCopy } from "./copy";
import {
  AttentionFlags,
  DeviceLabel,
  DeviceReadFailure,
  LastSeenText,
  PagedFoot,
  SaleQueueText,
  TrustPill,
  When,
} from "./deviceParts";
import { devicePath } from "./logic";
import { Loading } from "./parts";
import "../products/products.css";
import "./network.css";

/**
 * RT-1794 (N2) the Devices view (RT-1747 section 3.1): the classic fleet read (`GET /devices`,
 * keyset, the server's exception-first order, never re-sorted, a device seen twice across pages shown
 * once) with the classic `?store=` and `?state=` filters in the URL, so a classic deep link carries
 * over. The health index (unsent sales) is read only for the roles that see system detail, exactly
 * as classic. A 404 with a store filter is "this store's devices are not available to you", never an
 * empty list; a failed later page keeps the rows. No total is shown: none is served. Read only.
 */

type TrustChoice = TrustState | "";
const TRUST_CHOICES: readonly TrustChoice[] = ["", "active", "revoked", "retired"];
const TRUST_KEYS = {
  "": "devices.filter.trustAny",
  active: "devices.trust.active",
  revoked: "devices.trust.revoked",
  retired: "devices.trust.retired",
} as const;

interface Directory {
  ready: boolean;
  stores: readonly Store[];
  nameOf: (id: string) => string | undefined;
  zoneOf: (id: string) => string | undefined;
}

/** The tenant roster as a lookup; it settles when the read answers either way. */
export function useDirectory(tenantId: string | null): Directory {
  const list = useStoreList(tenantId);
  const stores = list.result?.kind === "rows" ? list.result.rows : [];
  const byId = new Map(stores.map((s) => [s.id, s]));
  return {
    ready: !list.isLoading,
    stores,
    nameOf: (id) => byId.get(id)?.name,
    zoneOf: (id) => byId.get(id)?.timezone ?? undefined,
  };
}

function Filters({
  c,
  filters,
  stores,
  set,
}: Readonly<{
  c: NetworkCopy;
  filters: DeviceFilters;
  stores: readonly Store[];
  set: (next: DeviceFilters) => void;
}>) {
  const t = useT();
  // A `?store=` from a link that is not in this person's roster still shows as chosen, honestly.
  const unlisted = filters.storeId !== "" && !stores.some((s) => s.id === filters.storeId);
  const choices = [
    { value: "", label: t("devices.filter.allStores") },
    ...(unlisted ? [{ value: filters.storeId, label: t("devices.filter.unlistedStore") }] : []),
    ...stores.map((s) => ({ value: s.id, label: s.name })),
  ];
  return (
    <section className="d-panel d-prod-filters" aria-label={t("devices.filter.label")}>
      <label className="d-net-select">
        <span>{t("devices.filter.store")}</span>
        <select
          value={filters.storeId}
          // A filter is not unsaved work: the shell's dirty guard must not hold navigation for it.
          data-dirty-guard="off"
          onChange={(e) => set({ ...filters, storeId: e.target.value })}
        >
          {choices.map((o) => (
            <option key={o.value || "all"} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <div className="d-prod-chips">
        <Segmented
          label={t("devices.filter.trust")}
          value={filters.trustState}
          options={TRUST_CHOICES.map((v) => ({ value: v, label: t(TRUST_KEYS[v]) }))}
          onChange={(trustState) => set({ ...filters, trustState })}
        />
        {isFiltered(filters) ? (
          <button
            type="button"
            className="d-btn d-btn--sm"
            onClick={() => set({ storeId: "", trustState: "" })}
          >
            {c.clearFilters}
          </button>
        ) : null}
      </div>
    </section>
  );
}

function Row({
  device,
  dir,
  now,
  queues,
  system,
  back,
  details,
}: Readonly<{
  back: string;
  details: boolean;
  device: DeviceSummary;
  dir: Directory;
  now: number;
  queues: DeviceHealthIndex;
  system: boolean;
}>) {
  const t = useT();
  const queue = saleQueueStateOf(queues.byId.get(device.deviceId), queues.status);
  return (
    <tr>
      <td className="em d-net-name">
        <Link className="d-prod-rowlink" to={devicePath(device.deviceId)} state={{ list: back }}>
          <DeviceLabel label={device.label} />
        </Link>
      </td>
      <td>
        {dir.nameOf(device.storeId) ? (
          <bdi dir="auto">{dir.nameOf(device.storeId)}</bdi>
        ) : (
          <span className="d-muted">{t("devices.list.unknownStore")}</span>
        )}
      </td>
      <td>
        <TrustPill trustState={device.trustState} />
      </td>
      <td>
        <AttentionFlags device={device} now={now} stranded={system && hasStrandedSales(queue)} />
      </td>
      {system ? (
        <td className="d-hide-sm">
          <SaleQueueText state={queue} zone={dir.zoneOf(device.storeId)} />
        </td>
      ) : null}
      {details ? (
        <>
          <td>
            <When value={device.expiresAt} zone={dir.zoneOf(device.storeId)} />
          </td>
          <td>
            <LastSeenText
              lastSeenAt={device.lastSeenAt}
              lastSeenSource={device.lastSeenSource}
              zone={dir.zoneOf(device.storeId)}
            />
          </td>
        </>
      ) : null}
    </tr>
  );
}

function Results({
  list,
  dir,
  queues,
  system,
  filters,
  clear,
  back,
}: Readonly<{
  back: string;
  list: DeviceListState;
  dir: Directory;
  queues: DeviceHealthIndex;
  system: boolean;
  filters: DeviceFilters;
  clear: () => void;
}>) {
  const t = useT();
  // Rows wait for the roster, so a store never reads "unknown" only because it had not arrived.
  if (list.isLoading || (list.rows.length > 0 && !dir.ready)) {
    return <Loading label={t("devices.list.loadingNoun")} height={320} />;
  }
  if (list.error) {
    return (
      <DeviceReadFailure
        error={list.error}
        notAvailable={
          filters.storeId ? "devices.list.storeUnavailable" : "devices.list.unavailable"
        }
        hint={filters.storeId ? "devices.list.storeUnavailableHint" : undefined}
        retry={list.retry}
        clear={clear}
      />
    );
  }
  if (list.rows.length === 0) {
    const filtered = isFiltered(filters);
    return (
      <section className="d-panel d-empty">
        <h2>{t(filtered ? "devices.list.emptyFiltered" : "devices.list.empty")}</h2>
        <p>{t(filtered ? "devices.list.emptyFilteredHint" : "devices.list.emptyHint")}</p>
      </section>
    );
  }
  return <DeviceTable list={list} dir={dir} queues={queues} system={system} back={back} />;
}

/** The loaded rows, the health-read failure, the details toggle, and the keyset foot. */
function DeviceTable({
  list,
  dir,
  queues,
  system,
  back,
}: Readonly<{
  list: DeviceListState;
  dir: Directory;
  queues: DeviceHealthIndex;
  system: boolean;
  back: string;
}>) {
  const t = useT();
  const today = useTodayCopy();
  // One clock reading per mount: "expiry passed" does not flicker between renders.
  const [now] = useState(() => Date.now());
  // Classic rule: expiry and last seen are details on demand (attention already flags a passed expiry).
  const [details, setDetails] = useState(false);
  return (
    <Panel id="d-net-devices-h" title={t("devices.list.title")}>
      {system && queues.status === "failed" ? (
        // A failed health read is not a refusal: it says so, with the request id and a retry.
        <div className="d-net-foot">
          <span className="d-muted">{t("devices.saleQueue.loadFailed")}</span>
          <ReadError c={today} requestId={queues.requestId} retry={queues.retry} />
        </div>
      ) : null}
      <ScrollRegion caption={t("devices.list.caption")}>
        <table className="d-table d-net-table">
          <caption className="d-sr">{t("devices.list.caption")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("devices.list.col.device")}</th>
              <th scope="col">{t("devices.list.col.store")}</th>
              <th scope="col">{t("devices.list.col.trust")}</th>
              <th scope="col">{t("devices.list.col.attention")}</th>
              {system ? (
                <th scope="col" className="d-hide-sm">
                  {t("devices.saleQueue.col")}
                </th>
              ) : null}
              {details ? (
                <>
                  <th scope="col">{t("devices.list.col.expires")}</th>
                  <th scope="col">{t("devices.list.col.lastSeen")}</th>
                </>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {list.rows.map((d) => (
              <Row
                key={d.deviceId}
                device={d}
                dir={dir}
                now={now}
                queues={queues}
                system={system}
                back={back}
                details={details}
              />
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <div className="d-net-foot">
        <button
          type="button"
          className="d-btn d-btn--sm"
          aria-expanded={details}
          onClick={() => setDetails((v) => !v)}
        >
          {t(details ? "devices.list.showFewer" : "devices.list.showMore")}
        </button>
      </div>
      <PagedFoot list={list} loadedKey="devices.list.loaded" />
    </Panel>
  );
}

export function Devices({ c, download }: Readonly<{ c: NetworkCopy; download: boolean }>) {
  const t = useT();
  const scope = useDeviceScope();
  const [params, setParams] = useSearchParams();
  const filters = filtersFromSearch(params);
  const dir = useDirectory(scope.tenantId);
  const system = canSeeSystemDetail(scope.role);
  const list = useDeviceList(scope, buildListQuery(filters));
  const queues = useDeviceHealthIndex(scope, filters, system);
  const set = (next: DeviceFilters) => setParams(filtersToSearch(next), { replace: true });
  return (
    <div className="d-stack">
      <Filters c={c} filters={filters} stores={dir.stores} set={set} />
      <p className="d-muted d-net-note">{t("devices.list.orderNote")}</p>
      {download ? (
        // D6: the POS download stays in the current console (navigator-only, support aware).
        <p className="d-net-act">
          <Link to="/devices/download-pos">{t("devices.download.title")}</Link>
        </p>
      ) : null}
      <Results
        list={list}
        dir={dir}
        queues={queues}
        system={system}
        filters={filters}
        clear={() => set({ storeId: "", trustState: "" })}
        back={params.size > 0 ? `?${params.toString()}` : ""}
      />
    </div>
  );
}
