import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import SalesPageContent from "@/next/pages/SalesPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1729 the Sales workspace shell: the role gate, the default view (D7), and the Manager Ask slot (D3,
 * AC3). The three views are stubbed here; they have their own reads and are covered by the e2e spec.
 */
let role = "owner";
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: null, role }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/next/sales/ByDay", () => ({ ByDay: () => <div data-testid="view-day" /> }));
vi.mock("@/next/sales/ByStore", () => ({ ByStore: () => <div data-testid="view-stores" /> }));
vi.mock("@/next/sales/Receipts", () => ({ Receipts: () => <div data-testid="view-receipts" /> }));

const tenant: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};
const one: ScopeInfo = {
  storeId: "s1",
  storeName: "Nasr City",
  kind: "store",
  limited: false,
  accessCount: null,
};

function adapterOf(scope: ScopeInfo, salesAsk: ReactNode): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope,
    allowedPaths: new Set(["/offers", "/shift-closes"]),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk,
  };
}

function mount(path: string, scope: ScopeInfo, ask: ReactNode = null) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{ adapter: adapterOf(scope, ask), workspaces: [], pickScope: async () => true }}
        >
          <Routes>
            <Route path="/next/sales/:view?" element={<SalesPageContent />} />
          </Routes>
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  role = "owner";
});
afterEach(cleanup);

describe("Sales workspace shell", () => {
  test.each(["owner", "tenant_admin", "store_manager"])("%s reads the workspace", (r) => {
    role = r;
    mount("/next/sales", tenant);
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.getByTestId("view-day")).toBeTruthy();
  });

  test.each(["store_staff", "platform_admin", "cashier"])(
    "%s gets the no-access state, no view",
    (r) => {
      role = r;
      mount("/next/sales", tenant);
      expect(screen.queryByTestId("view-day")).toBeNull();
      expect(screen.queryByTestId("view-receipts")).toBeNull();
    },
  );

  test("D7: Receipts opens for one store, By day for many; the URL wins", () => {
    mount("/next/sales", one);
    expect(screen.getByTestId("view-receipts")).toBeTruthy();
    cleanup();
    mount("/next/sales", tenant);
    expect(screen.getByTestId("view-day")).toBeTruthy();
    cleanup();
    mount("/next/sales/stores", one);
    expect(screen.getByTestId("view-stores")).toBeTruthy();
  });

  test("AC3: the Ask card shows on By day and By store only", () => {
    const ask = <p data-testid="ask">Ask</p>;
    mount("/next/sales/day", tenant, ask);
    expect(screen.getByTestId("ask")).toBeTruthy();
    cleanup();
    mount("/next/sales/stores", tenant, ask);
    expect(screen.getByTestId("ask")).toBeTruthy();
    cleanup();
    mount("/next/sales/receipts", tenant, ask);
    expect(screen.queryByTestId("ask")).toBeNull();
  });

  test("RTV-56: the shift Ask sits with the sales Ask on By day only", () => {
    const shift = <p data-testid="shift-ask">Shifts</p>;
    const both = (path: string) =>
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter initialEntries={[path]}>
            <ShellProvider
              value={{
                adapter: { ...adapterOf(tenant, null), shiftAsk: shift },
                workspaces: [],
                pickScope: async () => true,
              }}
            >
              <Routes>
                <Route path="/next/sales/:view?" element={<SalesPageContent />} />
              </Routes>
            </ShellProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
    both("/next/sales/day");
    expect(screen.getByTestId("shift-ask")).toBeTruthy();
    cleanup();
    both("/next/sales/stores");
    expect(screen.queryByTestId("shift-ask")).toBeNull();
  });

  test("AC3: an empty slot leaves no card and no two-column grid", () => {
    const { container } = mount("/next/sales/day", tenant, null);
    expect(container.querySelector(".d-sales-ask")).toBeNull();
  });

  test("By store names the whole scope, not the active store; the other views name the active store", () => {
    mount("/next/sales/stores", one);
    expect(screen.queryByText("Nasr City")).toBeNull();
    expect(document.body.textContent).toMatch(/كل المتاجر|All stores/);
    cleanup();
    mount("/next/sales/receipts", one);
    expect(screen.getByText("Nasr City")).toBeTruthy();
  });

  test("the classic links follow the allowed paths", () => {
    mount("/next/sales/day", tenant);
    expect(document.querySelector('a[href="/shift-closes"]')).toBeTruthy();
    expect(document.querySelector('a[href="/vouchers"]')).toBeNull();
    // RT-1763: Offers is a VNext tab now; its classic link leaves the row.
    expect(document.querySelector('a[href="/offers"]')).toBeNull();
    expect(document.querySelector('a[href="/next/sales/offers"]')).toBeTruthy();
  });
});
