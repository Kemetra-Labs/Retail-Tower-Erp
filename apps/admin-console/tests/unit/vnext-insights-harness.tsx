import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import InsightsPage from "@/next/pages/InsightsPage";
import type { ScopeInfo, ScopeStoreRow, VNextAdapter } from "@/next/types";
import { navigatorNav } from "@/shell/nav-model";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";

/** RT-1781 shared mount for the Insights page tests: the shell adapter with a role's real nav paths. */
export const TENANT: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};
export const CAIRO_SCOPE = (storeId: string): ScopeInfo => ({
  storeId,
  storeName: "Cairo",
  kind: "store",
  limited: false,
  accessCount: null,
});

/** The paths the shell offers a role (NextArea builds `allowedPaths` the same way). */
export function pathsFor(role: string, storeAccess: "all" | "specific" = "all"): Set<string> {
  return new Set(navigatorNav(role, { storeAccess }).flatMap((g) => g.entries.map((e) => e.to)));
}

function adapterOf(
  scope: ScopeInfo,
  allowedPaths: ReadonlySet<string>,
  salesAsk: React.ReactNode,
  stores: readonly ScopeStoreRow[],
): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope,
    allowedPaths,
    destinations: [],
    useStores: () => ({ rows: stores, state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk,
  };
}

function Where(): React.JSX.Element {
  const l = useLocation();
  return <output data-testid="where">{`${l.pathname}${l.search}`}</output>;
}

export function mountInsights(
  path: string,
  allowed: ReadonlySet<string>,
  scope = TENANT,
  client = createQueryClient(),
  ask: React.ReactNode = null,
  stores: readonly ScopeStoreRow[] = [],
) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <ShellProvider
          value={{
            adapter: adapterOf(scope, allowed, ask, stores),
            workspaces: [],
            pickScope: async () => true,
          }}
        >
          <Routes>
            <Route path="/next/insights/:view?" element={<InsightsPage />} />
          </Routes>
          <Where />
        </ShellProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
