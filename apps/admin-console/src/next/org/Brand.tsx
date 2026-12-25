import { RenditionCanvas } from "@/components/RenditionCanvas";
import { useStoreLimited } from "@/context/useStoreAccess";
import { DateTime, useT } from "@/i18n";
import { receiptSizeMm, renditionFor } from "@/lib/brandingLogic";
import type { TenantBranding } from "@/lib/tenant-branding-queries";
import { type BrandingRead, useTenantBranding } from "@/lib/useTenantBranding";
import { useOrgCopy } from "./copy";
import { ClassicChange, Line, type ReadIssue, ReadLine, SettingsPanel } from "./parts";
import { type SettingsCopy, useSettingsCopy } from "./settingsCopy";

/**
 * RT-1790 (O2) Organization > Brand (RT-1749 S6, D4-B): the stored logo as the server rendered it,
 * read only when this view opens with the classic read (`useTenantBranding`, same key). The canvas
 * draws the server's PNG 1:1 (the console CSP refuses data: images). Replacing or removing the logo
 * stays on the classic branding page (D4-B).
 */
function issueOf(isLoading: boolean, read: BrandingRead | undefined): ReadIssue | null {
  if (isLoading || !read) return { kind: "loading" };
  switch (read.kind) {
    case "ok":
      return null;
    case "noAccess":
      return { kind: "unavailable" };
    case "session":
      return { kind: "error", status: 401 };
    case "rateLimited":
      return { kind: "error", status: 429 };
    case "failed":
      return { kind: "error", status: read.status, requestId: read.requestId };
    default:
      return { kind: "error", status: 0 };
  }
}

function Logo({ s, branding }: Readonly<{ s: SettingsCopy; branding: TenantBranding }>) {
  const t = useT();
  const logo = branding.logo;
  const screen = logo ? renditionFor(logo.screen, "pairing", 1) : undefined;
  if (!logo || !screen) return <p className="d-muted">{t("branding.current.empty")}</p>;
  const { widthMm } = receiptSizeMm(logo.receipt);
  return (
    <>
      <div className="d-org-logos">
        <figure className="d-org-logo">
          <figcaption className="d-muted">{t("branding.slot.pairing")}</figcaption>
          <RenditionCanvas
            key={`screen-${logo.version}`}
            pngBase64={screen.png_base64}
            widthPx={screen.width_px}
            heightPx={screen.height_px}
            displayWidth={`${String(screen.width_px)}px`}
            displayHeight="auto"
            label={t("branding.current.alt")}
            className="d-org-canvas"
          />
        </figure>
        <figure className="d-org-logo d-org-logo--receipt">
          <figcaption className="d-muted">{s.onReceipt}</figcaption>
          <RenditionCanvas
            key={`receipt-${logo.version}`}
            pngBase64={logo.receipt.png_base64}
            widthPx={logo.receipt.width_px}
            heightPx={logo.receipt.height_px}
            displayWidth={`${widthMm.toFixed(1)}mm`}
            displayHeight="auto"
            label={t("branding.current.alt")}
            className="d-org-canvas"
          />
          <span className="d-muted">{s.receiptSize(widthMm.toFixed(1))}</span>
        </figure>
      </div>
      <dl className="d-org-kvs">
        <Line label={t("branding.current.updatedAt")}>
          <DateTime value={logo.updated_at} />
        </Line>
        <Line label={s.logoRevision}>
          <span className="d-num">{branding.revision}</span>
        </Line>
      </dl>
    </>
  );
}

export function Brand({ tenantId }: Readonly<{ tenantId: string }>) {
  const s = useSettingsCopy();
  const c = useOrgCopy();
  const t = useT();
  const limited = useStoreLimited();
  const read = useTenantBranding(tenantId, true);
  const issue = issueOf(read.isLoading, read.result);
  return (
    <SettingsPanel id="d-org-brand" title={c.tBrand}>
      {issue ? (
        <ReadLine s={s} section={c.tBrand} issue={issue} onRetry={() => void read.refetch()} />
      ) : null}
      {read.result?.kind === "ok" ? <Logo s={s} branding={read.result.data} /> : null}
      {/* RT-1750: the logo upload stays classic (D4-B); its link does not wait for the preview read,
          as the classic Settings link did not. A refused read means the role cannot change it. */}
      {read.isLoading || read.result?.kind === "noAccess" ? null : limited ? (
        <p className="d-muted">{t("settings.needsAllStores")}</p>
      ) : (
        <ClassicChange s={s} to={`/tenants/${tenantId}/branding`} />
      )}
    </SettingsPanel>
  );
}
