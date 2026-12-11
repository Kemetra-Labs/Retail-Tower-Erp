import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useT } from "@/i18n";
import type { DeviceDetail } from "@/lib/device-queries";
import { isPastExpiry, listSearchFrom, revokeReasonKey } from "@/lib/deviceLogic";
import type { FlowAction } from "@/lib/flowTypes";
import { actionsFor } from "@/lib/lifecycleLogic";
import { useDeviceSaleQueue } from "@/lib/useDeviceHealth";
import { useDeviceDetail, useDeviceScope } from "@/lib/useDevices";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useRateLimit } from "@/lib/useRateLimit";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { LifecycleSheet } from "../network/LifecycleSheet";
import type { NetworkCopy } from "../network/copy";
import {
  DeviceReadFailure,
  LastSeenText,
  SaleQueueText,
  TrustPill,
  When,
} from "../network/deviceParts";
import { type Directory, useDirectory } from "../network/directory";
import {
  ACTIONS_HEADING,
  ACTION_LABELS,
  LIFECYCLE_OPENERS,
  LIFECYCLE_PANEL,
  actionButtonId,
  actionOfPanel,
  isDestructive,
  orderedActions,
} from "../network/lifecycleWriteLogic";
import { DEVICES_PATH, PAIRING_PATH, devicePath } from "../network/logic";
import { Loading } from "../network/parts";
import { usePanelDraft } from "../panel/draft";
import { usePanel } from "../panel/usePanel";
import { BackLink, Mono } from "../sales/writeParts";
import { Panel } from "../today/parts";
import { Button, Note, Pill } from "../ui";
import { useWorkspaceTitle } from "../workspace";
import "../network/network.css";
import "../sales/writes.css";

/**
 * RT-1794 (N2) a device's page in VNext (RT-1747 section 3.1): the classic detail read (`GET
 * /devices/:id`, the device read roles, a uniform 404) with Overview and History (`?tab=history`),
 * the history naming people through the shared people directory. Times are in the device's store
 * zone. RT-1799 (N5b) adds the lifecycle actions (revoke, retire, replace, move), each in a sheet
 * behind the server's impact preview.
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

/**
 * RT-1799 (N5b) the lifecycle actions: four separate actions from `actionsFor(trust)` (no generic
 * "deactivate", no bulk), the destructive ones last; a retired device is closed out and offers none.
 * Whether an offered action may proceed is the server's answer, in its sheet.
 */
function DeviceActions({
  device,
  onOpen,
}: Readonly<{ device: DeviceDetail; onOpen: (action: FlowAction) => void }>) {
  const t = useT();
  const actions = orderedActions(device.trustState);
  return (
    <Panel id={ACTIONS_HEADING} title={t("devices.actions.label")}>
      <div className="d-net-pad d-stack">
        {device.trustState === "retired" ? (
          <p className="d-muted">{t("devices.actions.closed")}</p>
        ) : actions.length === 0 ? null : (
          <>
            <div className="d-net-member-acts">
              {actions.map((action) => (
                <Button
                  key={action}
                  id={actionButtonId(action)}
                  variant={isDestructive(action) ? "danger" : "secondary"}
                  onClick={() => onOpen(action)}
                >
                  {t(ACTION_LABELS[action])}
                </Button>
              ))}
            </div>
            <p className="d-muted">{t("devices.actions.hint")}</p>
          </>
        )}
      </div>
    </Panel>
  );
}

/**
 * The page's one lifecycle sheet (`?panel=device-<action>`). It shows while the URL names an action
 * the device offers, while a write holds it, and once done until closed: a revoke refetches the
 * device, which then no longer offers revoke, and the done step (or an issued code) must stay.
 */
/** Why the page keeps a sheet the URL no longer names. */
interface Kept {
  action: FlowAction;
  /** done: its outcome shows; code: a one-time code shows (Back asks first); opening: a hand-over. */
  hold: "done" | "code" | "opening";
}

/** Focus after a kept sheet goes: its opener if it is still there, else the actions heading. */
function focusAfter(action: FlowAction): void {
  if (document.activeElement && document.activeElement !== document.body) return;
  const target =
    document.getElementById(actionButtonId(action)) ?? document.getElementById(ACTIONS_HEADING);
  if (target && !target.matches("button")) target.setAttribute("tabindex", "-1");
  target?.focus({ preventScroll: true });
}

function useLifecycleSheet() {
  const shows = (v: string) => actionOfPanel(v) !== null;
  const panel = usePanel(LIFECYCLE_OPENERS, shows);
  const draft = usePanelDraft(panel, shows);
  const [kept, setKept] = useState<Kept | null>(null);
  const [opening, setOpening] = useState(0);
  const url = panel.panel;
  const dropped = useRef<FlowAction | null>(null);
  // A done revoke or retire has nothing to protect: Back closes it (RT-1744). A hand-over ends once
  // the URL names its panel. A shown code stays until its own question is answered.
  useEffect(() => {
    if (!kept) return;
    const left = kept.hold === "done" && url === null;
    const arrived = kept.hold === "opening" && url === LIFECYCLE_PANEL[kept.action];
    // A hand-over that arrived is not a sheet going away: nothing to give focus back to.
    if (arrived) dropped.current = null;
    if (left || arrived) setKept(null);
  }, [kept, url]);
  useEffect(() => {
    if (kept) dropped.current = kept.hold === "opening" ? null : kept.action;
    else if (dropped.current) {
      focusAfter(dropped.current);
      dropped.current = null;
    }
  }, [kept]);
  const open = (action: FlowAction, replace = false) => {
    draft.current = null;
    // A hand-over keeps the next sheet shown while the URL moves to it (no flash of the old one).
    setKept(replace ? { action, hold: "opening" } : null);
    setOpening((n) => n + 1);
    panel.open(LIFECYCLE_PANEL[action], { replace });
  };
  const close = () => {
    setKept(null);
    panel.close();
  };
  return { panel, draft, kept, setKept, opening, open, close };
}

function SheetFor({
  c,
  device,
  dir,
  sheet,
}: Readonly<{
  c: NetworkCopy;
  device: DeviceDetail;
  dir: Directory;
  sheet: ReturnType<typeof useLifecycleSheet>;
}>) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const waiting = useRateLimit().active;
  const named = actionOfPanel(sheet.panel.panel);
  const offered = named !== null && actionsFor(device.trustState).includes(named);
  const action = sheet.kept?.action ?? (offered ? named : null);
  if (!action) return null;
  return (
    <LifecycleSheet
      key={`${action}:${sheet.opening}`}
      c={c}
      action={action}
      device={device}
      directory={dir}
      draft={sheet.draft}
      waiting={waiting}
      onClose={sheet.close}
      onKept={(code) => sheet.setKept({ action, hold: code ? "code" : "done" })}
      onReplace={() => sheet.open("replace", true)}
      onForward={() => void navigate(1)}
      onCodes={() => {
        void qc.invalidateQueries({ queryKey: ["devices", "pairing-codes"] });
        void navigate(PAIRING_PATH);
      }}
    />
  );
}

/** The loaded device: tabs, the zone note, the custody alert, the actions, then the tab's panels. */
function DeviceBody({
  device,
  dir,
  tab,
  system,
  onOpen,
}: Readonly<{
  device: DeviceDetail;
  dir: Directory;
  tab: Tab;
  system: boolean;
  onOpen: (action: FlowAction) => void;
}>) {
  const t = useT();
  const zone = dir.zoneOf(device.storeId);
  return (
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
      <DeviceActions device={device} onOpen={onOpen} />
      {tab === "history" ? (
        <History device={device} zone={zone} system={system} />
      ) : (
        <Overview device={device} store={dir.nameOf(device.storeId)} zone={zone} system={system} />
      )}
    </>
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
  const sheet = useLifecycleSheet();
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
    body = (
      <DeviceBody
        device={device}
        dir={dir}
        tab={tab}
        system={system}
        onOpen={(action) => sheet.open(action)}
      />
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
      {device && dir.ready ? <SheetFor c={c} device={device} dir={dir} sheet={sheet} /> : null}
    </div>
  );
}
