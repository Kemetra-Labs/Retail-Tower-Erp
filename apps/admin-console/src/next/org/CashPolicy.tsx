import { useStoreLimited } from "@/context/useStoreAccess";
import { DateTime, type MessageKey, useT } from "@/i18n";
import type {
  CashVariancePolicyRevision,
  TenantCashVariancePolicy,
} from "@/lib/cash-variance-policy-queries";
import {
  type ReadResult,
  policyKeys,
  useTenantPolicy,
  useTenantRevisions,
} from "@/lib/useCashPolicy";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { ScrollRegion } from "../table";
import { Button, Pill } from "../ui";
import { LoadMoreButton } from "../workspace";
import { POLICY_PANEL, PolicySheet } from "./PolicySheet";
import { useOrgCopy } from "./copy";
import { Line, Person, PolicyValue, type ReadIssue, ReadLine, SettingsPanel } from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";
import { useOrgWriteCopy } from "./writeCopy";

/**
 * RT-1790 (O2) Organization > Shift variance policy (RT-1749 S1): the tenant default and its
 * revision history, read only when this view opens. The reads are the classic ones
 * (`useTenantPolicy`, `useTenantRevisions`, the same query keys), and both are audited by the
 * server, so nothing else in the workspace sends them. Owner and tenant admin change the default
 * in the side sheet (O3, `PolicySheet`); store overrides live on each store (D2).
 */
const SOURCE_KEY = {
  system: "cashPolicy.source.system",
  tenant: "cashPolicy.source.tenant",
  store: "cashPolicy.source.store",
} as const satisfies Record<string, MessageKey>;

const STATE_KEY: Record<CashVariancePolicyRevision["state"], MessageKey> = {
  current: "cashPolicy.history.state.current",
  superseded: "cashPolicy.history.state.superseded",
  expired: "cashPolicy.history.state.expired",
};

/** A read result as the panel shows it: nothing yet, not available, failed, or the policy. */
function policyIssue(
  isLoading: boolean,
  result: ReadResult<unknown> | undefined,
): ReadIssue | null {
  if (isLoading || !result) return { kind: "loading" };
  if (result.kind === "ok") return null;
  if (result.status === 404) return { kind: "unavailable" };
  return { kind: "error", status: result.status, requestId: result.requestId };
}

const HISTORY_COLS: readonly MessageKey[] = [
  "cashPolicy.history.col.when",
  "cashPolicy.history.col.change",
  "cashPolicy.history.col.value",
  "cashPolicy.history.col.reason",
  "cashPolicy.history.col.by",
  "cashPolicy.history.col.state",
];

function Current({ s, policy }: Readonly<{ s: SettingsCopy; policy: TenantCashVariancePolicy }>) {
  const t = useT();
  const { tenantDefault, latestRevision } = policy;
  const names = usePeopleNames([latestRevision?.createdByUserId]);
  return (
    <dl className="d-org-kvs">
      <Line label={t("cashPolicy.field.default")}>
        <PolicyValue value={tenantDefault.policyValue} />
      </Line>
      <Line label={t("cashPolicy.field.source")}>
        <Pill kind="info">{t(SOURCE_KEY[tenantDefault.policySource])}</Pill>
      </Line>
      {latestRevision ? (
        <>
          <Line label={t("cashPolicy.field.changedAt")}>
            <DateTime value={latestRevision.effectiveFrom} />
          </Line>
          <Line label={t("cashPolicy.field.changedBy")}>
            <Person id={latestRevision.createdByUserId} names={names} />
          </Line>
          <Line label={s.reason}>
            <bdi>{latestRevision.reason}</bdi>
          </Line>
        </>
      ) : (
        <Line label={s.lastChange}>{s.never}</Line>
      )}
    </dl>
  );
}

function RevisionRow({
  revision,
  names,
}: Readonly<{ revision: CashVariancePolicyRevision; names: ReadonlyMap<string, string> }>) {
  const t = useT();
  const shown = revision.policyValue ? (
    <PolicyValue value={revision.policyValue} />
  ) : (
    t("cashPolicy.history.noValue")
  );
  return (
    <tr>
      <td>
        <DateTime value={revision.effectiveFrom} />
      </td>
      <td>
        {t(
          revision.kind === "set" ? "cashPolicy.history.kind.set" : "cashPolicy.history.kind.clear",
        )}
        {revision.permanent ? <Pill kind="warn">{t("cashPolicy.override.permanent")}</Pill> : null}
      </td>
      <td>{shown}</td>
      <td>
        <bdi>{revision.reason}</bdi>
      </td>
      <td>
        <Person id={revision.createdByUserId} names={names} />
      </td>
      <td>{t(STATE_KEY[revision.state])}</td>
    </tr>
  );
}

function History({ tenantId }: Readonly<{ tenantId: string }>) {
  const t = useT();
  const c = useOrgCopy();
  const s = useSettingsCopy();
  const list = useTenantRevisions({ tenantId });
  const names = usePeopleNames(list.rows.map((r) => r.createdByUserId));
  return (
    <section className="d-panel d-org-setting" aria-labelledby="d-org-history-h">
      <div className="d-panel__h">
        <h2 id="d-org-history-h">{t("cashPolicy.history.title")}</h2>
      </div>
      {list.failed ? (
        <div className="d-org-pad">
          <ReadLine
            s={s}
            section={t("cashPolicy.history.title")}
            issue={{
              kind: "error",
              status: list.failure?.status ?? 0,
              requestId: list.failure?.requestId,
            }}
            onRetry={list.refetch}
          />
        </div>
      ) : null}
      {list.rows.length > 0 ? (
        <ScrollRegion caption={t("cashPolicy.history.caption")}>
          <table className="d-table">
            <caption className="d-sr">{t("cashPolicy.history.caption")}</caption>
            <thead>
              <tr>
                {HISTORY_COLS.map((key) => (
                  <th key={key} scope="col">
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.rows.map((r) => (
                <RevisionRow key={r.revisionId} revision={r} names={names} />
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      ) : null}
      {!list.isLoading && !list.failed && list.rows.length === 0 ? (
        <p className="d-muted d-org-pad">{t("cashPolicy.history.empty")}</p>
      ) : null}
      {list.hasMore ? (
        <div className="d-org-foot">
          <LoadMoreButton
            busy={list.isFetchingNextPage}
            onLoad={list.loadMore}
            label={c.loadMore}
            busyLabel={c.loadingMore}
          />
        </div>
      ) : null}
    </section>
  );
}

const POLICY_FOCUS: PanelFocus = {
  [POLICY_PANEL]: { opener: "d-org-publish", fallback: "d-org-cash-h" },
};

/** The publish sheet and its toast; the sheet keeps the last policy it was shown (a failed re-read). */
function Publish({
  tenantId,
  tenantName,
  policy,
  canPublish,
}: Readonly<{
  tenantId: string;
  tenantName: string;
  policy: TenantCashVariancePolicy | undefined;
  canPublish: boolean;
}>) {
  const c = useOrgWriteCopy();
  const t = useT();
  const shows = (value: string) => canPublish && value === POLICY_PANEL;
  const panel = usePanel(POLICY_FOCUS, shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();
  const reading = useIsFetching({ queryKey: policyKeys.tenant({ tenantId }) }) > 0;
  const [last, setLast] = useState(policy);
  if (policy && policy !== last) setLast(policy);
  const qc = useQueryClient();
  if (!canPublish) return null;
  return (
    <>
      <div className="d-org-actions">
        <Button id="d-org-publish" disabled={!policy} onClick={() => panel.open(POLICY_PANEL)}>
          {t("cashPolicy.form.tenantTitle")}
        </Button>
      </div>
      {panel.panel === POLICY_PANEL && last ? (
        <PolicySheet
          c={c}
          tenantId={tenantId}
          tenantName={tenantName}
          policy={last}
          reading={reading}
          readFailed={policy === undefined}
          reread={() => void qc.invalidateQueries({ queryKey: policyKeys.tenant({ tenantId }) })}
          draft={draft}
          onClose={panel.close}
          onSaved={() => {
            toast.note(t("cashPolicy.form.saved"));
            panel.close();
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}

export function CashPolicy({
  tenantId,
  tenantName,
  canSeeStores,
  canPublish,
}: Readonly<{
  tenantId: string;
  tenantName: string;
  canSeeStores: boolean;
  /** Owner and tenant admin (classic `canConfigurePolicy`) change the default here (O3). */
  canPublish: boolean;
}>) {
  const s = useSettingsCopy();
  const c = useOrgCopy();
  const t = useT();
  const limited = useStoreLimited();
  const read = useTenantPolicy({ tenantId });
  const issue = policyIssue(read.isLoading, read.result);
  const policy = read.result?.kind === "ok" ? read.result.data : undefined;
  return (
    <div className="d-stack">
      <SettingsPanel id="d-org-cash" title={c.tCash}>
        {issue ? (
          <ReadLine s={s} section={c.tCash} issue={issue} onRetry={() => void read.refetch()} />
        ) : null}
        {policy ? (
          <>
            <Current s={s} policy={policy} />
            <p className="d-muted">
              {s.storeOverrides}
              {canSeeStores ? (
                <Link className="d-org-inlinelink" to="/next/network/stores">
                  {s.storeList}
                </Link>
              ) : null}
            </p>
          </>
        ) : null}
        {canPublish && limited ? <p className="d-muted">{t("settings.needsAllStores")}</p> : null}
        <Publish
          tenantId={tenantId}
          tenantName={tenantName}
          policy={policy}
          canPublish={canPublish && !limited}
        />
      </SettingsPanel>
      {policy ? <History tenantId={tenantId} /> : null}
    </div>
  );
}
