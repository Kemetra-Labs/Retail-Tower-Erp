import { overviewKey } from "@/attention/usePanelQuery";
import {
  useUnknownItemBulkDismiss,
  useUnknownItemDismiss,
  useUnknownItemLink,
  useUnknownItemReopen,
} from "@/lib/useUnknownItemQueries";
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
const bulkWrite = vi.fn();
vi.mock("@/lib/unknown-items-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/unknown-items-queries")>()),
  dismissUnknownItem: (...a: unknown[]) => dismissWrite(...a),
  linkUnknownItem: (...a: unknown[]) => linkWrite(...a),
  reopenUnknownItem: (...a: unknown[]) => reopenWrite(...a),
  bulkDismissUnknownItems: (...a: unknown[]) => bulkWrite(...a),
}));

// Built with the Today panel's own key helper, so a change of its shape cannot leave this test green.
const SCOPE = { tenantId: "t1", activeStoreId: null, role: "owner" };
const TODAY = [...overviewKey("today-unknown", SCOPE)];
const QUEUE = ["rf4a", "unknown-items", "t1", {}];
const ITEM = ["rf4a", "unknown-item", "u1"];
const OTHER = [...overviewKey("today-stock", SCOPE)];

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
);
const stale = (key: unknown[]) => qc.getQueryState(key)?.isInvalidated ?? false;

beforeEach(() => {
  qc = new QueryClient();
  for (const key of [TODAY, QUEUE, OTHER, ITEM]) qc.setQueryData(key, { x: 1 });
  dismissWrite.mockReset();
  linkWrite.mockReset();
  reopenWrite.mockReset();
  bulkWrite.mockReset();
});

const conflict = { status: 409, error: { error: { code: "already_reconciled" } } };

describe("after a write", () => {
  test("a dismiss marks the queue and the Today count stale, nothing else", async () => {
    dismissWrite.mockResolvedValue({ status: 200, data: { id: "u1" } });
    const { result } = renderHook(() => useUnknownItemDismiss("t1"), { wrapper });
    await act(() => result.current.mutateAsync("u1"));
    expect([stale(QUEUE), stale(TODAY), stale(OTHER)]).toEqual([true, true, false]);
  });
  test("a dismiss shows the answered item at once, so an open inspector stops offering pending actions", async () => {
    dismissWrite.mockResolvedValue({
      status: 200,
      data: { id: "u1", resolution_status: "dismissed" },
    });
    const { result } = renderHook(() => useUnknownItemDismiss("t1"), { wrapper });
    await act(() => result.current.mutateAsync("u1"));
    expect(qc.getQueryData(ITEM)).toEqual({
      kind: "item",
      item: { id: "u1", resolution_status: "dismissed" },
    });
  });
  test("a 409 already_reconciled also reads the item again", async () => {
    dismissWrite.mockResolvedValue(conflict);
    const { result } = renderHook(() => useUnknownItemDismiss("t1"), { wrapper });
    await act(() => result.current.mutateAsync("u1"));
    expect(stale(ITEM)).toBe(true);
  });
  test("a 409 already_reconciled reads the queue and the Today count again (dismiss, link, reopen)", async () => {
    dismissWrite.mockResolvedValue(conflict);
    linkWrite.mockResolvedValue(conflict);
    reopenWrite.mockResolvedValue(conflict);
    const fresh = () => {
      qc.setQueryData(QUEUE, { x: 2 });
      qc.setQueryData(TODAY, { x: 2 });
    };
    const d = renderHook(() => useUnknownItemDismiss("t1"), { wrapper }).result;
    await act(() => d.current.mutateAsync("u1"));
    expect([stale(QUEUE), stale(TODAY)]).toEqual([true, true]);
    fresh();
    const l = renderHook(() => useUnknownItemLink("t1"), { wrapper }).result;
    await act(() => l.current.mutateAsync({ id: "u1", productId: "p1" }));
    expect([stale(QUEUE), stale(TODAY)]).toEqual([true, true]);
    fresh();
    const r = renderHook(() => useUnknownItemReopen("t1"), { wrapper }).result;
    await act(() => r.current.mutateAsync("u1"));
    expect([stale(QUEUE), stale(TODAY)]).toEqual([true, true]);
  });
  test("any other refusal changes nothing and reads nothing", async () => {
    dismissWrite.mockResolvedValue({ status: 404, error: { error: { code: "not_found" } } });
    const { result } = renderHook(() => useUnknownItemDismiss("t1"), { wrapper });
    await act(() => result.current.mutateAsync("u1"));
    expect([stale(QUEUE), stale(TODAY)]).toEqual([false, false]);
  });
});

describe("keyed retries survive the screen closing", () => {
  test("a reopen retried after a 503 reuses its key, even from a new screen", async () => {
    reopenWrite
      .mockResolvedValueOnce({ status: 503, error: { error: { code: "unavailable" } } })
      .mockResolvedValueOnce({ status: 201, data: { id: "u9", resolution_status: "pending" } })
      .mockResolvedValueOnce({ status: 201, data: { id: "u10", resolution_status: "pending" } });
    const first = renderHook(() => useUnknownItemReopen("t1"), { wrapper });
    await act(() => first.result.current.mutateAsync("u1"));
    first.unmount();
    const second = renderHook(() => useUnknownItemReopen("t1"), { wrapper });
    await act(() => second.result.current.mutateAsync("u1"));
    const keys = reopenWrite.mock.calls.map((c) => c[1]);
    expect(keys[1]).toBe(keys[0]);
    // The 201 settled it: the next reopen of the same item is a new attempt with a new key.
    await act(() => second.result.current.mutateAsync("u1"));
    expect(reopenWrite.mock.calls[2]?.[1]).not.toBe(keys[0]);
  });
  test("a bulk dismiss retried after a 503 reuses its key from a new screen", async () => {
    bulkWrite
      .mockResolvedValueOnce({ status: 503, error: { error: { code: "unavailable" } } })
      .mockResolvedValueOnce({ status: 200, data: { outcomes: [] } });
    const first = renderHook(() => useUnknownItemBulkDismiss("t1"), { wrapper });
    await act(() => first.result.current.mutateAsync(["b", "a"]));
    first.unmount();
    const second = renderHook(() => useUnknownItemBulkDismiss("t1"), { wrapper });
    await act(() => second.result.current.mutateAsync(["a", "b"]));
    expect(bulkWrite.mock.calls[1]?.[1]).toBe(bulkWrite.mock.calls[0]?.[1]);
  });
  test("an older attempt that settles does not drop a newer attempt's key", async () => {
    let answerFirst: (v: unknown) => void = () => {};
    bulkWrite
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            answerFirst = r;
          }),
      )
      .mockResolvedValueOnce({ status: 503, error: { error: { code: "unavailable" } } })
      .mockResolvedValueOnce({ status: 200, data: { outcomes: [] } });
    const { result } = renderHook(
      () => [useUnknownItemBulkDismiss("t1"), useUnknownItemBulkDismiss("t1")] as const,
      { wrapper },
    );
    const older = result.current[0].mutateAsync(["a"]);
    await act(() => result.current[1].mutateAsync(["b"]));
    answerFirst({ status: 200, data: { outcomes: [] } });
    await act(() => older);
    await act(() => result.current[1].mutateAsync(["b"]));
    expect(bulkWrite.mock.calls[2]?.[1]).toBe(bulkWrite.mock.calls[1]?.[1]);
  });
  test("a refusal leaves the item cache as it was", async () => {
    dismissWrite.mockResolvedValue({ status: 404, error: { error: { code: "not_found" } } });
    const { result } = renderHook(() => useUnknownItemDismiss("t1"), { wrapper });
    await act(() => result.current.mutateAsync("u1"));
    expect(qc.getQueryData(ITEM)).toEqual({ x: 1 });
  });
});
