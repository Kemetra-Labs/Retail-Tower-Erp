import { getLocale } from "@/i18n";
import { createQueryClient } from "@/lib/query";
import { booksCopyFor } from "@/next/books/copy";
import { ShellProvider } from "@/next/frame/context";
import BooksPage from "@/next/pages/BooksPage";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1785 (Books B1) the Books workspace shell: the role gates (each view by its classic screen's
 * gate), the default view, the classic links, the store filter and the record page route. The three
 * views are stubbed; their reads are covered by vnext-books-states and the e2e spec.
 */
let role = "owner";
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId: null, role }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/next/books/Sync", () => ({ Sync: () => <div data-testid="view-sync" /> }));
vi.mock("@/next/books/Repair", () => ({ Repair: () => <div data-testid="view-repair" /> }));
vi.mock("@/next/books/Links", () => ({ Links: () => <div data-testid="view-links" /> }));
vi.mock("@/next/books/Reconcile", () => ({
  Reconcile: () => <div data-testid="view-reconcile" />,
  RunResults: ({ runId }: { runId: string }) => <div data-testid="run">{runId}</div>,
}));
vi.mock("@/next/books/Refused", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/next/books/Refused")>()),
  Refused: () => <div data-testid="view-refused" />,
  RefusedBody: ({ quarantineRef }: { quarantineRef: string }) => (
    <div data-testid="record">{quarantineRef}</div>
  ),
}));

const c = () => booksCopyFor(getLocale());

const tenant: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};
const one: ScopeInfo = {
  storeId: "0190f000-0000-7000-8000-0000000007a1",
  storeName: "Nasr City",
  kind: "store",
  limited: false,
  accessCount: null,
};

function adapterOf(scope: ScopeInfo, allowed: string[]): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope,
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

function mount(path: string, scope: ScopeInfo = tenant, allowed: string[] = []) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{
            adapter: adapterOf(scope, allowed),
            workspaces: [],
            pickScope: async () => true,
          }}
        >
          <Routes>
            <Route path="/next/books/:view?/:item?" element={<BooksPage />} />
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

describe("Books workspace shell", () => {
  test.each(["owner", "tenant_admin"])("%s reads every view; Sync is the default", (r) => {
    role = r;
    mount("/next/books");
    expect(screen.getByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.getByTestId("view-sync")).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: c().views });
    expect(tabs.querySelectorAll("a[href^='/next/books/']").length).toBe(5);
  });

  test.each(["store_manager", "store_staff", "cashier", "platform_admin"])(
    "%s gets the no-access state and no view",
    (r) => {
      role = r;
      mount("/next/books/repair");
      expect(screen.queryByTestId("view-repair")).toBeNull();
      expect(screen.getByText(c().noAccessTitle)).toBeTruthy();
    },
  );

  test("an unknown view opens Sync", () => {
    mount("/next/books/ledger");
    expect(screen.getByTestId("view-sync")).toBeTruthy();
  });

  test("each tab opens its view", () => {
    mount("/next/books/repair");
    expect(screen.getByTestId("view-repair")).toBeTruthy();
    cleanup();
    mount("/next/books/refused");
    expect(screen.getByTestId("view-refused")).toBeTruthy();
  });

  test("Links and Reconcile open their views (RT-1787); both are tenant-wide, with no store filter", () => {
    for (const v of ["links", "reconcile"]) {
      mount(`/next/books/${v}`);
      expect(screen.getByTestId(`view-${v}`)).toBeTruthy();
      expect(screen.queryByLabelText(c().store)).toBeNull();
      cleanup();
    }
  });

  test.each(["store_manager", "cashier"])("%s gets no Links or Reconcile", (r) => {
    role = r;
    mount("/next/books/links");
    expect(screen.queryByTestId("view-links")).toBeNull();
    cleanup();
    mount("/next/books/reconcile/0190f000-0000-7000-8000-0000000000d1");
    expect(screen.queryByTestId("run")).toBeNull();
  });

  test("a deeper Links path is not available", () => {
    mount("/next/books/links/anything");
    expect(screen.queryByTestId("view-links")).toBeNull();
    expect(screen.getByText(c().notAvailable)).toBeTruthy();
  });

  test("/reconcile/<runId> is the run's results page", () => {
    mount("/next/books/reconcile/0190f000-0000-7000-8000-0000000000d1");
    expect(screen.getByTestId("run").textContent).toBe("0190f000-0000-7000-8000-0000000000d1");
    expect(screen.queryByTestId("view-reconcile")).toBeNull();
  });

  test("the classic links follow the allowed paths", () => {
    mount("/next/books/sync", tenant, ["/erp-connection", "/product-reconciliation"]);
    // RT-1750: the classic mappings screen is retired (it is Books › Links), so no link to it.
    expect(document.querySelector('a[href="/erp-connection/mappings"]')).toBeNull();
    expect(document.querySelector('a[href="/product-reconciliation"]')).toBeTruthy();
    expect(document.querySelector('a[href="/books-cutover"]')).toBeNull();
  });

  test("the store filter shows for all stores and hides when the shell fixes one store", () => {
    mount("/next/books/repair");
    expect(screen.getByLabelText(c().store)).toBeTruthy();
    cleanup();
    mount("/next/books/repair", one);
    expect(screen.queryByLabelText(c().store)).toBeNull();
  });

  test("the state filter is offered on Refused only", () => {
    mount("/next/books/refused");
    expect(screen.getByLabelText(c().stateFilter)).toBeTruthy();
    cleanup();
    mount("/next/books/repair");
    expect(screen.queryByLabelText(c().stateFilter)).toBeNull();
  });

  test("/refused/<ref> is the record page; another deep path is not available", () => {
    mount("/next/books/refused/0190f000-0000-7000-8000-0000000009a1");
    expect(screen.getByTestId("record").textContent).toBe("0190f000-0000-7000-8000-0000000009a1");
    expect(screen.queryByTestId("view-refused")).toBeNull();
    cleanup();
    mount("/next/books/repair/0190f000-0000-7000-8000-0000000009a1");
    expect(screen.queryByTestId("view-repair")).toBeNull();
    expect(screen.getByText(c().notAvailable)).toBeTruthy();
  });
});
