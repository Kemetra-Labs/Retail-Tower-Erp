/**
 * RT-1799: the retire-a-revoked-device code lookup never reads as done while it is paused
 * offline. A first lookup has no data (isPending); a refetch after Back keeps the earlier count
 * with isPending false, so isPaused must hold it too.
 */
import { useReplacementCodes } from "@/lib/useDeviceLifecycle";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

const listCodes = vi.fn();
vi.mock("@/lib/device-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/device-queries")>()),
  consoleListPairingCodes: (...a: unknown[]) => listCodes(...a),
}));

const scope = { tenantId: "t1", activeStoreId: null };

function wrapper(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

afterEach(() => {
  onlineManager.setOnline(true);
  listCodes.mockReset();
});

describe("useReplacementCodes while offline", () => {
  test("a paused refetch with an earlier zero count still reads as loading", async () => {
    listCodes.mockResolvedValue({ status: 200, data: { items: [], nextCursor: null } });
    const qc = new QueryClient();
    const { result, rerender } = renderHook(
      ({ on }: { on: boolean }) => useReplacementCodes(scope, "d1", on),
      { wrapper: wrapper(qc), initialProps: { on: true } },
    );
    await waitFor(() => expect(result.current.count).toBe(0));
    expect(result.current.isLoading).toBe(false);
    rerender({ on: false });
    onlineManager.setOnline(false);
    rerender({ on: true });
    await waitFor(() => expect(qc.getQueryCache().getAll()[0]?.state.fetchStatus).toBe("paused"));
    expect(result.current.count).toBe(0);
    expect(result.current.isLoading).toBe(true);
  });

  test("a first lookup paused offline reads as loading, not as zero", async () => {
    onlineManager.setOnline(false);
    const qc = new QueryClient();
    const { result } = renderHook(() => useReplacementCodes(scope, "d1", true), {
      wrapper: wrapper(qc),
    });
    expect(result.current.count).toBeUndefined();
    expect(result.current.isLoading).toBe(true);
  });
});
