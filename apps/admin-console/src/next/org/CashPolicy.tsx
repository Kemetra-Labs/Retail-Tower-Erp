import { DateTime, type MessageKey, Money, useT } from "@/i18n";
import type {
  CashVariancePolicyRevision,
  CashVariancePolicyValue,
  TenantCashVariancePolicy,
} from "@/lib/cash-variance-policy-queries";
import { type ReadResult, useTenantPolicy, useTenantRevisions } from "@/lib/useCashPolicy";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { Link } from "react-router";
import { ScrollRegion } from "../table";
import { Pill } from "../ui";
import { LoadMoreButton } from "../workspace";
import { useOrgCopy } from "./copy";
import { ClassicChange, Line, Person, type ReadIssue, ReadLine, SettingsPanel } from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";

/**
 * RT-1790 (O2) Organization > Shift variance policy (RT-1749 S1): the tenant default and its
 * revision history, read only when this view opens. The reads are the classic ones
 * (`useTenantPolicy`, `useTenantRevisions`, the same query keys), and both are audited by the
 * server, so nothing else in the workspace sends them. Publishing stays on the classic screen
 * until O3; store overrides live on each store (D2).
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

/** `none`, or `limit` with the amount and currency, in the classic catalog's words. */
function Value({ value }: Readonly<{ value: CashVariancePolicyValue }>) {
  const t = useT();
  const amount = value.mode === "limit" ? value.limitAmount : undefined;
  const words =
    amount === undefined
      ? t("cashPolicy.value.none")
      : t.rich("cashPolicy.value.limit", {
          amount: <Money value={amount} currency={value.currencyCode} />,
        });
  return <span>{words}</span>;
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
        <Value value={tenantDefault.policyValue} />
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
      <td>
        {revision.policyValue ? (
          <Value value={revision.policyValue} />
        ) : (
          t("cashPolicy.history.noValue")
        )}
      </td>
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
  const list = useTenantRevisions({ tenantId });
  const names = usePeopleNames(list.rows.map((r) => r.createdByUserId));
  return (
    <section className="d-panel d-org-setting" aria-labelledby="d-org-history-h">
      <div className="d-panel__h">
        <h2 id="d-org-history-h">{t("cashPolicy.history.title")}</h2>
      </div>
      {list.failed ? (
        <div className="d-today-readerr" role="alert">
          <span>{t("cashPolicy.history.loadFailed")}</span>
          <button type="button" className="d-btn d-btn--sm" onClick={list.refetch}>
            {c.retry}
          </button>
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

export function CashPolicy({
  tenantId,
  canSeeStores,
}: Readonly<{ tenantId: string; canSeeStores: boolean }>) {
  const s = useSettingsCopy();
  const c = useOrgCopy();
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
                <Link className="d-org-inlinelink" to="/stores">
                  {s.storeList}
                </Link>
              ) : null}
            </p>
            <ClassicChange s={s} to="/settings" />
          </>
        ) : null}
      </SettingsPanel>
      {policy ? <History tenantId={tenantId} /> : null}
    </div>
  );
}
