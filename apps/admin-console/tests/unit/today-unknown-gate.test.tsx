import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

/** RT-1721 corrective: the unknown-items read is made only for the roles that may see the row. */
const listUnknownItems = vi.fn();
vi.mock("@/lib/unknown-items-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/unknown-items-queries")>()),
  listUnknownItems: (...a: unknown[]) => listUnknownItems(...a),
}));

import { useUnknownFound } from "@/attention/todayPanels";
import { createQueryClient } from "@/lib/query";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>
);
const session = (role: string) =>
  ({ tenantId: "t1", activeStoreId: null, role }) satisfies Parameters<typeof useUnknownFound>[0];

describe("useUnknownFound gate", () => {
  beforeEach(() => {
    listUnknownItems.mockReset();
    listUnknownItems.mockResolvedValue({ status: 200, data: { items: [], next_cursor: null } });
  });
  test.each(["cashier", "staff", "viewer"])("a %s role never makes the read", async (role) => {
    const { result } = renderHook(() => useUnknownFound(session(role)), { wrapper });
    await new Promise((r) => setTimeout(r, 30));
    expect(listUnknownItems).not.toHaveBeenCalled();
    expect(result.current.status).toBe("hidden");
  });
  test.each(["owner", "tenant_admin", "store_manager"])("a %s role reads once", async (role) => {
    renderHook(() => useUnknownFound(session(role)), { wrapper });
    await waitFor(() => expect(listUnknownItems).toHaveBeenCalledTimes(1));
  });
});
