import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useT } from "@/i18n";
import type { DeviceDetail } from "@/lib/device-queries";
import { isPastExpiry, listSearchFrom, revokeReasonKey } from "@/lib/deviceLogic";
import { useDeviceSaleQueue } from "@/lib/useDeviceHealth";
import { useDeviceDetail, useDeviceScope } from "@/lib/useDevices";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import type { NetworkCopy } from "../network/copy";
import {
  DeviceReadFailure,
  LastSeenText,
  SaleQueueText,
  TrustPill,
  When,
} from "../network/deviceParts";
import { useDirectory } from "../network/directory";
import { DEVICES_PATH, devicePath } from "../network/logic";
import { Loading } from "../network/parts";
import { BackLink, Mono } from "../sales/writeParts";
import { Panel } from "../today/parts";
import { Note, Pill } from "../ui";
import { useWorkspaceTitle } from "../workspace";
import "../network/network.css";
import "../sales/writes.css";

/**
 * RT-1794 (N2) a device's page in VNext (RT-1747 section 3.1): the classic detail read (`GET
 * /devices/:id`, the device read roles, a uniform 404) with Overview and History (`?tab=history`),
 * the history naming people through the shared people directory. Times are in the device's store
 * zone. Read only: the lifecycle actions (revoke, retire, replace, move) come with N5b.
 */

type Tab = "overview" | "history";

function Tabs({ tab }: Readonly<{ tab: Tab }>) {
  const t = useT();
  const state = useLocation().state;
  return (
    <nav className="d-tabs d-net-tabs" aria-label={t("devices.detail.tabs")}>
      <Link
        to={{ search: "" }}
        replace
        state={state}
        aria-current={tab === "overview" ? "page" : undefined}
      >
        {t("devices.detail.tab.overview")}
      </Link>
      <Link
        to={{ search: "?tab=history" }}
        replace
        state={state}
        aria-current={tab === "history" ? "page" : undefined}
      >
        {t("devices.detail.tab.history")}
      </Link>
    </nav>
  );
}

function Overview({
  device,
  store,
  zone,
  system,
}: Readonly<{ device: DeviceDetail; store?: string; zone?: string; system: boolean }>) {
  const t = useT();
  const scope = useDeviceScope();
  const [now] = useState(() => Date.now());
  const queue = useDeviceSaleQueue(scope, device.deviceId, system);
  const passed = device.trustState === "active" && isPastExpiry(device.expiresAt, now);
  return (
    <div className="d-net-grid">
      <Panel id="d-net-d1" title={`01 · ${t("devices.detail.tab.overview")}`}>
        <dl className="d-kv d-net-kv">
          <dt>{t("devices.field.trust")}</dt>
          <dd>
            <TrustPill trustState={device.trustState} />
          </dd>
          <dt>{t("devices.field.store")}</dt>
          <dd>
            {store ? (
              <bdi dir="auto">{store}</bdi>
            ) : (
              <span className="d-muted">{t("devices.list.unknownStore")}</span>
            )}
          </dd>
          <dt>{t("devices.field.pairedAt")}</dt>
          <dd>
            <When value={device.createdAt} zone={zone} />
          </dd>
          <dt>{t("devices.field.expiresAt")}</dt>
          <dd>
            <span className="d-net-who">
              <When value={device.expiresAt} zone={zone} />
              {passed ? <Pill kind="warn">{t("devices.attention.pastExpiry")}</Pill> : null}
              <small className="d-muted">{t("devices.field.expiryNote")}</small>
            </span>
          </dd>
          <dt>{t("devices.field.lastSeen")}</dt>
          <dd>
            <LastSeenText
              lastSeenAt={device.lastSeenAt}
              lastSeenSource={device.lastSeenSource}
              zone={zone}
            />
          </dd>
          {device.custodyExceptionShiftId ? (
            <>
              <dt>{t("devices.list.col.attention")}</dt>
              <dd>
                <Pill kind="crit">{t("devices.attention.custody")}</Pill>
              </dd>
            </>
          ) : null}
          {system ? (
            <>
              <dt>{t("devices.field.deviceId")}</dt>
              <dd>
                <Mono value={device.deviceId} />
              </dd>
            </>
          ) : null}
        </dl>
        <p className="d-net-pad d-muted">{t("devices.lastSeen.notHealth")}</p>
      </Panel>
      {system ? (
        <Panel id="d-net-d2" title={`02 · ${t("devices.saleQueue.title")}`}>
          <div className="d-net-pad">
            <SaleQueueText state={queue} zone={zone} />
            <p className="d-muted">{t("devices.saleQueue.note")}</p>
          </div>
        </Panel>
      ) : null}
    </div>
  );
}

function Actor({ id, names }: Readonly<{ id: string | null; names: ReadonlyMap<string, string> }>) {
  const t = useT();
  if (!id) return <span className="d-muted">{t("devices.history.actorNotRecorded")}</span>;
  const name = names.get(id.toLowerCase());
  return name ? <bdi dir="auto">{name}</bdi> : <Mono value={id} />;
}

function ChainLink({ id, system }: Readonly<{ id: string | null; system: boolean }>) {
  const t = useT();
  if (!id) return <span className="d-muted">{t("devices.history.noLink")}</span>;
  return (
    <Link to={devicePath(id)}>
      {system ? <bdi dir="ltr">{id}</bdi> : t("devices.history.openLinked")}
    </Link>
  );
}

function History({
  device,
  zone,
  system,
}: Readonly<{ device: DeviceDetail; zone?: string; system: boolean }>) {
  const t = useT();
  const names = usePeopleNames([device.revokedByUserId, device.retiredByUserId]);
  return (
    <div className="d-net-grid">
      <Panel id="d-net-h1" title={`01 · ${t("devices.history.events")}`}>
        <ol className="d-net-events">
          <li>
            <h3>{t("devices.history.paired")}</h3>
            <When value={device.createdAt} zone={zone} />
          </li>
          {device.revokedAt ? (
            <li>
              <h3>{t("devices.history.revoked")}</h3>
              <When value={device.revokedAt} zone={zone} />
              <dl className="d-kv d-net-kv">
                <dt>{t("devices.history.by")}</dt>
                <dd>
                  <Actor id={device.revokedByUserId} names={names} />
                </dd>
                <dt>{t("devices.history.reason")}</dt>
                <dd>{t(revokeReasonKey(device))}</dd>
                {device.revokeNote ? (
                  <>
                    <dt>{t("devices.history.note")}</dt>
                    <dd>
                      <bdi dir="auto">{device.revokeNote}</bdi>
                    </dd>
                  </>
                ) : null}
              </dl>
            </li>
          ) : null}
          {device.retiredAt ? (
            <li>
              <h3>{t("devices.history.retired")}</h3>
              <When value={device.retiredAt} zone={zone} />
              <dl className="d-kv d-net-kv">
                <dt>{t("devices.history.by")}</dt>
                <dd>
                  <Actor id={device.retiredByUserId} names={names} />
                </dd>
                {device.retireReason ? (
                  <>
                    <dt>{t("devices.history.reason")}</dt>
                    <dd>
                      <bdi dir="auto">{device.retireReason}</bdi>
                    </dd>
                  </>
                ) : null}
              </dl>
            </li>
          ) : null}
        </ol>
        {device.revokedAt ? null : (
          <p className="d-net-pad d-muted">{t("devices.history.noRevoke")}</p>
        )}
      </Panel>
      <Panel id="d-net-h2" title={`02 · ${t("devices.history.chain")}`}>
        <dl className="d-kv d-net-kv">
          <dt>{t("devices.history.replaces")}</dt>
          <dd>
            <ChainLink id={device.replacesDeviceId} system={system} />
          </dd>
          <dt>{t("devices.history.replacedBy")}</dt>
          <dd>
            <ChainLink id={device.replacedByDeviceId} system={system} />
          </dd>
        </dl>
      </Panel>
    </div>
  );
}

export function DevicePage({
  c,
  deviceId,
}: Readonly<{ c: NetworkCopy; deviceId: string }>): React.JSX.Element {
  const t = useT();
  const scope = useDeviceScope();
  const [params] = useSearchParams();
  // Back keeps the list's filters, as the list put them in the navigation state (classic rule).
  const back = listSearchFrom(useLocation().state);
  const tab: Tab = params.get("tab") === "history" ? "history" : "overview";
  const read = useDeviceDetail(scope, deviceId);
  const dir = useDirectory(scope.tenantId);
  const system = canSeeSystemDetail(scope.role);
  const device = read.device;
  // An empty label is no label (classic tests truthiness).
  const title = device?.label || t("devices.detail.unlabelledTitle");
  useWorkspaceTitle(c.title, device ? title : t("devices.list.title"), true);
  let body: React.ReactNode = null;
  if (read.isLoading || (device && !dir.ready)) {
    body = <Loading label={t("devices.detail.loadingNoun")} height={360} />;
  } else if (read.error) {
    body = (
      <DeviceReadFailure
        error={read.error}
        notAvailable="devices.detail.notFound"
        retry={read.retry}
      />
    );
  } else if (device) {
    const zone = dir.zoneOf(device.storeId);
    body = (
      <>
        <Tabs tab={tab} />
        {/* Without a known zone the times are UTC, and the page says so (classic). */}
        <p className="d-muted">
          {t.rich("devices.detail.zoneNote", { zone: <bdi dir="ltr">{zone ?? "UTC"}</bdi> })}
        </p>
        {device.custodyExceptionShiftId ? (
          // Classic shows it as a danger alert: an open custody exception needs action.
          <Note kind="crit" title={t("devices.custody.title")}>
            <p>
              {t.rich("devices.custody.body", {
                shift: <bdi dir="ltr">{device.custodyExceptionShiftId}</bdi>,
              })}
            </p>
          </Note>
        ) : null}
        {tab === "history" ? (
          <History device={device} zone={zone} system={system} />
        ) : (
          <Overview
            device={device}
            store={dir.nameOf(device.storeId)}
            zone={zone}
            system={system}
          />
        )}
      </>
    );
  }
  return (
    <div className="d-stack">
      <div className="d-net-backrow">
        <BackLink to={`${DEVICES_PATH}${back}`} label={t("devices.detail.back")} />
      </div>
      <div className="d-wshead d-net-pagehead">
        <div>
          <h1 tabIndex={-1}>{device ? <bdi dir="auto">{title}</bdi> : t("devices.list.title")}</h1>
          {device ? (
            <div className="sub">
              <TrustPill trustState={device.trustState} />
            </div>
          ) : null}
        </div>
      </div>
      {body}
    </div>
  );
}
