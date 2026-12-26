import {
  ProductsWithoutCategory,
  WaitingSales,
  productsBlockVat,
} from "@/components/LineTreatmentFacts";
import { DateTime, useT } from "@/i18n";
import { usePeopleNames } from "@/lib/usePeopleNames";
import { useVatSettingQuery } from "@/lib/useVatSetting";
import type { TenantVatSetting } from "@/lib/vat-setting-queries";
import { REASON_MAX, applyStatusKey } from "@/lib/vatSettingLogic";
import type { PanelFocus } from "../panel/usePanel";
import { Pill } from "../ui";
import { SwitchControl, useSwitchHost } from "./FeatureSheet";
import { useOrgCopy } from "./copy";
import { Line, Person, ReadLine, SettingsPanel, issueOfResult, useLastRead } from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";
import { useVatSwitch } from "./useFeatureSwitches";
import { useOrgWriteCopy } from "./writeCopy";

/**
 * RT-1790 (O2) Organization > Tax (RT-1749 S3): the VAT registration, read only when this view
 * opens, with the classic read (`useVatSettingQuery`, same key). A tenant_admin reads it and is
 * told only the owner changes it. RT-1795 (O4): the owner changes it here (`?panel=vat-change`): the
 * new value, a reason (1 to 200), the accountant warning and the required confirmation, Cancel as the
 * safe default focus, then the classic keyed publish (`useVatSwitch`). RTV-135: while VAT per product is
 * on, it also shows the products without a category that can be posted (they stop turning VAT on) and
 * the sales still waiting (they only inform).
 */
const VAT_PANEL = "vat-change";

const VAT_FOCUS: PanelFocus = {
  [VAT_PANEL]: { opener: "d-org-tax-switch", fallback: "d-org-tax-h" },
};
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
  linkProducts,
}: Readonly<{
  s: SettingsCopy;
  setting: TenantVatSetting;
  owner: boolean;
  linkProducts: boolean;
}>) {
  const t = useT();
  const revision = setting.latestRevision;
  const lines = setting.lineTreatment;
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
        {lines ? (
          <>
            <Line label={t("vatSetting.lines.products")}>
              <ProductsWithoutCategory
                lines={lines}
                registered={setting.vatRegistered}
                linkProducts={linkProducts}
              />
            </Line>
            <Line label={t("vatSetting.lines.sales")}>
              <WaitingSales lines={lines} />
            </Line>
          </>
        ) : null}
      </dl>
      {owner ? null : <p className="d-muted">{s.vatOwnerOnly}</p>}
    </>
  );
}

export function Tax({
  tenantId,
  tenantName,
  owner,
  allowed,
}: Readonly<{
  tenantId: string;
  tenantName: string;
  owner: boolean;
  allowed: ReadonlySet<string>;
}>) {
  const s = useSettingsCopy();
  const c = useOrgCopy();
  const w = useOrgWriteCopy();
  const t = useT();
  const query = useVatSettingQuery(tenantId);
  const sw = useVatSwitch(tenantId);
  const { host, toast } = useSwitchHost(VAT_FOCUS, new Set(owner ? [VAT_PANEL] : []), tenantName);
  const issue = issueOfResult(query.isLoading, query.data);
  const setting = query.data?.kind === "ok" ? query.data.setting : undefined;
  // As classic, the switch's answer is never lost: the open sheet keeps the last good read.
  const last = useLastRead(setting);
  const linkProducts = allowed.has("/catalog/products");
  const open = last && productsBlockVat(last) ? last.lineTreatment : undefined;
  return (
    <SettingsPanel id="d-org-tax" title={c.tTax}>
      {issue ? (
        <ReadLine s={s} section={c.tTax} issue={issue} onRetry={() => void query.refetch()} />
      ) : null}
      {setting ? <Body s={s} setting={setting} owner={owner} linkProducts={linkProducts} /> : null}
      {last ? (
        <SwitchControl
          host={host}
          panel={VAT_PANEL}
          openerId="d-org-tax-switch"
          opener={setting !== undefined}
          title={t("vatSetting.form.label")}
          enabled={last.vatRegistered}
          now={t(last.vatRegistered ? "vatSetting.state.on" : "vatSetting.state.off")}
          readFailed={setting === undefined}
          reread={() => void query.refetch()}
          label={(on) => t(on ? "vatSetting.turnOn" : "vatSetting.turnOff")}
          submit={(on) => t(on ? "vatSetting.form.submitOn" : "vatSetting.form.submitOff")}
          body={(on) => (on ? w.vatOnBody : w.vatOffBody)}
          unmet={
            open ? (
              <ProductsWithoutCategory
                lines={open}
                registered={false}
                linkProducts={linkProducts}
              />
            ) : null
          }
          notReady={open !== undefined}
          warning={{ title: t("vatSetting.warning.title"), body: t("vatSetting.warning.body") }}
          reason={{
            always: true,
            max: REASON_MAX,
            label: t("vatSetting.form.reason"),
            hint: t("vatSetting.form.reasonHint", { max: REASON_MAX }),
            error: t("vatSetting.form.reasonRequired"),
          }}
          confirmBox={{
            label: t("vatSetting.form.accountantConfirmed"),
            error: t("vatSetting.form.confirmRequired"),
          }}
          sw={sw}
        />
      ) : null}
      {toast}
    </SettingsPanel>
  );
}
