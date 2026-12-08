import { requestIdOf } from "@/lib/backend-envelope";
import { getTrackingProfile } from "@/lib/tracking-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useQuery } from "@tanstack/react-query";
import { useTodayCopy } from "../today/copy";
import { Panel, PanelSkeleton, ReadError } from "../today/parts";
import type { ProductsCopy } from "./copy";
import { canReadTrackingProfile } from "./logic";

/**
 * RT-1740 (Products S2) the product's tracking profile, read only. ONE `tenantAdminGetTrackingProfile`
 * read per product page, made only for owner and tenant admin (the API refuses every other role);
 * for anyone else there is no request and no section. Keyed under `catalog` so the workspace's
 * Refresh and freshness cover it. The page already shows the tracking mode and the expiry rule from
 * the detail read, so this section adds only what is new: whether the profile is locked. A 404 is
 * the API's non-disclosing refusal; a 429 waits out the shared Retry-After window, then offers a
 * retry; any other failure says so with the request id and a retry. No value is ever defaulted.
 */
type Failure = { kind: "not-found" | "generic"; requestId?: string };

class TrackingFetchError extends Error {
  constructor(readonly detail: Failure) {
    super("tracking-profile");
  }
}

const trackingProfileKey = (tenantId: string | null, productId: string) =>
  ["catalog", "tracking-profile", tenantId, productId] as const;

function useTrackingProfile(tenantId: string | null, productId: string, enabled: boolean) {
  return useQuery({
    queryKey: trackingProfileKey(tenantId, productId),
    enabled: enabled && Boolean(tenantId),
    retry: false,
    queryFn: async () => {
      const res = await getTrackingProfile(productId);
      if (res.status === 200 && res.data) return res.data;
      throw new TrackingFetchError({
        kind: res.status === 404 || res.status === 400 ? "not-found" : "generic",
        requestId: requestIdOf(res.error),
      });
    },
  });
}

function Failed({
  c,
  failure,
  retry,
}: Readonly<{ c: ProductsCopy; failure: Failure; retry: () => void }>): React.JSX.Element {
  const today = useTodayCopy();
  const rate = useRateLimit();
  if (failure.kind === "not-found") return <p className="d-muted">{c.trackingNotAvailable}</p>;
  // The wait is said only while the shared Retry-After window runs; after it, a retry is offered.
  if (rate.active) return <p className="d-muted">{c.rateLimited}</p>;
  return <ReadError c={today} requestId={failure.requestId} retry={retry} />;
}

type ProfileRead = ReturnType<typeof useTrackingProfile>;

const failureOf = (error: unknown): Failure | undefined => {
  if (!error) return undefined;
  return error instanceof TrackingFetchError ? error.detail : { kind: "generic" };
};

function Profile({ c, locked }: Readonly<{ c: ProductsCopy; locked: boolean }>) {
  return (
    <>
      <dl className="d-kv d-prod-kv">
        <dt>{c.profileState}</dt>
        <dd>{locked ? c.profileLocked : c.profileOpen}</dd>
      </dl>
      <p className="d-muted d-prod-note">{locked ? c.profileLockedNote : c.profileOpenNote}</p>
    </>
  );
}

function TrackingBody({ c, read }: Readonly<{ c: ProductsCopy; read: ProfileRead }>) {
  const failure = failureOf(read.error);
  // A first read, or a retry in flight, shows the skeleton (not the old error with a dead button).
  if (read.isLoading || (failure && read.isFetching)) {
    return <PanelSkeleton height={56} label={c.trackingLoading} />;
  }
  if (failure) return <Failed c={c} failure={failure} retry={() => void read.refetch()} />;
  // Values only from a read that has not failed: never a profile the server refused.
  return read.data ? <Profile c={c} locked={read.data.profile_locked} /> : null;
}

export function TrackingSection({
  c,
  tenantId,
  memberRole,
  productId,
}: Readonly<{
  c: ProductsCopy;
  tenantId: string | null;
  /** The person's role code in the tenant (not an ARIA role). */
  memberRole: string | null | undefined;
  productId: string;
}>): React.JSX.Element | null {
  const allowed = canReadTrackingProfile(memberRole) && Boolean(tenantId);
  const read = useTrackingProfile(tenantId, productId, allowed);
  // No read is made without the role or a tenant, so there is nothing to show either.
  if (!allowed) return null;
  return (
    <Panel id="d-prod-track-h" title={c.trackingProfile}>
      <div className="d-prod-pad">
        <TrackingBody c={c} read={read} />
      </div>
    </Panel>
  );
}
