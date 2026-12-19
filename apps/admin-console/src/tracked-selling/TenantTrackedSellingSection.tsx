/**
 * RT-455 part 1 tenant page section: the tenant's tracked-selling switch
 * (`getTrackedSellingSetting` / `setTrackedSellingSetting`, `inventory.yaml`
 * 1.12.0-draft; RT-451 owner decisions OD-T1..OD-T7, comments 16215, 16217).
 *
 * - Owner / tenant_admin: on/off, the last change (when and by whom), and the
 *   preconditions that do not hold now, in plain words. Switching on is sent
 *   as is; a 409 `tracked_selling_preconditions_unmet` is explained and the
 *   read is fetched again so the list names what is missing. Switching off
 *   has an inline confirm step that names its consequence (UX-05.2).
 * - store_manager: on/off only (OD-T6), no action.
 * - Anyone else, another tenant than the session's, or the gate's 404: nothing
 *   is rendered.
 * - On with `preconditionsMet: false`: a warning (OD-T7); the switch stays on.
 *
 * The server decides every state; this section renders it and sends the
 * command. Nothing here evaluates a precondition.
 */
import { Banner } from "@/components/Banner";
import { GatedButton } from "@/components/GatedButton";
import { ListState } from "@/components/ListState";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { formatDateTime, useT } from "@/i18n";
import type { TrackedSellingSetting } from "@/lib/tracked-selling-queries";
import { PeopleNames, PersonRef } from "@/people/PersonRef";
import { useEffect, useRef, useState } from "react";
import {
  type SwitchOutcome,
  type TrackedSellingRead,
  type TrackedSellingView,
  preconditionKey,
  showPreconditionWarning,
  trackedSellingViewFor,
} from "./trackedSellingLogic";
import { useTrackedSellingQuery, useTrackedSellingSwitch } from "./useTrackedSelling";
import "@/components/confirm-delete.css";
import "./tracked-selling.css";

const TITLE_ID = "tracked-selling-title";

// --- Read states ---------------------------------------------------------------------

function ReadFailed({
  read,
  onRetry,
}: Readonly<{ read: Extract<TrackedSellingRead, { kind: "error" }>; onRetry: () => void }>) {
  const t = useT();
  return (
    <Banner
      variant="danger"
      message={t(
        read.status === 401 ? "trackedSelling.sessionExpired" : "trackedSelling.loadFailed",
      )}
      requestId={read.requestId}
      action={
        <button type="button" className="btn-secondary" onClick={onRetry}>
          {t("trackedSelling.retry")}
        </button>
      }
    />
  );
}

function StateBadge({ enabled }: Readonly<{ enabled: boolean }>): React.JSX.Element {
  const t = useT();
  return (
    <span
      className={enabled ? "badge badge--success" : "badge badge--pending"}
      data-testid="tracked-selling-state"
    >
      {t(enabled ? "trackedSelling.state.on" : "trackedSelling.state.off")}
    </span>
  );
}

// --- Owner / tenant_admin view --------------------------------------------------------

function LastChange({ setting }: Readonly<{ setting: TrackedSellingSetting }>) {
  const t = useT();
  if (!setting.changedAt) return <>{t("trackedSelling.changed.never")}</>;
  return (
    <>
      {t("trackedSelling.changed.at", { at: formatDateTime(setting.changedAt) })}{" "}
      {setting.changedBy ? <PersonRef userId={setting.changedBy} /> : "—"}
    </>
  );
}

function Preconditions({ setting }: Readonly<{ setting: TrackedSellingSetting }>) {
  const t = useT();
  const unmet = setting.unmetPreconditions ?? [];
  return (
    <div className="tracked-selling__preconditions" data-testid="tracked-selling-preconditions">
      <h3 className="tracked-selling__subtitle">{t("trackedSelling.preconditions.title")}</h3>
      {unmet.length === 0 ? (
        <p className="tracked-selling__met">{t("trackedSelling.preconditions.allMet")}</p>
      ) : (
        <>
          <p className="tracked-selling__lead">{t("trackedSelling.preconditions.unmet")}</p>
          <ul className="tracked-selling__list">
            {unmet.map((code) => {
              const key = preconditionKey(code);
              return (
                <li key={code}>
                  {key ? (
                    t(key)
                  ) : (
                    <>
                      {t("trackedSelling.precondition.unknown")} <bdi dir="ltr">{code}</bdi>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="field__hint">{t("trackedSelling.preconditions.failClosed")}</p>
        </>
      )}
    </div>
  );
}

function OutcomeNotice({ outcome }: Readonly<{ outcome: SwitchOutcome | undefined }>) {
  const t = useT();
  if (!outcome) return null;
  switch (outcome.kind) {
    case "saved":
      return (
        <Banner
          variant="success"
          message={t(
            outcome.setting.enabled ? "trackedSelling.saved.on" : "trackedSelling.saved.off",
          )}
        />
      );
    case "unmet":
      return (
        <Banner
          variant="warning"
          message={t("trackedSelling.unmet")}
          requestId={outcome.requestId}
        />
      );
    case "unavailable":
      return <Banner variant="warning" message={t("trackedSelling.unavailable")} />;
    case "forbidden":
      return (
        <Banner
          variant="danger"
          message={t("trackedSelling.forbidden")}
          requestId={outcome.requestId}
        />
      );
    case "rateLimited":
      return (
        <Banner
          variant="warning"
          message={
            outcome.retryAfter
              ? t("trackedSelling.rateLimitedFor", { count: outcome.retryAfter })
              : t("trackedSelling.rateLimited")
          }
        />
      );
    case "rejected":
      return (
        <Banner
          variant="danger"
          message={[
            t("trackedSelling.rejected", { status: outcome.status }),
            outcome.code ? t("trackedSelling.code", { code: outcome.code }) : "",
          ]
            .filter(Boolean)
            .join(" ")}
          requestId={outcome.requestId}
        />
      );
    case "sessionExpired":
      return <Banner variant="danger" message={t("trackedSelling.sessionExpired")} />;
    case "failed":
      return <Banner variant="danger" message={t("trackedSelling.failed")} />;
  }
}

function ConfirmOff({
  pending,
  onConfirm,
  onCancel,
}: Readonly<{ pending: boolean; onConfirm: () => void; onCancel: () => void }>) {
  const t = useT();
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Safe default focus: the step opens on «إلغاء», not on the consequence.
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <section
      className="confirm-delete tracked-selling__confirm"
      aria-label={t("trackedSelling.confirm.label")}
      data-testid="tracked-selling-confirm"
    >
      <p className="confirm-delete__msg">{t("trackedSelling.confirm.body")}</p>
      <div className="confirm-delete__actions">
        <GatedButton type="button" className="btn-destructive" onClick={onConfirm} busy={pending}>
          {t("trackedSelling.confirm.yes")}
        </GatedButton>
        <button
          ref={cancelRef}
          type="button"
          className="btn-ghost"
          onClick={onCancel}
          disabled={pending}
        >
          {t("trackedSelling.confirm.cancel")}
        </button>
      </div>
    </section>
  );
}

/**
 * After a 404 or no answer the re-read may remove the controls, so the heading owns focus
 * (UX-11.8: the next meaningful owner when the invoker may vanish). Exactly one owner moves
 * focus per outcome: two queued focus moves raced, and the button could win, then unmount
 * with the re-read and drop focus on <body> (RT-1415).
 */
function headingOwnsFocus(outcome: SwitchOutcome): boolean {
  return outcome.kind === "unavailable" || outcome.kind === "failed";
}

interface SwitchControl {
  submit: (enabled: boolean) => Promise<SwitchOutcome>;
  pending: boolean;
  clearOutcome: () => void;
}

function ManageView({
  setting,
  control,
}: Readonly<{ setting: TrackedSellingSetting; control: SwitchControl }>): React.JSX.Element {
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);

  /** Focus the action that replaced the one used (UX-11.8: the next meaningful owner). */
  function focusAction(): void {
    requestAnimationFrame(() => actionsRef.current?.querySelector("button")?.focus());
  }

  async function send(enabled: boolean): Promise<void> {
    const result = await control.submit(enabled);
    setConfirming(false);
    if (!headingOwnsFocus(result)) focusAction();
  }

  function cancelConfirm(): void {
    setConfirming(false);
    focusAction();
  }

  return (
    <PeopleNames ids={[setting.changedBy]}>
      {showPreconditionWarning(setting) ? (
        <Banner
          variant="warning"
          title={t("trackedSelling.warning.title")}
          message={t("trackedSelling.warning.body")}
        />
      ) : null}

      <dl className="surface__detail">
        <div className="field-row">
          <dt className="field-row__label">{t("trackedSelling.field.state")}</dt>
          <dd className="field-row__value">
            <StateBadge enabled={setting.enabled} />
          </dd>
        </div>
        <div className="field-row">
          <dt className="field-row__label">{t("trackedSelling.field.changed")}</dt>
          <dd className="field-row__value" data-testid="tracked-selling-changed">
            <LastChange setting={setting} />
          </dd>
        </div>
      </dl>

      <Preconditions setting={setting} />

      {confirming ? (
        <ConfirmOff
          pending={control.pending}
          onConfirm={() => void send(false)}
          onCancel={cancelConfirm}
        />
      ) : (
        <div className="surface__actions" ref={actionsRef}>
          {setting.enabled ? (
            <button
              type="button"
              className="btn-danger-quiet"
              onClick={() => {
                control.clearOutcome();
                setConfirming(true);
              }}
            >
              {t("trackedSelling.turnOff")}
            </button>
          ) : (
            <GatedButton
              type="button"
              className="btn-primary"
              busy={control.pending}
              onClick={() => void send(true)}
            >
              {t("trackedSelling.turnOn")}
            </GatedButton>
          )}
        </div>
      )}
    </PeopleNames>
  );
}

// --- Section ---------------------------------------------------------------------------

/**
 * The manage view needs the full read. A read without the precondition fields
 * is never "all met". Since RTV-10 the API sends that on/off-only shape to an
 * owner or tenant_admin limited to specific stores (the switch is tenant-wide
 * and they cannot change it), so such a read falls back to the status view:
 * the state only, with no preconditions and no switch.
 */
function isFullSetting(setting: TrackedSellingSetting): boolean {
  return setting.preconditionsMet !== null && setting.unmetPreconditions !== null;
}

function SectionBody({
  tenantId,
  role,
  view,
}: Readonly<{ tenantId: string; role: string; view: TrackedSellingView }>) {
  const t = useT();
  const query = useTrackedSellingQuery(tenantId, role);
  const toggle = useTrackedSellingSwitch(tenantId, role);
  // The outcome lives here, above the read's states, so it survives a re-read
  // that answers 404 or fails (the switch's answer is never lost).
  const [outcome, setOutcome] = useState<SwitchOutcome | undefined>();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const read = query.data;
  // RTV-10: a manage-role caller limited to specific stores gets the on/off-only read.
  const storeLimited = view === "manage" && read?.kind === "ok" && !isFullSetting(read.setting);

  const control: SwitchControl = {
    pending: toggle.pending,
    clearOutcome: () => setOutcome(undefined),
    submit: async (enabled) => {
      setOutcome(undefined);
      const result = await toggle.submit({ enabled });
      setOutcome(result);
      // The controls may be gone after the re-read: the heading keeps focus.
      if (headingOwnsFocus(result)) {
        requestAnimationFrame(() => headingRef.current?.focus());
      }
      return result;
    },
  };

  // The deployment gate is off: the setting does not exist for this tenant.
  // Only the answer to a command the operator just sent is still shown.
  if (read?.kind === "unavailable" && !outcome) return null;

  return (
    <section
      className="tracked-selling"
      aria-labelledby={TITLE_ID}
      data-testid="tracked-selling-section"
    >
      <header>
        <h2 id={TITLE_ID} ref={headingRef} tabIndex={-1} className="surface__section-title">
          {t("trackedSelling.title")}
        </h2>
        <p className="content__sub">
          {t(
            storeLimited
              ? "trackedSelling.sub.storeLimited"
              : view === "manage"
                ? "trackedSelling.sub.manage"
                : "trackedSelling.sub.status",
          )}
        </p>
      </header>

      <OutcomeNotice outcome={outcome} />

      {!read ? <ListState state="loading" label={t("trackedSelling.loadingNoun")} /> : null}
      {read?.kind === "error" ? (
        <ReadFailed read={read} onRetry={() => void query.refetch()} />
      ) : null}
      {read?.kind === "ok" && view === "manage" && isFullSetting(read.setting) ? (
        <ManageView setting={read.setting} control={control} />
      ) : null}
      {read?.kind === "ok" && (view === "status" || storeLimited) ? (
        <dl className="surface__detail">
          <div className="field-row">
            <dt className="field-row__label">{t("trackedSelling.field.state")}</dt>
            <dd className="field-row__value">
              <StateBadge enabled={read.setting.enabled} />
            </dd>
          </div>
        </dl>
      ) : null}
    </section>
  );
}

export function TenantTrackedSellingSection({
  tenantId,
}: Readonly<{ tenantId: string }>): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  const role = roleCodeOf(context);
  const view = trackedSellingViewFor(role);
  // Only for the tenant the session is in: the API reads the session's tenant.
  if (!view || !role || context?.active_tenant?.id !== tenantId) return null;
  return <SectionBody tenantId={tenantId} role={role} view={view} />;
}
