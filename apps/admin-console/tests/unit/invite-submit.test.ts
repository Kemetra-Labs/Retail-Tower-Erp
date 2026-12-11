import { beforeEach, describe, expect, test, vi } from "vitest";

const createInvitation = vi.fn();
vi.mock("@/lib/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client")>();
  return { ...actual, createInvitation: (...a: unknown[]) => createInvitation(...a) };
});

import type { InvitationCreateBody } from "@/lib/client";
import { type InviteDeps, MAX_TOO_EARLY_RETRIES, submitInvite } from "@/lib/inviteSubmit";

/**
 * RT-1797 (N4) the invite retry steps as a pure function (RT-1747 plan section 5): the pure twin of
 * the classic drawer cases in `invite-member.test.tsx` (which stays unchanged), plus the 425 bound
 * and the abort during a wait.
 */

const BODY: InvitationCreateBody = {
  email: "new@northstar.eg",
  role_code: "store_staff",
  store_access_kind: "all",
};

function result(status: number, code?: string, headers: Record<string, string> = {}) {
  return {
    status,
    data: undefined,
    error: code ? { error: { code, request_id: "req-x" } } : undefined,
    headers: new Headers(headers),
  };
}

function deps(over: Partial<InviteDeps> = {}): InviteDeps & {
  signOut: ReturnType<typeof vi.fn>;
  sleep: ReturnType<typeof vi.fn>;
  onTooEarly: ReturnType<typeof vi.fn>;
} {
  return {
    signOut: vi.fn(),
    refresh: vi.fn(async () => ({ ok: true, status: 200 })),
    sleep: vi.fn(async () => undefined),
    onTooEarly: vi.fn(),
    ...over,
  } as never;
}

const keysSent = () => createInvitation.mock.calls.map((c) => c[1]);

describe("submitInvite", () => {
  beforeEach(() => createInvitation.mockReset());

  test("201 and a replay are invited; the body and key go to createInvitation as given", async () => {
    createInvitation.mockResolvedValueOnce(result(201));
    await expect(submitInvite(BODY, "key-1", deps())).resolves.toEqual({ kind: "invited" });
    expect(createInvitation).toHaveBeenCalledWith(BODY, "key-1");
    createInvitation.mockResolvedValueOnce(
      result(201, undefined, { "Idempotent-Replayed": "true" }),
    );
    await expect(submitInvite(BODY, "key-2", deps())).resolves.toEqual({ kind: "invited" });
  });

  test("400 validation is the email field error", async () => {
    createInvitation.mockResolvedValue(result(400, "validation_error"));
    await expect(submitInvite(BODY, "k", deps())).resolves.toEqual({
      kind: "field",
      messageKey: "operators.invite.errors.validation",
    });
  });

  test("400 key fault resubmits silently with a new key", async () => {
    createInvitation
      .mockResolvedValueOnce(result(400, "idempotency_key_malformed"))
      .mockResolvedValueOnce(result(201));
    await expect(submitInvite(BODY, "key-1", deps())).resolves.toEqual({ kind: "invited" });
    const [first, second] = keysSent();
    expect(first).toBe("key-1");
    expect(second).not.toBe("key-1");
  });

  test.each([
    [403, "forbidden", "danger", "operators.invite.errors.forbidden"],
    [409, "pending_invitation", "warning", "operators.invite.errors.pendingExists"],
    [409, "idempotency_key_conflict", "danger", "operators.invite.errors.keyConflict"],
    [500, "internal", "danger", "operators.invite.errors.generic"],
  ])("%i %s is a %s banner with the request id", async (status, code, variant, messageKey) => {
    createInvitation.mockResolvedValue(result(status, code));
    await expect(submitInvite(BODY, "k", deps())).resolves.toEqual({
      kind: "banner",
      banner: { variant, messageKey, requestId: "req-x" },
    });
    expect(createInvitation).toHaveBeenCalledOnce();
  });

  test("425 waits Retry-After and resubmits with the SAME key, with the countdown", async () => {
    createInvitation
      .mockResolvedValueOnce(result(425, undefined, { "Retry-After": "3" }))
      .mockResolvedValueOnce(result(201));
    const d = deps();
    await expect(submitInvite(BODY, "key-1", d)).resolves.toEqual({ kind: "invited" });
    expect(keysSent()).toEqual(["key-1", "key-1"]);
    expect(d.sleep).toHaveBeenCalledWith(3000);
    expect(d.onTooEarly.mock.calls).toEqual([[3], [null]]);
  });

  test("a fourth 425 is tooLong: no fourth retry", async () => {
    createInvitation.mockResolvedValue(result(425, undefined, { "Retry-After": "1" }));
    await expect(submitInvite(BODY, "key-1", deps())).resolves.toEqual({
      kind: "banner",
      banner: { variant: "danger", messageKey: "operators.invite.errors.tooLong" },
    });
    expect(createInvitation).toHaveBeenCalledTimes(MAX_TOO_EARLY_RETRIES + 1);
  });

  test("a signal aborted during the 425 wait sends nothing more and is aborted", async () => {
    createInvitation.mockResolvedValue(result(425, undefined, { "Retry-After": "2" }));
    const ctl = new AbortController();
    const d = deps({
      sleep: vi.fn(async () => {
        ctl.abort();
      }),
      signal: ctl.signal,
    });
    await expect(submitInvite(BODY, "key-1", d)).resolves.toEqual({ kind: "aborted" });
    expect(createInvitation).toHaveBeenCalledOnce();
  });

  test("an aborted signal stops a key-fault resubmit too", async () => {
    const ctl = new AbortController();
    createInvitation.mockImplementation(async () => {
      ctl.abort();
      return result(400, "idempotency_key_required");
    });
    await expect(submitInvite(BODY, "k", deps({ signal: ctl.signal }))).resolves.toEqual({
      kind: "aborted",
    });
    expect(createInvitation).toHaveBeenCalledOnce();
  });

  test("401 with a good refresh is the selectTenant warning, never a sign-out", async () => {
    createInvitation.mockResolvedValue(result(401));
    const d = deps();
    await expect(submitInvite(BODY, "k", d)).resolves.toEqual({
      kind: "banner",
      banner: { variant: "warning", messageKey: "operators.invite.errors.selectTenant" },
    });
    expect(d.signOut).not.toHaveBeenCalled();
  });

  test("a signal aborted while the 401 refresh is pending never sends the reissue", async () => {
    createInvitation.mockResolvedValue(result(401));
    const ctl = new AbortController();
    const d = deps({
      refresh: vi.fn(async () => {
        ctl.abort();
        return { ok: true, status: 200 };
      }),
      signal: ctl.signal,
    });
    await expect(submitInvite(BODY, "k", d)).resolves.toEqual({ kind: "aborted" });
    expect(createInvitation).toHaveBeenCalledOnce();
    expect(d.signOut).not.toHaveBeenCalled();
  });

  test("a signal aborted while a 425 is in flight shows no countdown and waits for nothing", async () => {
    const ctl = new AbortController();
    createInvitation.mockImplementation(async () => {
      ctl.abort();
      return result(425, undefined, { "Retry-After": "2" });
    });
    const d = deps({ signal: ctl.signal });
    await expect(submitInvite(BODY, "k", d)).resolves.toEqual({ kind: "aborted" });
    expect(d.onTooEarly).not.toHaveBeenCalled();
    expect(d.sleep).not.toHaveBeenCalled();
    expect(createInvitation).toHaveBeenCalledOnce();
  });

  test("an abort during a 401 refresh that fails still signs out: the session is gone", async () => {
    createInvitation.mockResolvedValue(result(401));
    const ctl = new AbortController();
    const d = deps({
      refresh: vi.fn(async () => {
        ctl.abort();
        return { ok: false, status: 401 };
      }),
      signal: ctl.signal,
    });
    await expect(submitInvite(BODY, "k", d)).resolves.toEqual({ kind: "signed-out" });
    expect(d.signOut).toHaveBeenCalledOnce();
    expect(createInvitation).toHaveBeenCalledOnce();
  });

  test("an already aborted signal sends nothing", async () => {
    const ctl = new AbortController();
    ctl.abort();
    await expect(submitInvite(BODY, "k", deps({ signal: ctl.signal }))).resolves.toEqual({
      kind: "aborted",
    });
    expect(createInvitation).not.toHaveBeenCalled();
  });

  test("401 with a failed refresh signs out", async () => {
    createInvitation.mockResolvedValue(result(401));
    const d = deps({ refresh: vi.fn(async () => ({ ok: false, status: 401 })) });
    await expect(submitInvite(BODY, "k", d)).resolves.toEqual({ kind: "signed-out" });
    expect(d.signOut).toHaveBeenCalledOnce();
  });
});
