import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1852: one session cookie, many tabs. A tab that changes the session's context tells the
 * others, every tab re-reads its context on focus, and `confirmTenant` re-reads it and says
 * whether the tenant on screen is still the session's.
 */
vi.mock("@/lib/client", () => ({
  signOut: vi.fn(),
  getActiveContext: vi.fn(),
  switchActiveTenant: vi.fn(),
  switchActiveStore: vi.fn(),
  clearActiveStore: vi.fn(),
  refreshSession: vi.fn(),
}));

import { announceContextChange, onContextChange } from "@/context/contextSync";
import { useActiveContext } from "@/context/useActiveContext";
import * as client from "@/lib/client";
import { createQueryClient } from "@/lib/query";
import { useSignOut } from "@/shell/useSignOut";
import { MemoryRouter } from "react-router";

const CHANNEL = "rt-console-context";

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>;
}

const ctx = (tenantId: string, userId = "u1") => ({
  status: 200,
  data: {
    user: { id: userId, email: "a@b.co", is_platform_admin: false },
    active_tenant: { id: tenantId, name: tenantId },
    active_store: null,
    active_role_code: "owner",
    memberships: [{ tenant_id: tenantId, tenant_name: tenantId }],
  },
});

/** Another tab: its own channel object, as a second browsing context would have. */
let otherTab: BroadcastChannel;
let heard: unknown[];

beforeEach(() => {
  vi.clearAllMocks();
  heard = [];
  otherTab = new BroadcastChannel(CHANNEL);
  otherTab.onmessage = (event) => heard.push(event.data);
});
afterEach(() => otherTab.close());

async function mounted() {
  const hook = renderHook(() => useActiveContext(), { wrapper });
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  return hook;
}

describe("another tab hears this tab's change", () => {
  test("a tenant switch, a store switch, clearing the store and a refresh each announce one bare signal", async () => {
    vi.mocked(client.getActiveContext).mockResolvedValue(ctx("t1") as never);
    for (const m of [client.switchActiveTenant, client.switchActiveStore, client.clearActiveStore])
      vi.mocked(m).mockResolvedValue({ status: 200 } as never);
    const { result } = await mounted();

    await result.current.switchTenant("t2");
    await result.current.switchStore("s2");
    await result.current.clearStore();
    await result.current.refresh();

    await waitFor(() => expect(heard).toHaveLength(4));
    // No tenant, store or user id travels: only the signal.
    expect(new Set(heard)).toEqual(new Set(["context-changed"]));
  });

  test("signing out announces it too, so the other tabs find the session gone", async () => {
    vi.mocked(client.signOut).mockResolvedValue({ status: 204 } as never);
    const { result } = renderHook(() => useSignOut(), {
      wrapper: ({ children }) => <MemoryRouter>{wrapper({ children })}</MemoryRouter>,
    });
    await result.current();
    await waitFor(() => expect(heard).toEqual(["context-changed"]));
  });

  test("a failed switch announces nothing", async () => {
    vi.mocked(client.getActiveContext).mockResolvedValue(ctx("t1") as never);
    vi.mocked(client.switchActiveTenant).mockRejectedValue(new Error("offline"));
    const { result } = await mounted();
    await result.current.switchTenant("t2").catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toEqual([]);
  });
});

describe("this tab hears another tab's change", () => {
  test("the signal makes this tab re-read its context, and it never echoes it back", async () => {
    vi.mocked(client.getActiveContext)
      .mockResolvedValueOnce(ctx("t1") as never)
      .mockResolvedValue(ctx("t2") as never);
    const { result } = await mounted();
    expect(result.current.context?.active_tenant?.id).toBe("t1");

    otherTab.postMessage("context-changed");

    await waitFor(() => expect(result.current.context?.active_tenant?.id).toBe("t2"));
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toEqual([]);
  });

  test("any other message is ignored", async () => {
    vi.mocked(client.getActiveContext).mockResolvedValue(ctx("t1") as never);
    await mounted();
    otherTab.postMessage({ tenant: "t2" });
    await new Promise((r) => setTimeout(r, 50));
    expect(client.getActiveContext).toHaveBeenCalledTimes(1);
  });

  test("a listener that unsubscribed is not called", async () => {
    const onChange = vi.fn();
    const stop = onContextChange(onChange);
    stop();
    otherTab.postMessage("context-changed");
    await new Promise((r) => setTimeout(r, 50));
    expect(onChange).not.toHaveBeenCalled();
  });

  test("this tab does not hear its own announcement", async () => {
    const onChange = vi.fn();
    const stop = onContextChange(onChange);
    announceContextChange();
    await waitFor(() => expect(heard).toEqual(["context-changed"]));
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });
});

describe("confirmTenant", () => {
  test("re-reads the context and says true while the session's tenant is the one on screen", async () => {
    vi.mocked(client.getActiveContext).mockResolvedValue(ctx("t1") as never);
    const { result } = await mounted();
    expect(await result.current.confirmTenant("t1", "u1")).toBe(true);
    expect(client.getActiveContext).toHaveBeenCalledTimes(2);
  });

  test("false once another tab moved the session to another tenant", async () => {
    vi.mocked(client.getActiveContext)
      .mockResolvedValueOnce(ctx("t1") as never)
      .mockResolvedValue(ctx("t2") as never);
    const { result } = await mounted();
    expect(await result.current.confirmTenant("t1", "u1")).toBe(false);
  });

  test("false once another user signed in, even into the same tenant", async () => {
    vi.mocked(client.getActiveContext)
      .mockResolvedValueOnce(ctx("t1") as never)
      .mockResolvedValue(ctx("t1", "u2") as never);
    const { result } = await mounted();
    expect(await result.current.confirmTenant("t1", "u1")).toBe(false);
  });

  test("false when the session is gone (another tab signed out)", async () => {
    vi.mocked(client.getActiveContext)
      .mockResolvedValueOnce(ctx("t1") as never)
      .mockResolvedValue({ status: 401 } as never);
    vi.mocked(client.refreshSession).mockResolvedValue({ status: 401 } as never);
    const { result } = await mounted();
    expect(await result.current.confirmTenant("t1", "u1")).toBe(false);
  });

  test("false when another tab's signal cancels the re-read: the earlier state proves nothing", async () => {
    vi.mocked(client.getActiveContext).mockResolvedValueOnce(ctx("t1") as never);
    const { result } = await mounted();
    let release: (v: unknown) => void = () => {};
    vi.mocked(client.getActiveContext)
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            release = r;
          }) as never,
      )
      .mockResolvedValue(ctx("t2") as never);
    const confirming = result.current.confirmTenant("t1", "u1");
    await waitFor(() => expect(client.getActiveContext).toHaveBeenCalledTimes(2));
    otherTab.postMessage("context-changed");
    // The signal cancels the pending re-read and starts a new one before the old one could land.
    await waitFor(() => expect(client.getActiveContext).toHaveBeenCalledTimes(3));
    release(ctx("t1"));
    expect(await confirming).toBe(false);
  });

  test("false when the re-read fails: nothing is confirmed on a failed read", async () => {
    vi.mocked(client.getActiveContext)
      .mockResolvedValueOnce(ctx("t1") as never)
      .mockRejectedValue(new Error("offline"));
    const { result } = await mounted();
    expect(await result.current.confirmTenant("t1", "u1")).toBe(false);
  });
});
