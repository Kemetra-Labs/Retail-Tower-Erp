import type { MessageKey } from "@/i18n";
import { type InvitationCreateBody, createInvitation } from "@/lib/client";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { classifyInviteOutcome } from "@/lib/inviteIdempotency";
import { runInviteWithAuth } from "@/lib/useInviteAuth";

/**
 * RT-1797 (N4) the retry steps of one invitation, moved unchanged out of the classic
 * `operators/InviteMember.tsx` so the classic drawer and the VNext Team sheet send it the same way
 * (RT-1747 plan section 5). Pure with respect to React: what the caller renders is returned, and the
 * side effects (sign out, the 425 countdown, the wait) are passed in.
 *
 *   - 201 / replay        → invited
 *   - 400 validation       → the email field error
 *   - 400 key fault        → a new key, resubmitted silently (unbounded, as classic: gap G5)
 *   - 403 / 409 / other    → a banner with the request id
 *   - 425                  → wait Retry-After, then the SAME key; after the third, `tooLong`
 *   - 401 precondition     → the `selectTenant` warning, never a sign-out
 *   - 401, refresh failed  → `deps.signOut()`
 *
 * The tenant comes from the session, not the body, so `deps.signal` is checked before every
 * resubmit: a tenant or scope change during a 425 wait stops here, sends nothing more and returns
 * `aborted` (no success, no banner).
 */

export const MAX_TOO_EARLY_RETRIES = 3;

export type InviteBanner = {
  variant: "danger" | "warning";
  messageKey: MessageKey;
  requestId?: string;
};

export type InviteResult =
  | { kind: "invited" }
  | { kind: "field"; messageKey: MessageKey }
  | { kind: "banner"; banner: InviteBanner }
  | { kind: "signed-out" }
  | { kind: "aborted" };

export interface InviteDeps {
  signOut: () => unknown;
  /** The `refreshSession` wrapper: ok when the refresh answered 2xx. */
  refresh: () => Promise<{ ok: boolean; status?: number }>;
  /** The 425 countdown: seconds while waiting, null when the wait ends. */
  onTooEarly?: (seconds: number | null) => void;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Thrown by the send when the signal was aborted (e.g. while a 401 refresh was pending). */
class InviteAborted extends Error {}

const banner = (
  variant: InviteBanner["variant"],
  messageKey: MessageKey,
  requestId?: string,
): InviteResult => ({ kind: "banner", banner: { variant, messageKey, requestId } });

/** Send one invitation with `key`, following the steps above. */
export async function submitInvite(
  body: InvitationCreateBody,
  key: string,
  deps: InviteDeps,
  tooEarlyRetries = 0,
): Promise<InviteResult> {
  // The send is checked against the signal every time it runs, including the reissue after a 401
  // refresh inside `runInviteWithAuth`: an aborted sheet never sends (no signal: classic, unchanged).
  const sendOnce = () => {
    if (deps.signal?.aborted) throw new InviteAborted();
    return createInvitation(body, key);
  };
  let outcome: Awaited<ReturnType<typeof runInviteWithAuth<Awaited<ReturnType<typeof sendOnce>>>>>;
  try {
    outcome = await runInviteWithAuth(sendOnce, deps.refresh);
  } catch (error) {
    if (error instanceof InviteAborted) return { kind: "aborted" };
    throw error;
  }
  if (outcome.kind === "session-expired") {
    // Even for an aborted sheet: the session is gone either way, and the console must not stay
    // signed in on it (the refresh failed, so nothing was reissued).
    void deps.signOut();
    return { kind: "signed-out" };
  }
  if (outcome.kind === "precondition") {
    return banner("warning", "operators.invite.errors.selectTenant");
  }
  const result = outcome.result;
  const classified = classifyInviteOutcome({
    status: result.status,
    headers: result.headers,
    error: result.error as { error?: { code?: string; request_id?: string } } | undefined,
  });
  switch (classified.kind) {
    case "created":
    case "replayed":
      return { kind: "invited" };
    case "validation":
      return { kind: "field", messageKey: "operators.invite.errors.validation" };
    case "regenerate-key":
      // Client-internal key fault: a new key, resubmitted silently.
      if (deps.signal?.aborted) return { kind: "aborted" };
      return submitInvite(body, newIdempotencyKey(), deps, tooEarlyRetries);
    case "forbidden":
      return banner("danger", "operators.invite.errors.forbidden", classified.requestId);
    case "pending-exists":
      return banner("warning", "operators.invite.errors.pendingExists", classified.requestId);
    case "key-conflict":
      return banner("danger", "operators.invite.errors.keyConflict", classified.requestId);
    case "too-early": {
      // Aborted while the 425 was on its way back: no countdown, no wait, nothing more is sent.
      if (deps.signal?.aborted) return { kind: "aborted" };
      if (tooEarlyRetries >= MAX_TOO_EARLY_RETRIES) {
        return banner("danger", "operators.invite.errors.tooLong");
      }
      // The SAME key after Retry-After (bounded; the caller shows the countdown).
      deps.onTooEarly?.(classified.retryAfterSeconds);
      await (deps.sleep ?? defaultSleep)(classified.retryAfterSeconds * 1000);
      deps.onTooEarly?.(null);
      if (deps.signal?.aborted) return { kind: "aborted" };
      return submitInvite(body, key, deps, tooEarlyRetries + 1);
    }
    default:
      return banner("danger", "operators.invite.errors.generic", classified.requestId);
  }
}
