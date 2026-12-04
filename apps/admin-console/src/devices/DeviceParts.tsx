/**
 * RT-371 shared presenters for the fleet table and the device detail. Each
 * state renders as text first (UX-02); colour only reinforces it. Nothing here
 * renders "healthy": trust state is the credential's state, last seen is
 * activity with its source, and unknown stays unknown (RT-287 D-Q6).
 */
import { DateTime, useT } from "@/i18n";
import { isPastExpiry, lastSeenView, trustBadgeClass, trustStateView } from "./deviceLogic";
import "./devices.css";

/** A time is an LTR run inside either direction's sentence or row. */
export function LtrTime({
  value,
  timeZone,
}: Readonly<{ value: string; timeZone?: string }>): React.JSX.Element {
  return (
    <bdi dir="ltr">
      <DateTime value={value} timeZone={timeZone} />
    </bdi>
  );
}

/** The terminal label, or a quiet "No label"; the id is machine data (UX-11, D10a). */
export function DeviceName({
  label,
  deviceId,
  showDeviceId = true,
}: Readonly<{
  label: string | null;
  deviceId: string;
  showDeviceId?: boolean;
}>): React.JSX.Element {
  const t = useT();
  return (
    <span className="device-name">
      {label ? (
        <bdi dir="auto">{label}</bdi>
      ) : (
        <span className="device-quiet">{t("devices.list.unlabelled")}</span>
      )}
      {showDeviceId ? (
        <bdi dir="ltr" className="device-name__id">
          {deviceId}
        </bdi>
      ) : null}
    </span>
  );
}

export function TrustBadge({ trustState }: Readonly<{ trustState: string }>): React.JSX.Element {
  const t = useT();
  const view = trustStateView({ trustState });
  // An unrecognised state is unknown, not a failure (DESIGN.md 13.7 rule 4): the extra hook lets
  // the Premium Living layer draw it with the UX-02 dashed style; the legacy look is unchanged.
  const unknown = view.key === "devices.trust.unknown" ? " device-trust--unknown" : "";
  return <span className={`${trustBadgeClass({ trustState })}${unknown}`}>{t(view.key)}</span>;
}

/** Last seen with its source label, or a quiet "not recorded" (RT-956). */
export function LastSeen({
  lastSeenAt,
  lastSeenSource,
  timeZone,
  showSource = false,
}: Readonly<{
  lastSeenAt: string | null;
  lastSeenSource: string | null;
  timeZone?: string;
  showSource?: boolean;
}>): React.JSX.Element {
  const t = useT();
  const view = lastSeenView({ lastSeenAt, lastSeenSource });
  if (view.kind === "notRecorded") {
    return <span className="device-quiet">{t(view.key)}</span>;
  }
  return (
    <span className="device-name">
      <DateTime value={view.at} timeZone={timeZone} />
      {showSource || !view.sourceKnown ? (
        <small
          className={
            view.sourceKnown
              ? "device-quiet"
              : "device-flag device-flag--danger device-flag--unknown"
          }
        >
          {t(view.sourceKey)}
        </small>
      ) : null}
    </span>
  );
}

/**
 * What needs attention on a row, from recorded fields only: an open custody
 * exception (the server ranks it first), and an expiry that has passed but is
 * not enforced yet. No "expiring soon" threshold is invented. RT-1312: a till that
 * holds a refused sale or a sale from an earlier pairing (`strandedSales`, from its
 * last heartbeat) is flagged too; the server's order is kept, so it is not ranked.
 */
export function Attention({
  device,
  now,
  strandedSales = false,
}: Readonly<{
  device: { custodyExceptionShiftId: string | null; trustState: string; expiresAt: string };
  now: number;
  strandedSales?: boolean;
}>): React.JSX.Element {
  const t = useT();
  const flags: React.JSX.Element[] = [];
  if (device.custodyExceptionShiftId) {
    flags.push(
      <span key="custody" className="device-flag device-flag--danger">
        {t("devices.attention.custody")}
      </span>,
    );
  }
  if (strandedSales) {
    flags.push(
      <span key="stranded" className="device-flag device-flag--danger">
        {t("devices.attention.strandedSales")}
      </span>,
    );
  }
  if (device.trustState === "active" && isPastExpiry(device.expiresAt, now)) {
    flags.push(
      <span key="expiry" className="device-flag device-flag--warning">
        {t("devices.attention.pastExpiry")}
      </span>,
    );
  }
  if (flags.length === 0) {
    return <span className="device-quiet">{t("devices.list.noAttention")}</span>;
  }
  return <span className="device-name">{flags}</span>;
}
