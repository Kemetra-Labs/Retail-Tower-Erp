/**
 * RT-1694 tenant section: the tenant's VAT registration switch
 * (`consoleGetTenantVatSetting` / `consolePublishTenantVatSetting`,
 * `tenant-vat-setting.openapi.yaml` 1.0.0-draft). Default off.
 *
 * - Owner: the value, the last change (when, by whom, why), the apply status
 *   on the ERP site, and a change step. The step names the new value, asks
 *   for a reason (1 to 200 characters) and shows the accountant warning; it
 *   sends only once the owner ticks that the tenant's accountant reviewed the
 *   change (`accountantConfirmed: true`). Cancel has the safe default focus.
 *   409 (changed meanwhile) and 422 (already that value) are explained and
 *   the read is fetched again.
 * - tenant_admin: the same read, no change step (only the owner changes it).
 * - Anyone else, another tenant than the session's, or the 404: nothing.
 *
 * The server decides every state; this section renders it and sends the
 * command. Nothing here posts to the ERP site or computes tax.
 */
import { Banner } from "@/components/Banner";
import { FormField } from "@/components/FormField";
import { GatedButton } from "@/components/GatedButton";
import { ProductsWithoutCategory, WaitingSales } from "@/components/LineTreatmentFacts";
import { ListState } from "@/components/ListState";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { formatDateTime, useT } from "@/i18n";
import type { TenantVatSetting } from "@/lib/vat-setting-queries";
import { PeopleNames, PersonRef } from "@/people/PersonRef";
import { useEffect, useRef, useState } from "react";
import { useVatSettingPublish, useVatSettingQuery } from "./useVatSetting";
import {
  type PublishOutcome,
  REASON_MAX,
  type VatSettingRead,
  type VatSettingView,
  applyStatusKey,
  keepsKey,
  reasonValid,
  vatSettingViewFor,
} from "./vatSettingLogic";
import "./vat-setting.css";

const TITLE_ID = "vat-setting-title";

function ReadFailed({
  read,
  onRetry,
}: Readonly<{ read: Extract<VatSettingRead, { kind: "error" }>; onRetry: () => void }>) {
  const t = useT();
  return (
    <Banner
      variant="danger"
      message={t(read.status === 401 ? "vatSetting.sessionExpired" : "vatSetting.loadFailed")}
      requestId={read.requestId}
      action={
        <button type="button" className="btn-secondary" onClick={onRetry}>
          {t("vatSetting.retry")}
        </button>
      }
    />
  );
}

function StateBadge({ registered }: Readonly<{ registered: boolean }>): React.JSX.Element {
  const t = useT();
  return (
    <span
      className={registered ? "badge badge--success" : "badge badge--pending"}
      data-testid="vat-setting-state"
    >
      {t(registered ? "vatSetting.state.on" : "vatSetting.state.off")}
    </span>
  );
}

function LastChange({ setting }: Readonly<{ setting: TenantVatSetting }>) {
  const t = useT();
  const revision = setting.latestRevision;
  if (!revision) return <>{t("vatSetting.changed.never")}</>;
  return (
    <>
      {t("vatSetting.changed.at", { at: formatDateTime(revision.createdAt) })}{" "}
      <PersonRef userId={revision.createdByUserId} />
      <br />
      <span className="vat-setting__reason">
        {t("vatSetting.changed.reason")} <bdi dir="auto">{revision.reason}</bdi>
      </span>
    </>
  );
}

function ApplyStatus({ setting }: Readonly<{ setting: TenantVatSetting }>) {
  const t = useT();
  const { status, appliedAt, failureCode } = setting.apply;
  const key = applyStatusKey(status);
  if (!key) {
    return (
      <>
        {t("vatSetting.apply.unknown")} <bdi dir="ltr">{status}</bdi>
      </>
    );
  }
  return (
    <>
      {t(key, { at: appliedAt ? formatDateTime(appliedAt) : "—" })}
      {status === "failed" && failureCode ? (
        <>
          {" "}
          <bdi dir="ltr">({failureCode})</bdi>
        </>
      ) : null}
    </>
  );
}

function OutcomeNotice({ outcome }: Readonly<{ outcome: PublishOutcome | undefined }>) {
  const t = useT();
  if (!outcome) return null;
  switch (outcome.kind) {
    case "saved":
      return (
        <Banner
          variant="success"
          message={t(
            outcome.setting.vatRegistered ? "vatSetting.saved.on" : "vatSetting.saved.off",
          )}
        />
      );
    case "changed":
      return (
        <Banner
          variant="warning"
          message={t("vatSetting.changed409")}
          requestId={outcome.requestId}
        />
      );
    case "unchanged":
      return (
        <Banner
          variant="warning"
          message={t("vatSetting.unchanged")}
          requestId={outcome.requestId}
        />
      );
    case "productsOpen":
      return (
        <Banner
          variant="warning"
          message={t("vatSetting.productsOpen")}
          requestId={outcome.requestId}
        />
      );
    case "ownerRequired":
      return (
        <Banner
          variant="danger"
          message={t("vatSetting.ownerRequired")}
          requestId={outcome.requestId}
        />
      );
    case "forbidden":
      return (
        <Banner
          variant="danger"
          message={t("vatSetting.forbidden")}
          requestId={outcome.requestId}
        />
      );
    case "unavailable":
      return <Banner variant="warning" message={t("vatSetting.unavailable")} />;
    case "sessionExpired":
      return <Banner variant="danger" message={t("vatSetting.sessionExpired")} />;
    case "inProgress":
      return <Banner variant="warning" message={t("vatSetting.inProgress")} />;
    case "rateLimited":
      return (
        <Banner
          variant="warning"
          message={
            outcome.retryAfter
              ? t("vatSetting.rateLimitedFor", { count: outcome.retryAfter })
              : t("vatSetting.rateLimited")
          }
        />
      );
    case "rejected":
      return (
        <Banner
          variant="danger"
          message={[
            t("vatSetting.rejected", { status: outcome.status }),
            outcome.code ? t("vatSetting.code", { code: outcome.code }) : "",
          ]
            .filter(Boolean)
            .join(" ")}
          requestId={outcome.requestId}
        />
      );
    case "failed":
      return <Banner variant="danger" message={t("vatSetting.failed")} />;
  }
}

/** The change step: new value, reason, accountant warning and confirmation. */
function ChangeStep({
  setting,
  pending,
  onSubmit,
  onCancel,
}: Readonly<{
  setting: TenantVatSetting;
  pending: boolean;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
}>) {
  const t = useT();
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [tried, setTried] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Safe default focus: the step opens on «إلغاء», not on the consequence.
  useEffect(() => cancelRef.current?.focus(), []);
  const next = !setting.vatRegistered;
  const reasonError =
    tried && !reasonValid(reason) ? t("vatSetting.form.reasonRequired") : undefined;
  const confirmError = tried && !confirmed ? t("vatSetting.form.confirmRequired") : undefined;

  function submit(): void {
    setTried(true);
    if (!reasonValid(reason) || !confirmed) return;
    onSubmit(reason.trim());
  }

  return (
    <section
      className="vat-setting__change"
      aria-label={t("vatSetting.form.label")}
      data-testid="vat-setting-change"
    >
      <p className="vat-setting__next">
        {t(next ? "vatSetting.form.toOn" : "vatSetting.form.toOff")}
      </p>
      <Banner
        variant="warning"
        title={t("vatSetting.warning.title")}
        message={t("vatSetting.warning.body")}
      />
      <FormField
        id="vat-setting-reason"
        label={t("vatSetting.form.reason")}
        hint={t("vatSetting.form.reasonHint", { max: REASON_MAX })}
        required
        announceError
        error={reasonError}
      >
        {(aria) => (
          <textarea
            id="vat-setting-reason"
            className="input"
            dir="auto"
            rows={2}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            {...aria}
          />
        )}
      </FormField>
      <label className="surface__impact-review">
        <input
          type="checkbox"
          checked={confirmed}
          aria-invalid={confirmError ? true : undefined}
          onChange={(e) => setConfirmed(e.target.checked)}
          data-testid="vat-setting-accountant"
        />
        <span>{t("vatSetting.form.accountantConfirmed")}</span>
      </label>
      {confirmError ? (
        <p className="field__error" role="alert">
          {confirmError}
        </p>
      ) : null}
      <div className="surface__actions">
        <GatedButton type="button" className="btn-primary" busy={pending} onClick={submit}>
          {t(next ? "vatSetting.form.submitOn" : "vatSetting.form.submitOff")}
        </GatedButton>
        <button
          ref={cancelRef}
          type="button"
          className="btn-ghost"
          onClick={onCancel}
          disabled={pending}
        >
          {t("vatSetting.form.cancel")}
        </button>
      </div>
    </section>
  );
}

function SettingDetail({ setting }: Readonly<{ setting: TenantVatSetting }>) {
  const t = useT();
  return (
    <dl className="surface__detail">
      <div className="field-row">
        <dt className="field-row__label">{t("vatSetting.field.state")}</dt>
        <dd className="field-row__value">
          <StateBadge registered={setting.vatRegistered} />
        </dd>
      </div>
      <div className="field-row">
        <dt className="field-row__label">{t("vatSetting.field.changed")}</dt>
        <dd className="field-row__value" data-testid="vat-setting-changed">
          <LastChange setting={setting} />
        </dd>
      </div>
      <div className="field-row">
        <dt className="field-row__label">{t("vatSetting.field.apply")}</dt>
        <dd className="field-row__value" data-testid="vat-setting-apply">
          <ApplyStatus setting={setting} />
        </dd>
      </div>
    </dl>
  );
}

/** The owner's area: the change button, or the change step once opened. */
function ManageArea({
  setting,
  changing,
  pending,
  actionsRef,
  onOpen,
  onSubmit,
  onCancel,
}: Readonly<{
  setting: TenantVatSetting;
  changing: boolean;
  pending: boolean;
  actionsRef: React.RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
}>) {
  const t = useT();
  if (changing) {
    return (
      <ChangeStep setting={setting} pending={pending} onSubmit={onSubmit} onCancel={onCancel} />
    );
  }
  return (
    <div className="surface__actions" ref={actionsRef}>
      <button type="button" className="btn-secondary" onClick={onOpen}>
        {t(setting.vatRegistered ? "vatSetting.turnOff" : "vatSetting.turnOn")}
      </button>
    </div>
  );
}

function SectionBody({ tenantId, view }: Readonly<{ tenantId: string; view: VatSettingView }>) {
  const t = useT();
  const query = useVatSettingQuery(tenantId);
  const publish = useVatSettingPublish(tenantId);
  // The outcome lives above the read's states, so it survives a re-read.
  const [outcome, setOutcome] = useState<PublishOutcome | undefined>();
  const [changing, setChanging] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const read = query.data;

  async function send(setting: TenantVatSetting, reason: string): Promise<void> {
    setOutcome(undefined);
    const result = await publish.submit({
      expectedRevisionId: setting.latestRevisionId,
      vatRegistered: !setting.vatRegistered,
      reason,
      accountantConfirmed: true,
    });
    setOutcome(result);
    // A retryable answer keeps the step open with what was typed, so the same
    // change (and key) is sent again; anything else closes it.
    if (keepsKey(result)) return;
    setChanging(false);
    // The controls may change with the re-read: the heading owns focus (UX-11.8).
    requestAnimationFrame(() => headingRef.current?.focus());
  }

  function cancel(): void {
    setChanging(false);
    requestAnimationFrame(() => actionsRef.current?.querySelector("button")?.focus());
  }

  if (read?.kind === "unavailable" && !outcome) return null;

  return (
    <section className="vat-setting" aria-labelledby={TITLE_ID} data-testid="vat-setting-section">
      <header>
        <h2 id={TITLE_ID} ref={headingRef} tabIndex={-1} className="surface__section-title">
          {t("vatSetting.title")}
        </h2>
        <p className="content__sub">
          {t(view === "manage" ? "vatSetting.sub.manage" : "vatSetting.sub.view")}
        </p>
      </header>

      <OutcomeNotice outcome={outcome} />

      {!read ? <ListState state="loading" label={t("vatSetting.loadingNoun")} /> : null}
      {read?.kind === "error" ? (
        <ReadFailed read={read} onRetry={() => void query.refetch()} />
      ) : null}
      {read?.kind === "ok" ? (
        <PeopleNames ids={[read.setting.latestRevision?.createdByUserId ?? null]}>
          <SettingDetail setting={read.setting} />
          {read.setting.lineTreatment ? (
            <>
              <h3>{t("vatSetting.lines.products")}</h3>
              <ProductsWithoutCategory
                lines={read.setting.lineTreatment}
                registered={read.setting.vatRegistered}
                linkProducts
              />
              <h3>{t("vatSetting.lines.sales")}</h3>
              <WaitingSales lines={read.setting.lineTreatment} />
            </>
          ) : null}
          {view === "manage" ? (
            <ManageArea
              setting={read.setting}
              changing={changing}
              pending={publish.pending}
              actionsRef={actionsRef}
              onOpen={() => {
                setOutcome(undefined);
                setChanging(true);
              }}
              onSubmit={(reason) => void send(read.setting, reason)}
              onCancel={cancel}
            />
          ) : null}
        </PeopleNames>
      ) : null}
    </section>
  );
}

export function TenantVatSettingSection({
  tenantId,
}: Readonly<{ tenantId: string }>): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  const view = vatSettingViewFor(roleCodeOf(context));
  // Only for the tenant the session is in: the API refuses any other.
  if (!view || context?.active_tenant?.id !== tenantId) return null;
  return <SectionBody tenantId={tenantId} view={view} />;
}
