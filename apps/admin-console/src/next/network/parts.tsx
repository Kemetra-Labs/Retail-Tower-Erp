import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { useLocale, useT } from "@/i18n";
import type { Rf2ErrorRender } from "@/lib/rf2-queries";
import { zoneCity } from "@/lib/timezones";
import { useRateLimit } from "@/lib/useRateLimit";
import { Message } from "../products/parts";
import { Mono } from "../sales/writeParts";
import { useTodayCopy } from "../today/copy";
import { ReadError } from "../today/parts";
import { Pill } from "../ui";
import { LoadingPanel } from "../workspace";
import type { NetworkCopy } from "./copy";
import { isSuspended } from "./logic";

/** RT-1779 (N1) small shared parts of the Stores & team workspace. Presentational only. */

export interface NetworkScope {
  tenantId: string | null;
  role: string | null;
}

/**
 * The active tenant and the role the UI gates on. `next` reads the context directly (as
 * `next/useStoreAccess.ts` does), not `@/stores/useStoreScope`, which `next` may not import.
 */
export function useNetworkScope(): NetworkScope {
  const { context } = useActiveContextValue();
  return { tenantId: context?.active_tenant?.id ?? null, role: roleCodeOf(context) };
}

/** Active stays quiet (a flag, not a proven outcome: classic `StoreStateBadge`); Suspended is a pill. */
export function StoreStatePill({
  c,
  store,
}: Readonly<{ c: NetworkCopy; store: { is_active?: boolean } }>): React.JSX.Element {
  if (!isSuspended(store)) return <span className="d-net-quiet">{c.stateActive}</span>;
  return <Pill kind="warn">{c.stateSuspended}</Pill>;
}

/** «القاهرة (Africa/Cairo)»: the city, then the IANA identity left-to-right; never a fixed offset. */
export function ZoneLabel({
  c,
  zone,
}: Readonly<{ c: NetworkCopy; zone?: string }>): React.JSX.Element {
  const locale = useLocale();
  if (!zone) return <span className="d-muted">{c.noZone}</span>;
  const city = zoneCity(zone, locale);
  const identity = (
    <bdi dir="ltr" className="d-mono">
      {zone}
    </bdi>
  );
  return city ? (
    <span>
      {city} ({identity})
    </span>
  ) : (
    identity
  );
}

export function Loading({ label, height = 200 }: Readonly<{ label: string; height?: number }>) {
  return <LoadingPanel label={label} height={height} />;
}

/**
 * A store read that failed (classic `mapRf2Error`). A 401 on a store read is a scope problem, never a
 * sign-out (OQ-4); a 404 is the uniform "not available"; a retryable failure gets the request id and
 * a retry (unless the shared rate-limit window holds); anything else says why, with the request id.
 */
export function StoreReadFailure({
  c,
  render,
  retry,
  notAvailable,
}: Readonly<{
  c: NetworkCopy;
  render: Rf2ErrorRender | null;
  retry: () => void;
  notAvailable: string;
}>): React.JSX.Element {
  const t = useT();
  const today = useTodayCopy();
  const rate = useRateLimit();
  if (render?.kind === "scope-required") {
    return <Message title={c.scopeTitle} body={t(render.messageKey)} alert />;
  }
  if (render?.kind === "not-found")
    return <Message title={c.notAvailableTitle} body={notAvailable} />;
  const requestId = render && "requestId" in render ? render.requestId : undefined;
  const retryable = render === null || (render.kind === "banner" && render.retryable);
  if (retryable && rate.active) {
    return (
      <section className="d-panel d-net-line">
        <p className="d-muted">{c.rateLimited}</p>
      </section>
    );
  }
  if (retryable) {
    return (
      <section className="d-panel">
        <ReadError c={today} requestId={requestId} retry={retry} />
      </section>
    );
  }
  return (
    <Message title={c.notAvailableTitle} body={render ? t(render.messageKey) : ""} alert>
      {requestId ? (
        <p className="d-muted">
          {today.requestId}: <Mono value={requestId} />
        </p>
      ) : null}
    </Message>
  );
}
