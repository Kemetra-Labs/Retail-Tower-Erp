import {
  useUnknownItemDismiss,
  useUnknownItemLink,
  useUnknownItemReopen,
} from "@/catalog-core/useUnknownItemQueries";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1742: a write on the unknown-items queue also marks the Today count stale, and a 409
 * `already_reconciled` reads the queue again (the item was settled elsewhere). Done in the hooks, so
 * it happens even when the screen that started the write is gone.
 */
const dismissWrite = vi.fn();
const linkWrite = vi.fn();
const reopenWrite = vi.fn();
vi.mock("@/lib/unknown-items-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/unknown-items-queries")>()),
  dismissUnknownItem: (...a: unknown[]) => dismissWrite(...a),
  linkUnknownItem: (...a: unknown[]) => linkWrite(...a),
  reopenUnknownItem: (...a: unknown[]) => reopenWrite(...a),
}));

const TODAY = ["overview", "today-unknown", "t1", null, "owner"];
const QUEUE = ["rf4a", "unknown-items", "t1", {}];
const OTHER = ["overview", "today-stock", "t1", null, "owner"];

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
);
const stale = (key: unknown[]) => qc.getQueryState(key)?.isInvalidated ?? false;

beforeEach(() => {
  qc = new QueryClient();
  for (const key of [TODAY, QUEUE, OTHER]) qc.setQueryData(key, { x: 1 });
  dismissWrite.mockReset();
  linkWrite.mockReset();
  reopenWrite.mockReset();
});

const conflict = { status: 409, error: { error: { code: "already_reconciled" } } };

describe("after a write", () => {
  test("a dismiss marks the queue and the Today count stale, nothing else", async () => {
    dismissWrite.mockResolvedValue({ status: 200, data: { id: "u1" } });
    const { result } = renderHook(() => useUnknownItemDismiss("t1"), { wrapper });
    await act(() => result.current.mutateAsync("u1"));
    expect([stale(QUEUE), stale(TODAY), stale(OTHER)]).toEqual([true, true, false]);
  });
  test("a 409 already_reconciled reads the queue again (dismiss, link, reopen)", async () => {
    dismissWrite.mockResolvedValue(conflict);
    linkWrite.mockResolvedValue(conflict);
    reopenWrite.mockResolvedValue(conflict);
    const d = renderHook(() => useUnknownItemDismiss("t1"), { wrapper }).result;
    await act(() => d.current.mutateAsync("u1"));
    expect(stale(QUEUE)).toBe(true);
    qc.setQueryData(QUEUE, { x: 2 });
    const l = renderHook(() => useUnknownItemLink("t1"), { wrapper }).result;
    await act(() => l.current.mutateAsync({ id: "u1", productId: "p1" }));
    expect(stale(QUEUE)).toBe(true);
    qc.setQueryData(QUEUE, { x: 3 });
    const r = renderHook(() => useUnknownItemReopen("t1"), { wrapper }).result;
    await act(() => r.current.mutateAsync("u1"));
    expect(stale(QUEUE)).toBe(true);
  });
  test("any other refusal changes nothing and reads nothing", async () => {
    dismissWrite.mockResolvedValue({ status: 404, error: { error: { code: "not_found" } } });
    const { result } = renderHook(() => useUnknownItemDismiss("t1"), { wrapper });
    await act(() => result.current.mutateAsync("u1"));
    expect([stale(QUEUE), stale(TODAY)]).toEqual([false, false]);
  });
});
