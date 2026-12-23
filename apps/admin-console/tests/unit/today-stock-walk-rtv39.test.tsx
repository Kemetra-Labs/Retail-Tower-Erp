import { useRunoutFound } from "@/attention/todayPanels";
import { type OverviewSession, useStockPanel } from "@/attention/useOverviewPanels";
import { createQueryClient } from "@/lib/query";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

/** RTV-39: what Today asks the server for, and what its store walk proves about ERPNext warehouses. */
const listStores = vi.fn();
vi.mock("@/lib/stock-discrepancy-queries", () => ({
  listErpnextNegativeOnHandStores: (...a: unknown[]) => listStores(...a),
}));
const listReorder = vi.fn();
vi.mock("@/lib/reorder-suggestions-queries", () => ({
  consoleListReorderSuggestions: (...a: unknown[]) => listReorder(...a),
}));

const A = "0190f000-0000-7000-8000-00000000000a";
const B = "0190f000-0000-7000-8000-00000000000b";
const session = (activeStoreId: string | null) =>
  ({ tenantId: "t1", activeStoreId, role: "owner" }) as unknown as OverviewSession;
const store = (storeId: string, status: string) => ({
  storeId,
  storeName: storeId,
  negativeItemCount: 0,
  snapshot: { status },
});
const page = (items: unknown[], nextCursor: string | null) =>
  Promise.resolve({ status: 200, data: { items, nextCursor } });
/** One query client for the whole render, so a re-render does not read again. */
function wrapper() {
  const client = createQueryClient();
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

async function walk(activeStoreId: string | null) {
  const s = session(activeStoreId);
  const { result } = renderHook(() => useStockPanel(s, true), { wrapper: wrapper() });
  await waitFor(() => expect(result.current.status).not.toBe("loading"));
  if (result.current.status !== "ready") throw new Error(result.current.status);
  return result.current.data;
}

beforeEach(() => {
  listStores.mockReset();
  listReorder.mockReset();
});

describe("no ERPNext warehouse", () => {
  const first = (second: () => unknown) =>
    listStores.mockImplementation((q: { cursor?: string }) =>
      q.cursor ? second() : page([store(A, "no_warehouse_mapping")], "p2"),
    );

  test.each([null, A])(
    "a mapped store on a later page disproves it (active %s)",
    async (active) => {
      first(() => page([store(B, "fresh")], null));
      const d = await walk(active);
      expect(d.noneMapped).toBe(false);
      expect(d.stores.map((s) => s.storeId)).toEqual(active ? [A] : [A, B]);
    },
  );

  test.each([null, A])("every store read and none mapped proves it (active %s)", async (active) => {
    first(() => page([store(B, "no_warehouse_mapping")], null));
    expect((await walk(active)).noneMapped).toBe(true);
  });

  test.each([null, A])("the page cap proves nothing (active %s)", async (active) => {
    first(() => page([store(B, "no_warehouse_mapping")], "more"));
    expect((await walk(active)).noneMapped).toBe(false);
  });

  test("a later page that fails keeps the active store's row, and proves nothing", async () => {
    first(() => Promise.resolve({ status: 500, error: {} }));
    const d = await walk(A);
    expect(d.stores.map((s) => s.storeId)).toEqual([A]);
    expect(d.noneMapped).toBe(false);
  });
});

test.each([
  [null, { target_cover_days: 7, limit: 100 }],
  [A, { target_cover_days: 7, limit: 100, store_id: A }],
])("Today asks for one page at 7 days, in scope (active %s)", async (active, query) => {
  listReorder.mockResolvedValue({ status: 200, data: { rows: [], nextCursor: "more" } });
  const s = session(active);
  const { result } = renderHook(() => useRunoutFound(s), { wrapper: wrapper() });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(listReorder.mock.calls).toEqual([[query]]);
});
