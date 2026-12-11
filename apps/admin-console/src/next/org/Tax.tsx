import { DateTime, useT } from "@/i18n";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useVatSettingQuery } from "@/lib/useVatSetting";
import type { TenantVatSetting } from "@/lib/vat-setting-queries";
import { applyStatusKey } from "@/lib/vatSettingLogic";
import { Pill } from "../ui";
import { useOrgCopy } from "./copy";
import { ClassicChange, Line, Person, ReadLine, SettingsPanel, issueOfResult } from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";

/**
 * RT-1790 (O2) Organization > Tax (RT-1749 S3): the VAT registration, read only when this view
 * opens, with the classic read (`useVatSettingQuery`, same key). The owner changes it (on the
 * classic screen until O4); a tenant_admin reads it and is told only the owner changes it.
 */
/** The apply status in words; a status outside the contract and a failure code show as machine data. */
function ApplyStatus({ apply }: Readonly<{ apply: TenantVatSetting["apply"] }>) {
  const t = useT();
  const key = applyStatusKey(apply.status);
  const at = apply.appliedAt ? <DateTime value={apply.appliedAt} /> : "—";
  const code = key ? (apply.status === "failed" ? apply.failureCode : null) : apply.status;
  return (
    <span>
      {key ? t.rich(key, { at }) : t("vatSetting.apply.unknown")}
      {code ? (
        <bdi dir="ltr" className="d-mono">
          {" "}
          {key ? `(${code})` : code}
        </bdi>
      ) : null}
    </span>
  );
}

function Body({
  s,
  setting,
  owner,
}: Readonly<{ s: SettingsCopy; setting: TenantVatSetting; owner: boolean }>) {
  const t = useT();
  const revision = setting.latestRevision;
  const names = usePeopleNames([revision?.createdByUserId]);
  return (
    <>
      <dl className="d-org-kvs">
        <Line label={t("vatSetting.field.state")}>
          <Pill kind={setting.vatRegistered ? "ok" : "unknown"}>
            {t(setting.vatRegistered ? "vatSetting.state.on" : "vatSetting.state.off")}
          </Pill>
        </Line>
        <Line label={t("vatSetting.field.apply")}>
          <ApplyStatus apply={setting.apply} />
        </Line>
        {revision ? (
          <>
            <Line label={s.lastChange}>
              <DateTime value={revision.createdAt} />
            </Line>
            <Line label={s.by}>
              <Person id={revision.createdByUserId} names={names} />
            </Line>
            <Line label={s.reason}>
              <bdi>{revision.reason}</bdi>
            </Line>
          </>
        ) : (
          <Line label={s.lastChange}>{s.never}</Line>
        )}
      </dl>
      {owner ? <ClassicChange s={s} to="/settings" /> : <p className="d-muted">{s.vatOwnerOnly}</p>}
    </>
  );
}

export function Tax({ tenantId, owner }: Readonly<{ tenantId: string; owner: boolean }>) {
  const s = useSettingsCopy();
  const c = useOrgCopy();
  const query = useVatSettingQuery(tenantId);
  const issue = issueOfResult(query.isLoading, query.data);
  return (
    <SettingsPanel id="d-org-tax" title={c.tTax}>
      {issue ? (
        <ReadLine s={s} section={c.tTax} issue={issue} onRetry={() => void query.refetch()} />
      ) : null}
      {query.data?.kind === "ok" ? <Body s={s} setting={query.data.setting} owner={owner} /> : null}
    </SettingsPanel>
  );
}
