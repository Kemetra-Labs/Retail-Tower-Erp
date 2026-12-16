import { createAuthRetry } from "@/lib/auth-interceptor";
import {
  clearActiveStore,
  getActiveContext,
  refreshSession,
  switchActiveStore,
  switchActiveTenant,
} from "@/lib/client";
import { queryKeys } from "@/lib/query";
import {
  RATE_LIMITED_STATUS,
  RateLimitError,
  isRateLimitError,
  rateLimitRemainingMs,
  retryRateLimitedOnly,
} from "@/lib/rate-limit";
/**
 * Active-context hook (SF-3, T014-T016). The read-only projection of the
 * server-resolved context (FR-003-005). `getActiveContext` is the source of
 * truth; the three mutators change it backend-side, then we invalidate the
 * context query so it re-fetches. No optimistic local mutation.
 *
 * A tenant switch clears the store backend-side (FR-003-006); because we
 * re-fetch rather than patch, the dropped store is reflected automatically by
 * the next `getActiveContext` payload.
 *
 * The context fetch runs through the 401 reactive-refresh interceptor (T009):
 * a 401 triggers `refreshSession` once + retry; if that still 401s the session
 * is lost (S5). The lost state is encoded in the query RESULT (not a ref), so
 * React re-renders and the guard routes to SF-1. Rendering of backend truth,
 * not a frontend authorization decision (FR-003-004).
 *
 * RT-621: a 429 (on the read or on its refresh) is NOT a lost session. The
 * query throws RateLimitError, so a context already on screen stays, and the
 * read is retried at most once after Retry-After. With no context yet the
 * protected area shows the rate-limit state, never the sign-in page.
 */
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { announceContextChange, onContextChange } from "./contextSync";

type ContextData = NonNullable<Awaited<ReturnType<typeof getActiveContext>>["data"]>;
type ContextResult = { kind: "context"; data: ContextData | null } | { kind: "session-lost" };

export interface ActiveContextValue {
  context: ContextData | null | undefined;
  isLoading: boolean;
  /** True when the context fetch 401'd AND the reactive refresh also failed (S5). */
  sessionLost: boolean;
  /** RT-621: the last context read was refused with 429 (never a sign-out). */
  rateLimited: boolean;
  /** memberships.length === 0 → no-access (S7); used by SF-1/SF-2 branching. */
  membershipCount: number;
  switchTenant: (tenantId: string) => Promise<void>;
  switchStore: (storeId: string) => Promise<void>;
  clearStore: () => Promise<void>;
  /** Re-fetch the context, e.g. after sign-in replaces a signed-out `session-lost` (RT-343). */
  refresh: () => Promise<void>;
  /**
   * RT-1852: re-read the context now and say whether the session is still `userId`'s with
   * `tenantId` active. False when either moved (another tab switched the tenant, or another user
   * signed in, even into the same tenant), when the session is lost and when the read failed: a
   * question is sent, and an answer shown, only when this says true.
   */
  confirmTenant: (tenantId: string, userId: string) => Promise<boolean>;
}

/**
 * RT-980: true while the provider's last-notified value still says "signed out"
 * but the query cache already holds the context fetched after sign-in. The
 * provider only re-renders when TanStack Query's (setTimeout-batched)
 * notification runs, so a navigation that renders first reads the stale
 * `session-lost` entry. A caller that would act on `sessionLost` (redirect to
 * /signin) waits instead: the notification is already scheduled, and the next
 * value is the fresh one. The cache is read at render time, so no ordering
 * between the notification and the navigation is assumed.
 */
export function useProviderBehindCache(value: ActiveContextValue): boolean {
  const qc = useQueryClient();
  const cached = qc.getQueryData<ContextResult>(queryKeys.activeContext);
  return value.sessionLost && cached?.kind === "context";
}

// RT-343: cancel first. A fetch still in flight with no data yet (e.g. the signed-out one started
// on /signin) would otherwise be reused by the invalidation and land its stale 401 after sign-in.
async function invalidateContext(qc: QueryClient): Promise<void> {
  await qc.cancelQueries({ queryKey: queryKeys.activeContext });
  await qc.invalidateQueries({ queryKey: queryKeys.activeContext });
}

export function useActiveContext(): ActiveContextValue {
  const qc = useQueryClient();

  // One interceptor instance per hook lifetime; coalesces concurrent 401s.
  const withAuthRetry = useRef(
    createAuthRetry({
      refreshSession: async () => {
        const res = await refreshSession();
        return { ok: res.status >= 200 && res.status < 300, status: res.status };
      },
      // Don't clear the cache here: this fires DURING the context query's own
      // execution, and clearing would re-trigger it in a loop. The session-lost
      // result drives the redirect; the sign-in route starts a fresh session.
      onSessionLost: () => {},
    }),
  ).current;

  const query = useQuery<ContextResult>({
    queryKey: queryKeys.activeContext,
    queryFn: async () => {
      const res = await withAuthRetry(() => getActiveContext());
      if (res.status === RATE_LIMITED_STATUS) {
        // The middleware already recorded the Retry-After; read what it left.
        throw new RateLimitError(Math.ceil(rateLimitRemainingMs() / 1000));
      }
      if (res.status === 401) {
        return { kind: "session-lost" };
      }
      return { kind: "context", data: res.data ?? null };
    },
    // Only a 429 is retried (once, after Retry-After); a 401 is final here.
    retry: retryRateLimitedOnly,
    // RT-1852: another tab may have switched the session's tenant or user; re-read on return to
    // this tab, even inside the 30 s stale time (the app-wide default stays off for every other
    // query). Signed out, there is nothing to re-check.
    refetchOnWindowFocus: (q) => (q.state.data?.kind === "context" ? "always" : false),
  });

  const invalidate = () => invalidateContext(qc);
  // RT-1852: this tab changed the session's context, so the other tabs re-read theirs.
  const changed = async () => {
    announceContextChange();
    await invalidate();
  };

  // RT-1852: another tab changed it. Re-read only; never announce back.
  useEffect(() => onContextChange(() => void invalidateContext(qc)), [qc]);

  const tenant = useMutation({
    mutationFn: (tenantId: string) => switchActiveTenant(tenantId),
    onSuccess: changed,
  });
  const store = useMutation({
    mutationFn: (storeId: string) => switchActiveStore(storeId),
    onSuccess: changed,
  });
  const clear = useMutation({
    mutationFn: () => clearActiveStore(),
    onSuccess: changed,
  });

  const result = query.data;
  const sessionLost = result?.kind === "session-lost";
  const context = result?.kind === "context" ? result.data : undefined;

  return {
    context,
    isLoading: query.isLoading,
    sessionLost,
    // failureReason covers the wait before the single retry, error the end state.
    rateLimited: isRateLimitError(query.error ?? query.failureReason),
    membershipCount: context?.memberships?.length ?? 0,
    switchTenant: async (tenantId) => {
      await tenant.mutateAsync(tenantId);
    },
    switchStore: async (storeId) => {
      await store.mutateAsync(storeId);
    },
    clearStore: async () => {
      await clear.mutateAsync();
    },
    refresh: async () => {
      await changed();
    },
    confirmTenant: async (tenantId, userId) => {
      const before = qc.getQueryState(queryKeys.activeContext)?.dataUpdateCount ?? 0;
      await qc.refetchQueries({ queryKey: queryKeys.activeContext, exact: true });
      const read = qc.getQueryState<ContextResult>(queryKeys.activeContext);
      // Only a read that landed after this call counts: a re-read cancelled midway (another tab's
      // signal) or paused offline leaves the earlier state, which proves nothing about the session
      // now. The update counter, unlike a timestamp, cannot tie within one millisecond.
      if (read?.status !== "success" || read.dataUpdateCount <= before) return false;
      if (read.data?.kind !== "context") return false;
      return read.data.data?.active_tenant?.id === tenantId && read.data.data?.user?.id === userId;
    },
  };
}
