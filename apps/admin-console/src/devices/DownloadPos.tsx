import { BackArrow } from "@/components/BackArrow";
import { Banner } from "@/components/Banner";
import { DetailGrid, DetailPanel, PanelBody } from "@/components/DetailPanel";
import { GatedButton } from "@/components/GatedButton";
import { ListState } from "@/components/ListState";
import { PageHeader } from "@/components/PageHeader";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { canSeeSystemDetail } from "@/context/effectiveRole";
import { useT } from "@/i18n";
import { useSupportSession } from "@/platform/session/useSupportSession";
import { useRef } from "react";
import { Link } from "react-router";
import {
  BeforeInstallPanel,
  InstallPanel,
  ProductFacts,
  ReleaseLedger,
  VerifyPanel,
} from "./DownloadPosPanels";
import type { DownloadState } from "./downloadPosLogic";
import { useDeviceScope } from "./useDevices";
import { useDownloadPos } from "./useDownloadPos";
import "../shell/surface.css";
import "./devices.css";
import "./downloadPos.css";

/**
 * RT-1304 — Devices → Download POS (spec RT-1302 §4-§9). A pilot-only page: one explicit
 * click asks Backend-Core for the current pilot installer and hands the short-lived link
 * to the browser. It shows only that a link was ISSUED: the Console cannot see the
 * download start or finish, and the page grants no device trust. The resolver is never
 * called on open, never for a role outside the device roles, and never in a support
 * session (O-2: the page then reads «not available to you», with no call).
 */

/** The banner for every outcome that is not success; success has its own status line. */
function Outcome({
  state,
  onRetry,
}: Readonly<{
  state: DownloadState;
  onRetry: () => void;
}>): React.JSX.Element | null {
  const t = useT();
  const retry = (
    <GatedButton type="button" className="btn-secondary" onClick={onRetry}>
      {t("devices.download.retry")}
    </GatedButton>
  );
  switch (state.kind) {
    case "unavailable":
      return <Banner variant="info" message={t("devices.download.unavailable")} />;
    case "session":
      return (
        <Banner
          variant="danger"
          message={t("devices.list.sessionExpired")}
          requestId={state.requestId}
        />
      );
    case "not-found":
      return <Banner variant="info" message={t("devices.download.notAllowed")} />;
    case "support-session":
      // RT-1468: a platform admin is admitted to any organization, so the one support-session
      // refusal left is `support_session_required`: the organization no longer exists.
      return (
        <Banner
          variant="warning"
          message={t("devices.download.tenantUnavailable")}
          requestId={state.requestId}
        />
      );
    case "rate-limited":
      // RT-621: the shell's RateLimitBanner already says it once, with the plural countdown
      // (the middleware fed the shared clock); a second banner would repeat it (AccountPage).
      return null;
    case "not-started":
      return <Banner variant="danger" message={t("devices.download.notStarted")} action={retry} />;
    case "failure":
      return (
        <Banner
          variant="danger"
          message={t("devices.download.failed")}
          requestId={state.requestId}
          action={retry}
        />
      );
    case "network":
      return <Banner variant="danger" message={t("devices.download.network")} action={retry} />;
    default:
      return null;
  }
}

function NotAvailable(): React.JSX.Element {
  const t = useT();
  return (
    <div className="surface">
      <Link to="/next/network/devices" className="surface__back">
        <BackArrow /> {t("devices.codes.back")}
      </Link>
      <ListState state="empty" emptyMessage={t("devices.download.notAllowed")} />
    </div>
  );
}

export function DownloadPos(): React.JSX.Element {
  const t = useT();
  const scope = useDeviceScope();
  const { context } = useActiveContextValue();
  const inSession = useSupportSession() !== null;
  const { state, allowed, activate } = useDownloadPos(scope, inSession);
  const primary = useRef<HTMLButtonElement>(null);
  // The retry button vanishes with its banner, so focus goes back to the page's action.
  const retry = () => {
    primary.current?.focus();
    void activate();
  };

  if (inSession) return <NotAvailable />;
  if (!scope.tenantId) {
    return (
      <div className="surface">
        <p className="content__sub">{t("devices.list.scopePrompt")}</p>
      </div>
    );
  }
  if (!allowed) return <NotAvailable />;

  const busy = state.kind === "busy";
  return (
    <div className="surface">
      <Link to="/next/network/devices" className="surface__back">
        <BackArrow /> {t("devices.codes.back")}
      </Link>
      <PageHeader
        title={
          <>
            {t("devices.download.title")}
            <span className="badge download-pos__badge">{t("devices.download.badge")}</span>
          </>
        }
        subtitle={t("devices.download.sub")}
      />
      {(context?.memberships?.length ?? 0) > 1 ? (
        <p className="content__sub">{t("devices.download.multiTenant")}</p>
      ) : null}
      <DetailPanel id="download-main" title={t("devices.download.panel.download")}>
        <PanelBody>
          <ProductFacts />
          <div className="download-pos__action">
            <GatedButton
              ref={primary}
              type="button"
              className="btn-primary"
              busy={busy}
              disabled={state.kind === "rate-limited"}
              onClick={() => void activate()}
            >
              {busy ? t("devices.download.busy") : t("devices.download.action")}
            </GatedButton>
            <p className="download-pos__help">{t("devices.download.actionHelp")}</p>
          </div>
          <output className="download-pos__status">
            {state.kind === "issued" ? t("devices.download.issued") : ""}
          </output>
          {state.kind === "issued" ? (
            <ReleaseLedger facts={state.facts} showVersion={canSeeSystemDetail(scope.role)} />
          ) : null}
          <Outcome state={state} onRetry={retry} />
        </PanelBody>
      </DetailPanel>
      <DetailGrid>
        <BeforeInstallPanel />
        <VerifyPanel />
      </DetailGrid>
      <InstallPanel />
    </div>
  );
}
