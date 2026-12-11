import { DateTime, type MessageKey, useT } from "@/i18n";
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
import { preconditionKey, showPreconditionWarning } from "@/lib/trackedSellingLogic";
import { boundaryKey as transferBoundaryKey } from "@/lib/transfersActivationLogic";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useTrackedSellingQuery } from "@/lib/useTrackedSelling";
import { subjectKey, subjectLinkOf } from "@/stock-core/activationDetails";
import { boundaryKey as countBoundaryKey } from "@/stock-core/countLogic";
import {
  type InventoryError,
  type InventoryScope,
  type ReadState,
  useInventoryRead,
} from "@/stock-core/inventoryRead";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { Pill } from "../ui";
import {
  ClassicChange,
  Line,
  Person,
  type ReadIssue,
  ReadLine,
  SettingsPanel,
  issueOfResult,
} from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";

/**
 * RT-1790 (O2) Organization > Features (RT-1749 S4, S9, S10, S11): batch selling, stock transfers,
 * count sessions and, for the owner only, count self-approval. Each row sends its classic read once
 * (the same client function and query key as the classic panel, so both consoles share the cache),
 * and only while this view is open. Each row shows the state, the last change and, while off, the
 * unmet conditions by code in words; the switches stay on the classic screens until O5. The count
 * switch is offered only with all-store access (the server's RT-1730 rule).
 */
interface FeatureAccess {
  tenantId: string;
  role: string | null;
  owner: boolean;
  limited: boolean;
  activeStoreId: string | null;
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
  changedAt: string | null;
  changedBy: string | null;
}>) {
  const t = useT();
  const names = usePeopleNames([changedBy]);
  return (
    <dl className="d-org-kvs">
      <Line label={s.state}>
        <Pill kind={on ? "ok" : "unknown"}>{t(on ? onKey : offKey)}</Pill>
      </Line>
      <Line label={s.lastChange}>{changedAt ? <DateTime value={changedAt} /> : s.never}</Line>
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

function TrackedSelling({ s, access }: Readonly<{ s: SettingsCopy; access: FeatureAccess }>) {
  const t = useT();
  const query = useTrackedSellingQuery(access.tenantId, access.role);
  const issue = issueOfResult(query.isLoading, query.data);
  const setting = query.data?.kind === "ok" ? query.data.setting : undefined;
  const unmet = setting?.unmetPreconditions ?? [];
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
          {unmet.length > 0 ? (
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
          ) : null}
          {!setting.enabled && setting.preconditionsMet === true ? (
            <p className="d-muted">{s.allMet}</p>
          ) : null}
          <ClassicChange s={s} to="/settings" />
        </>
      ) : null}
    </SettingsPanel>
  );
}

function scopeOf(access: FeatureAccess): InventoryScope {
  return { tenantId: access.tenantId, activeStoreId: access.activeStoreId, role: access.role };
}

function Transfers({ s, access }: Readonly<{ s: SettingsCopy; access: FeatureAccess }>) {
  const t = useT();
  const read = useInventoryRead<ShipmentTransfersSetting>({
    queryKey: ["transfers", access.tenantId, "activation"],
    scope: scopeOf(access),
    load: getShipmentTransfersSetting,
  });
  const issue = inventoryIssue(read);
  const setting = read.data;
  const unmet = setting && !setting.enabled ? setting.unmetReadiness : [];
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
          {unmet.length > 0 ? (
            <Unmet s={s}>
              {unmet.map((u) => (
                <li key={u.code}>
                  <Code text={t(transferBoundaryKey(u.code))} code={u.code} />
                </li>
              ))}
            </Unmet>
          ) : null}
          {!setting.enabled && setting.readinessMet ? <p className="d-muted">{s.allMet}</p> : null}
          <ClassicChange s={s} to="/inventory/transfers" />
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

function Counts({ s, access }: Readonly<{ s: SettingsCopy; access: FeatureAccess }>) {
  const t = useT();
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
          {unmet.length > 0 ? (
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
          ) : null}
          {!setting.enabled && setting.readinessMet === true ? (
            <p className="d-muted">{s.allMet}</p>
          ) : null}
          {access.limited ? (
            <p className="d-muted">{s.countsLimited}</p>
          ) : (
            <CountsChange s={s} access={access} />
          )}
        </>
      ) : null}
    </SettingsPanel>
  );
}

/**
 * The count switches live on a store's Counts page in the classic console: link to the active
 * store's page, or (all stores) to the store list with a note saying where the switch is.
 */
function CountsChange({ s, access }: Readonly<{ s: SettingsCopy; access: FeatureAccess }>) {
  const store = access.activeStoreId;
  if (store) {
    return <ClassicChange s={s} to={`/inventory/stores/${encodeURIComponent(store)}/counts`} />;
  }
  return (
    <>
      <p className="d-muted">{s.countsWhere}</p>
      <ClassicChange s={s} to="/inventory" />
    </>
  );
}

function SelfApproval({ s, access }: Readonly<{ s: SettingsCopy; access: FeatureAccess }>) {
  const t = useT();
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
          <CountsChange s={s} access={access} />
        </>
      ) : null}
    </SettingsPanel>
  );
}

export function Features({ access }: Readonly<{ access: FeatureAccess }>) {
  const s = useSettingsCopy();
  return (
    <div className="d-stack">
      <div className="d-org-grid">
        <TrackedSelling s={s} access={access} />
        <Transfers s={s} access={access} />
        <Counts s={s} access={access} />
        {access.owner ? <SelfApproval s={s} access={access} /> : null}
      </div>
    </div>
  );
}
