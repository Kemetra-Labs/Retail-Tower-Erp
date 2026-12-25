import { useStoreLimited } from "@/context/useStoreAccess";
import type { PricingOfflineSettingsSchema } from "@/generated/schema";
import { DateTime, useT } from "@/i18n";
import type { OfflineValue } from "@/lib/pricing-offline-settings-queries";
import { usePeopleNames } from "@/lib/usePeopleNames";
import {
  Line,
  Person,
  type ReadIssue,
  ReadLine,
  SettingsPanel,
  issueOfResult,
  useLastRead,
} from "../org/parts";
import { useSettingsCopy } from "../org/settingsCopy";
import { SavedToast, useToast } from "../panel/Toast";
import { type DraftRef, usePanelDraft } from "../panel/draft";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { Button, Pill } from "../ui";
import { OfflineSheet, shownValue } from "./OfflineSheet";
import { type OfflineCopy, useOfflineCopy } from "./copy";
import {
  NUMBER_FIELDS,
  ORG_PANEL,
  STORE_CLEAR_PANEL,
  STORE_SET_PANEL,
  canReadStoreOffline,
  canSetStoreOverride,
} from "./logic";
import {
  storeCurrent,
  tenantCurrent,
  useStoreOffline,
  useTenantOffline,
} from "./useOfflineSettings";
import "../org/org.css";

/**
 * RTV-20 B6: what tills do with prices they have not checked lately. The organization's value
 * (Organization > Offline prices) and what one store's tills receive (the store's page). The values
 * are shown as Backend-Core resolves them; nothing is computed here, and the screens never say which
 * pricing an organization is on.
 */
type Schemas = PricingOfflineSettingsSchema.components["schemas"];
type Change = Schemas["PricingOfflineSettingsChange"];
type Source = "system" | "tenant" | "store";

const KEYS = ["offlineMode", ...NUMBER_FIELDS.map((f) => f.key)] as const;

type StoreChange = Schemas["StorePricingOfflineSettingsChange"];

/**
 * Who changed this level last. A store's history is its own setting's only: the organization's
 * changes are not in it, so "never set" and "removed" are said as such.
 */
function LastChange({
  c,
  change,
  store,
}: Readonly<{ c: OfflineCopy; change: Change | StoreChange | null; store: boolean }>) {
  const s = useSettingsCopy();
  const names = usePeopleNames([change?.createdByUserId]);
  if (!change) {
    return store ? (
      <Line label={c.ownSetting}>{c.neverSet}</Line>
    ) : (
      <Line label={s.lastChange}>{s.never}</Line>
    );
  }
  return (
    <>
      {"kind" in change && change.kind === "clear" ? (
        <Line label={c.ownSetting}>{c.removed}</Line>
      ) : null}
      <Line label={c.changedAt}>
        <DateTime value={change.createdAt} />
      </Line>
      <Line label={s.by}>
        <Person id={change.createdByUserId} names={names} />
      </Line>
      <Line label={s.reason}>
        <bdi>{change.reason}</bdi>
      </Line>
    </>
  );
}

/** The settings in force; a store also shows the organization's value where its own differs. */
function Values({
  c,
  value,
  organization,
  source,
  change,
}: Readonly<{
  c: OfflineCopy;
  value: OfflineValue;
  organization?: OfflineValue;
  source: Source;
  change: Change | StoreChange | null;
}>) {
  return (
    <dl className="d-org-kvs">
      {KEYS.map((key) => {
        const shown = shownValue(c, value, key);
        const orgShown = organization ? shownValue(c, organization, key) : shown;
        return (
          <Line key={key} label={key === "offlineMode" ? c.modeLabel : c.field[key]}>
            {shown}
            {orgShown === shown ? null : (
              <div className="d-muted">{c.organizationValue(orgShown)}</div>
            )}
          </Line>
        );
      })}
      <Line label={c.source}>
        <Pill kind="info">{c.sourceName[source]}</Pill>
      </Line>
      <LastChange c={c} change={change} store={organization !== undefined} />
    </dl>
  );
}

function Body({
  c,
  issue,
  onRetry,
  children,
}: Readonly<{
  c: OfflineCopy;
  issue: ReadIssue | null;
  onRetry: () => void;
  children: React.ReactNode;
}>) {
  const s = useSettingsCopy();
  return (
    <>
      <p className="d-muted">{c.noEffectYet}</p>
      {issue ? <ReadLine s={s} section={c.title} issue={issue} onRetry={onRetry} /> : children}
    </>
  );
}

const ORG_FOCUS: PanelFocus = {
  [ORG_PANEL]: { opener: "d-offline-edit", fallback: "d-offline-h" },
};

export function OrgOfflinePrices({
  tenantId,
  tenantName,
  canEdit,
}: Readonly<{ tenantId: string; tenantName: string; canEdit: boolean }>): React.JSX.Element {
  const c = useOfflineCopy();
  const t = useT();
  const limited = useStoreLimited();
  const mayEdit = canEdit && !limited;
  const { read, isLoading, refetch, reread } = useTenantOffline(tenantId);
  const data = read?.kind === "ok" ? read.data : undefined;
  const last = useLastRead(data);
  const shows = (v: string) => mayEdit && v === ORG_PANEL;
  const panel = usePanel(ORG_FOCUS, shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();
  return (
    <SettingsPanel id="d-offline" title={c.title}>
      <Body c={c} issue={issueOfResult(isLoading, read)} onRetry={refetch}>
        {data ? (
          <Values
            c={c}
            value={data.tenantLevel.value}
            source={data.tenantLevel.policySource ?? "system"}
            change={data.latestChange}
          />
        ) : null}
      </Body>
      {canEdit && limited ? <p className="d-muted">{t("settings.needsAllStores")}</p> : null}
      {mayEdit ? (
        <div className="d-org-actions">
          <Button id="d-offline-edit" disabled={!data} onClick={() => panel.open(ORG_PANEL)}>
            {c.changeOrg}
          </Button>
        </div>
      ) : null}
      {mayEdit && last && panel.panel === ORG_PANEL ? (
        <OfflineSheet
          c={c}
          target={{ level: "tenant", tenantId }}
          title={c.changeOrg}
          name={tenantName}
          current={tenantCurrent(last)}
          reread={async () => {
            const fresh = await reread();
            return fresh && tenantCurrent(fresh);
          }}
          draft={draft}
          onClose={panel.close}
          onSaved={() => {
            toast.note(c.saved);
            panel.close();
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </SettingsPanel>
  );
}

interface StoreProps {
  tenantId: string;
  store: { id: string; name: string };
  role: string | null;
  panel: ReturnType<typeof usePanel>;
  draft: DraftRef;
  note: (text: string) => void;
}

function StoreSection({ tenantId, store, role, panel, draft, note }: Readonly<StoreProps>) {
  const c = useOfflineCopy();
  const { read, isLoading, refetch, reread } = useStoreOffline(tenantId, store.id);
  const data = read?.kind === "ok" ? read.data : undefined;
  const last = useLastRead(data);
  const owner = canSetStoreOverride(role);
  const open = panel.panel;
  const sheet = owner && (open === STORE_SET_PANEL || open === STORE_CLEAR_PANEL);
  const clearing = open === STORE_CLEAR_PANEL;
  return (
    <SettingsPanel id="d-net-s6" title={`06 · ${c.title}`}>
      <Body c={c} issue={issueOfResult(isLoading, read)} onRetry={refetch}>
        {data ? (
          <Values
            c={c}
            value={data.effective.value}
            organization={data.tenantLevel.value}
            source={data.effective.policySource}
            change={data.latestChange}
          />
        ) : null}
      </Body>
      {owner ? (
        <div className="d-org-actions">
          <Button id="d-net-offline" disabled={!data} onClick={() => panel.open(STORE_SET_PANEL)}>
            {c.setStore}
          </Button>
          {data?.effective.policySource === "store" ? (
            <Button id="d-net-offline-clear" onClick={() => panel.open(STORE_CLEAR_PANEL)}>
              {c.clearStore}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="d-muted">{c.ownerOnly}</p>
      )}
      {sheet && last ? (
        <OfflineSheet
          key={open}
          c={c}
          target={{ level: "store", tenantId, storeId: store.id, clear: clearing }}
          title={clearing ? c.clearStore : c.setStore}
          name={store.name}
          current={storeCurrent(last)}
          reread={async () => {
            const fresh = await reread();
            return fresh && storeCurrent(fresh);
          }}
          draft={draft}
          onClose={panel.close}
          onSaved={() => {
            note(c.saved);
            panel.close();
          }}
        />
      ) : null}
    </SettingsPanel>
  );
}

/** The store page's section; a role that may not read it sends no request and sees nothing. */
export function StoreOfflinePrices(p: Readonly<StoreProps>): React.JSX.Element | null {
  return canReadStoreOffline(p.role) ? <StoreSection {...p} /> : null;
}
