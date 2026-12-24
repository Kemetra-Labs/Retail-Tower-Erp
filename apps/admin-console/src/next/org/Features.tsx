import { DateTime, type MessageKey, useT } from "@/i18n";
import { aiPlanViewFor } from "@/lib/ai-plan/aiAccess";
import { useAiPlan } from "@/lib/ai-plan/useAiPlan";
import {
  type CountSelfApprovalSetting,
  type CountSessionsReadinessBoundary,
  type CountSessionsSetting,
  getCountSelfApprovalSetting,
  getCountSessionsSetting,
} from "@/lib/count-session-queries";
import {
  type ShipmentTransfersSetting,
  getShipmentTransfersSetting,
} from "@/lib/inventory-queries";
import { type PurchaseOrdersSetting, getPurchaseOrdersSetting } from "@/lib/purchase-order-queries";
import {
  preconditionKey,
  showPreconditionWarning,
  trackedSellingViewFor,
} from "@/lib/trackedSellingLogic";
import {
  canManageTransfersSwitch,
  boundaryKey as transferBoundaryKey,
} from "@/lib/transfersActivationLogic";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useTrackedSellingQuery } from "@/lib/useTrackedSelling";
import { WAREHOUSE_MAPPINGS_LINK, subjectKey, subjectLinkOf } from "@/stock-core/activationDetails";
import {
  REASON_MAX as COUNT_REASON_MAX,
  boundaryKey as countBoundaryKey,
} from "@/stock-core/countLogic";
import {
  type InventoryError,
  type InventoryScope,
  type ReadState,
  useInventoryRead,
} from "@/stock-core/inventoryRead";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import type { PanelFocus } from "../panel/usePanel";
import { Pill } from "../ui";
import { AiPlan, aiPanelFocus, useLastPlan } from "./AiPlan";
import {
  type FeatureId,
  SwitchControl,
  type SwitchHost,
  featurePanel,
  useSwitchHost,
} from "./FeatureSheet";
import {
  Line,
  Person,
  type ReadIssue,
  ReadLine,
  SettingsPanel,
  issueOfResult,
  useLastRead,
} from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";
import {
  useCountSwitch,
  useOrdersSettingSwitch,
  useTrackedSwitch,
  useTransfersSwitch,
} from "./useFeatureSwitches";
import { useOrgWriteCopy } from "./writeCopy";

/**
 * RT-1790 (O2) Organization > Features (RT-1749 S4, S9, S10, S11): batch selling, stock transfers,
 * count sessions and, for the owner only, count self-approval. Each row sends its classic read once
 * (the same client function and query key as the classic panel, so both consoles share the cache),
 * and only while this view is open. Each row shows the state, the last change and, while off, the
 * unmet conditions by code in words. RT-1793 (O5): each row's switch opens its confirm Sheet
 * (`?panel=feature:<id>`, `FeatureSheet`) for the roles the server accepts: owner and tenant admin,
 * the count switch only with all-store access (the server's RT-1730 rule), and self-approval for the
 * tenant's own owner only: a platform admin reads it (RTV-47). RTV-69: a shop with an AI plan also
 * gets its panel (`AiPlan`), with a switch per Ask for the owner.
 */
interface FeatureAccess {
  tenantId: string;
  tenantName: string;
  role: string | null;
  /** Sees what an owner sees; a platform admin does too (`roleCodeOf`). */
  owner: boolean;
  /** Is an owner of this tenant by their own membership. */
  ownerMember: boolean;
  limited: boolean;
  activeStoreId: string | null;
}

/** Where each switch's sheet returns focus: its opener, or the row's heading. */
const SECTION: Readonly<Record<FeatureId, string>> = {
  "tracked-selling": "d-org-f-tracked",
  transfers: "d-org-f-transfers",
  counts: "d-org-f-counts",
  "self-approval": "d-org-f-self",
  "purchase-orders": "d-org-f-orders",
};

const FOCUS: PanelFocus = Object.fromEntries(
  (Object.keys(SECTION) as FeatureId[]).map((id) => [
    featurePanel(id),
    { opener: `${SECTION[id]}-switch`, fallback: `${SECTION[id]}-h` },
  ]),
);

/** The switches this role may change (the server enforces the same). */
function allowedSwitches(access: FeatureAccess): Set<string> {
  const ids: FeatureId[] = [];
  if (trackedSellingViewFor(access.role) === "manage") ids.push("tracked-selling");
  if (canManageTransfersSwitch(access.role)) ids.push("transfers");
  if (canManageTransfersSwitch(access.role) && !access.limited) ids.push("counts");
  if (access.ownerMember) ids.push("self-approval");
  // RTV-59: the server answers 404 to a change without all-store access.
  if (canManageTransfersSwitch(access.role) && !access.limited) ids.push("purchase-orders");
  return new Set(ids.map(featurePanel));
}

function inventoryIssue(read: ReadState<unknown>): ReadIssue | null {
  if (read.isLoading) return { kind: "loading" };
  // A failed re-read over cached settings still says so (the cached values stay shown).
  const failure = read.error ?? read.inlineError;
  if (read.data !== undefined && failure === undefined) return null;
  const error: InventoryError = failure ?? { kind: "generic" };
  if (error.kind === "not-found") return { kind: "unavailable" };
  return { kind: "error", status: statusOf(error.kind), requestId: error.requestId };
}

function statusOf(kind: InventoryError["kind"]): number {
  switch (kind) {
    case "session":
      return 401;
    case "forbidden":
      return 403;
    case "rate-limited":
      return 429;
    default:
      return 0;
  }
}

function StateAndChange({
  s,
  on,
  onKey,
  offKey,
  changedAt,
  changedBy,
}: Readonly<{
  s: SettingsCopy;
  on: boolean;
  onKey: MessageKey;
  offKey: MessageKey;
  /** Undefined when this person is not told the last change. */
  changedAt: string | null | undefined;
  changedBy: string | null;
}>) {
  const t = useT();
  const names = usePeopleNames([changedBy]);
  return (
    <dl className="d-org-kvs">
      <Line label={s.state}>
        <Pill kind={on ? "ok" : "unknown"}>{t(on ? onKey : offKey)}</Pill>
      </Line>
      {changedAt === undefined ? null : (
        <Line label={s.lastChange}>{changedAt ? <DateTime value={changedAt} /> : s.never}</Line>
      )}
      {changedBy ? (
        <Line label={s.by}>
          <Person id={changedBy} names={names} />
        </Line>
      ) : null}
    </dl>
  );
}

/** A condition in words, then its code as machine data (the server's own words are never shown). */
function Code({ text, code }: Readonly<{ text: string; code: string }>) {
  return (
    <span>
      {text}{" "}
      <bdi dir="ltr" className="d-mono">
        ({code})
      </bdi>
    </span>
  );
}

function Unmet({ s, children }: Readonly<{ s: SettingsCopy; children: React.ReactNode }>) {
  return (
    <div className="d-org-unmet">
      <p>{s.unmetTitle}</p>
      <ul>{children}</ul>
    </div>
  );
}

type RowProps = Readonly<{ s: SettingsCopy; access: FeatureAccess; host: SwitchHost }>;

function TrackedSelling({ s, access, host }: RowProps) {
  const t = useT();
  const query = useTrackedSellingQuery(access.tenantId, access.role);
  const sw = useTrackedSwitch(access.tenantId, access.role);
  const issue = issueOfResult(query.isLoading, query.data);
  const setting = query.data?.kind === "ok" ? query.data.setting : undefined;
  // As classic, the switch's answer is never lost: the open sheet keeps the last good read.
  const last = useLastRead(setting);
  const full = last && last.preconditionsMet !== null && last.unmetPreconditions !== null;
  const unmet = setting?.unmetPreconditions ?? [];
  const unmetList =
    unmet.length > 0 ? (
      <Unmet s={s}>
        {unmet.map((code) => {
          const key = preconditionKey(code);
          return (
            <li key={code}>
              <Code text={key ? t(key) : s.unknownCode} code={code} />
            </li>
          );
        })}
      </Unmet>
    ) : null;
  return (
    <SettingsPanel id="d-org-f-tracked" title={t("trackedSelling.title")}>
      {issue ? (
        <ReadLine
          s={s}
          section={t("trackedSelling.title")}
          issue={issue}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {setting ? (
        <>
          <StateAndChange
            s={s}
            on={setting.enabled}
            onKey="trackedSelling.state.on"
            offKey="trackedSelling.state.off"
            changedAt={setting.changedAt}
            changedBy={setting.changedBy}
          />
          {showPreconditionWarning(setting) ? (
            <p className="d-org-warn">{t("trackedSelling.warning.title")}</p>
          ) : null}
          {unmetList}
          {!setting.enabled && setting.preconditionsMet === true ? (
            <p className="d-muted">{s.allMet}</p>
          ) : null}
        </>
      ) : null}
      {/* The manage view needs the full read (classic `isFullSetting`). */}
      {full ? (
        <SwitchControl
          host={host}
          panel={featurePanel("tracked-selling")}
          openerId="d-org-f-tracked-switch"
          title={t("trackedSelling.title")}
          enabled={last.enabled}
          readFailed={setting === undefined}
          reread={() => void query.refetch()}
          label={(on) => t(on ? "trackedSelling.turnOn" : "trackedSelling.turnOff")}
          body={(on) => t(on ? "trackedSelling.sub.manage" : "trackedSelling.confirm.body")}
          unmet={unmetList}
          notReady={last.preconditionsMet === false || unmet.length > 0}
          sw={sw}
          opener={setting !== undefined}
        />
      ) : null}
    </SettingsPanel>
  );
}

function scopeOf(access: FeatureAccess): InventoryScope {
  return { tenantId: access.tenantId, activeStoreId: access.activeStoreId, role: access.role };
}

function Transfers({ s, access, host }: RowProps) {
  const t = useT();
  const c = useOrgWriteCopy();
  const sw = useTransfersSwitch(access.tenantId);
  const read = useInventoryRead<ShipmentTransfersSetting>({
    queryKey: ["transfers", access.tenantId, "activation"],
    scope: scopeOf(access),
    load: getShipmentTransfersSetting,
  });
  const issue = inventoryIssue(read);
  const setting = read.data;
  const unmet = setting && !setting.enabled ? setting.unmetReadiness : [];
  const unmetList =
    unmet.length > 0 ? (
      <Unmet s={s}>
        {unmet.map((u) => (
          <li key={u.code}>
            <Code text={t(transferBoundaryKey(u.code))} code={u.code} />
            {/* RT-1804: the one transfer condition a merchant fixes in the Console. */}
            {u.code === "transit_warehouse_unmapped" ? (
              <Link className="d-org-inlinelink" to={WAREHOUSE_MAPPINGS_LINK.to}>
                {t(WAREHOUSE_MAPPINGS_LINK.labelKey)}
              </Link>
            ) : null}
          </li>
        ))}
      </Unmet>
    ) : null;
  return (
    <SettingsPanel id="d-org-f-transfers" title={t("transfers.activation.title")}>
      {issue ? (
        <ReadLine
          s={s}
          section={t("transfers.activation.title")}
          issue={issue}
          onRetry={read.retry}
        />
      ) : null}
      {setting ? (
        <>
          <StateAndChange
            s={s}
            on={setting.enabled}
            onKey="transfers.activation.on"
            offKey="transfers.activation.off"
            changedAt={setting.changedAt}
            changedBy={setting.changedBy}
          />
          {unmetList}
          {!setting.enabled && setting.readinessMet ? <p className="d-muted">{s.allMet}</p> : null}
          <SwitchControl
            host={host}
            panel={featurePanel("transfers")}
            openerId="d-org-f-transfers-switch"
            title={t("transfers.activation.title")}
            enabled={setting.enabled}
            readFailed={issue !== null}
            reread={read.retry}
            label={(on) => t(on ? "transfers.activation.turnOn" : "transfers.activation.turnOff")}
            body={(on) => (on ? t("transfers.activation.sub") : c.transfersOffBody)}
            unmet={unmetList}
            notReady={setting.readinessMet === false || unmet.length > 0}
            sw={sw}
          />
        </>
      ) : null}
    </SettingsPanel>
  );
}

function CountBoundary({
  s,
  boundary,
  storeName,
}: Readonly<{ s: SettingsCopy; boundary: CountSessionsReadinessBoundary; storeName: string }>) {
  const t = useT();
  const link = subjectLinkOf(boundary.subject);
  const parts = [t(countBoundaryKey(boundary.code))];
  if (boundary.storeId) parts.push(s.storeScoped(storeName));
  return (
    <li>
      <Code text={parts.join(" · ")} code={boundary.code} />
      {link ? (
        <Link className="d-org-inlinelink" to={link.to}>
          {t(link.labelKey)}
        </Link>
      ) : null}
    </li>
  );
}

function Counts({ s, access, host }: RowProps) {
  const t = useT();
  const c = useOrgWriteCopy();
  const sw = useCountSwitch(access.tenantId, "activation");
  const stores = useShell().adapter.useStores().rows;
  const read = useInventoryRead<CountSessionsSetting>({
    queryKey: ["counts", access.tenantId, "activation"],
    scope: scopeOf(access),
    load: getCountSessionsSetting,
  });
  const issue = inventoryIssue(read);
  const setting = read.data;
  const unmet = setting && !setting.enabled ? (setting.unmetReadiness ?? []) : [];
  const storeName = (id: string | null) =>
    stores.find((x) => x.id.toLowerCase() === id?.toLowerCase())?.name ?? id ?? "";
  const unmetList =
    unmet.length > 0 ? (
      <Unmet s={s}>
        {unmet.map((u) => (
          <CountBoundary
            key={`${u.code}|${u.storeId ?? ""}|${subjectKey(u.subject)}`}
            s={s}
            boundary={u}
            storeName={storeName(u.storeId)}
          />
        ))}
      </Unmet>
    ) : null;
  return (
    <SettingsPanel id="d-org-f-counts" title={t("counts.activation.title")}>
      {issue ? (
        <ReadLine s={s} section={t("counts.activation.title")} issue={issue} onRetry={read.retry} />
      ) : null}
      {setting ? (
        <>
          <StateAndChange
            s={s}
            on={setting.enabled}
            onKey="counts.activation.on"
            offKey="counts.activation.off"
            changedAt={setting.changedAt}
            changedBy={setting.changedBy}
          />
          {unmetList}
          {!setting.enabled && setting.readinessMet === true ? (
            <p className="d-muted">{s.allMet}</p>
          ) : null}
          {access.limited ? <p className="d-muted">{s.countsLimited}</p> : null}
          <SwitchControl
            host={host}
            panel={featurePanel("counts")}
            openerId="d-org-f-counts-switch"
            title={t("counts.activation.title")}
            enabled={setting.enabled}
            readFailed={issue !== null}
            reread={read.retry}
            label={(on) => t(on ? "counts.activation.turnOn" : "counts.activation.turnOff")}
            body={(on) => (on ? t("counts.activation.sub") : c.countsOffBody)}
            unmet={unmetList}
            notReady={setting.readinessMet === false || unmet.length > 0}
            sw={sw}
          />
        </>
      ) : null}
    </SettingsPanel>
  );
}

function SelfApproval({ s, access, host }: RowProps) {
  const t = useT();
  const c = useOrgWriteCopy();
  const sw = useCountSwitch(access.tenantId, "self-approval");
  const read = useInventoryRead<CountSelfApprovalSetting>({
    queryKey: ["counts", access.tenantId, "self-approval"],
    scope: scopeOf(access),
    load: getCountSelfApprovalSetting,
  });
  const issue = inventoryIssue(read);
  const setting = read.data;
  return (
    <SettingsPanel id="d-org-f-self" title={t("counts.selfSetting.title")}>
      <p className="d-muted">{s.ownerOnlyNote}</p>
      {issue ? (
        <ReadLine
          s={s}
          section={t("counts.selfSetting.title")}
          issue={issue}
          onRetry={read.retry}
        />
      ) : null}
      {setting ? (
        <>
          <StateAndChange
            s={s}
            on={setting.enabled}
            onKey="counts.selfSetting.on"
            offKey="counts.selfSetting.off"
            changedAt={setting.changedAt}
            changedBy={setting.changedBy}
          />
          {setting.enabled && setting.reason ? (
            <dl className="d-org-kvs">
              <Line label={s.reason}>
                <bdi>{setting.reason}</bdi>
              </Line>
            </dl>
          ) : null}
          <SwitchControl
            host={host}
            panel={featurePanel("self-approval")}
            openerId="d-org-f-self-switch"
            title={t("counts.selfSetting.title")}
            enabled={setting.enabled}
            readFailed={issue !== null}
            reread={read.retry}
            label={(on) => (on ? c.selfOn : c.selfOff)}
            reason={{
              always: false,
              max: COUNT_REASON_MAX,
              label: t("counts.selfSetting.reason"),
              hint: c.reasonHint(COUNT_REASON_MAX),
              error: t("counts.selfSetting.error.reason"),
            }}
            body={(on) => (on ? t("counts.selfSetting.sub") : c.selfOffBody)}
            unmet={null}
            sw={sw}
          />
        </>
      ) : null}
    </SettingsPanel>
  );
}

/** RTV-59 purchase orders: on or off, changed by owner and tenant admin with all-store access. */
function PurchaseOrders({ s, access, host }: RowProps) {
  const t = useT();
  const sw = useOrdersSettingSwitch(access.tenantId);
  const read = useInventoryRead<PurchaseOrdersSetting>({
    queryKey: sw.queryKey,
    scope: scopeOf(access),
    load: getPurchaseOrdersSetting,
  });
  const issue = inventoryIssue(read);
  const setting = typeof read.data?.enabled === "boolean" ? read.data : undefined;
  const canChange = host.allowed.has(featurePanel("purchase-orders"));
  return (
    <SettingsPanel id="d-org-f-orders" title={t("purchaseOrders.switch.title")}>
      <p className="d-muted">{t("purchaseOrders.plain.notSent")}</p>
      {issue ? (
        <ReadLine
          s={s}
          section={t("purchaseOrders.switch.title")}
          issue={issue}
          onRetry={read.retry}
        />
      ) : null}
      {setting ? (
        <>
          <StateAndChange
            s={s}
            on={setting.enabled}
            onKey="purchaseOrders.switch.on"
            offKey="purchaseOrders.switch.off"
            changedAt={canChange ? setting.changedAt : undefined}
            changedBy={setting.changedBy}
          />
          {canChange ? null : <p className="d-muted">{t("purchaseOrders.switch.readOnly")}</p>}
          <SwitchControl
            host={host}
            panel={featurePanel("purchase-orders")}
            openerId="d-org-f-orders-switch"
            title={t("purchaseOrders.switch.title")}
            enabled={setting.enabled}
            readFailed={issue !== null}
            reread={read.retry}
            label={(on) => t(on ? "purchaseOrders.switch.turnOn" : "purchaseOrders.switch.turnOff")}
            body={(on) => t(on ? "purchaseOrders.switch.onBody" : "purchaseOrders.switch.offBody")}
            unmet={null}
            sw={sw}
          />
        </>
      ) : null}
    </SettingsPanel>
  );
}

export function Features({ access }: Readonly<{ access: FeatureAccess }>) {
  const s = useSettingsCopy();
  const ai = useAiPlan({
    tenantId: access.tenantId,
    view: "full",
    enabled: aiPlanViewFor(access.role) === "full",
  });
  const plan = useLastPlan(ai);
  const aiFocus = aiPanelFocus(plan);
  const allowed = allowedSwitches(access);
  if (access.owner) for (const panel of Object.keys(aiFocus)) allowed.add(panel);
  const { host, toast } = useSwitchHost({ ...FOCUS, ...aiFocus }, allowed, access.tenantName);
  return (
    <div className="d-stack">
      <div className="d-org-grid">
        <TrackedSelling s={s} access={access} host={host} />
        <Transfers s={s} access={access} host={host} />
        <Counts s={s} access={access} host={host} />
        {access.owner ? <SelfApproval s={s} access={access} host={host} /> : null}
        <PurchaseOrders s={s} access={access} host={host} />
        <AiPlan
          tenantId={access.tenantId}
          owner={access.owner}
          read={ai}
          model={plan}
          host={host}
        />
      </div>
      {toast}
    </div>
  );
}
