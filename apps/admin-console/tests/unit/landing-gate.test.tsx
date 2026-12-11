import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1726 (RT-1725 C3/C4/C6): the landing gate in the router. Since the RT-1750 cutover the shipped
 * LANDING_ROLES and PREVIEW_ROLES hold every role that opens Today, so `/` and `/alerts` send owner,
 * tenant_admin and store_manager to `/next`; a role `/next` does not admit stays legacy, even when
 * listed (injected here), and no path loops.
 */
const getActiveContext = vi.fn();
vi.mock("@/lib/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client")>();
  return {
    ...actual,
    getActiveContext: (...a: unknown[]) => getActiveContext(...a),
    refreshSession: vi.fn().mockResolvedValue({ status: 401 }),
    signOut: vi.fn(),
  };
});
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, listStores: vi.fn().mockResolvedValue({ status: 200, data: [] }) };
});

import { ActiveContextProvider, useActiveContextValue } from "@/context/ActiveContextProvider";
import { createQueryClient } from "@/lib/query";
import { LandingGate } from "@/shell/HomeRoute";
import { DirtyGuardProvider } from "@/shell/dirty-guard";
import { nextRoutes } from "@/shell/nextRoutes";

const tenant = { id: "t1", name: "Delta Markets" };
const user = {
  id: "u1",
  email: "salma@delta.test",
  display_name: "Salma",
  is_platform_admin: false,
};
const ctxOf = (role: string, over: object = {}) => ({
  user,
  active_tenant: tenant,
  active_store: null,
  active_role_code: role,
  memberships: [{ tenant_id: "t1", tenant_name: "Delta Markets", role_code: role }],
  ...over,
});

/** Present only once the active context has resolved, so a legacy assertion cannot pass on the first render. */
function Resolved(): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  return context ? <output data-testid="resolved" /> : null;
}

/** Waits for the context, then lets any redirect it triggers run, before a test asserts the route. */
async function settled(): Promise<void> {
  await screen.findByTestId("resolved");
  await act(async () => {});
}

function Where(): React.JSX.Element {
  const l = useLocation();
  return <output data-testid="where">{l.pathname}</output>;
}

function mount(
  ctx: unknown,
  at: string,
  landingRoles?: ReadonlySet<string>,
  state?: unknown,
): void {
  getActiveContext.mockResolvedValue({ status: 200, data: ctx });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[{ pathname: at, state }]}>
        <ActiveContextProvider>
          <DirtyGuardProvider>
            <Where />
            <Resolved />
            <Routes>
              {nextRoutes()}
              <Route
                path="/"
                element={
                  <LandingGate landingRoles={landingRoles}>
                    <h1>Legacy Overview</h1>
                  </LandingGate>
                }
              />
              <Route
                path="/alerts"
                element={
                  <LandingGate landingRoles={landingRoles}>
                    <h1>Legacy Alerts</h1>
                  </LandingGate>
                }
              />
              <Route path="/classic" element={<h1>Legacy Overview</h1>} />
              <Route path="/signin" element={<h1>Sign in</h1>} />
            </Routes>
          </DirtyGuardProvider>
        </ActiveContextProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ALL = new Set(["owner", "tenant_admin", "store_manager", "store_staff", "cashier"]);

beforeEach(() => {
  vi.stubEnv("VITE_VNEXT_PREVIEW", "on");
  getActiveContext.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("shipped cutover (RT-1750): every console role lands in VNext", () => {
  test.each([
    ["owner", "/"],
    ["owner", "/alerts"],
    ["tenant_admin", "/"],
    ["tenant_admin", "/alerts"],
    ["store_manager", "/"],
    ["store_manager", "/alerts"],
  ])("%s opening %s is sent to /next", async (role, at) => {
    mount(ctxOf(role), at);
    expect(
      await screen.findByRole("heading", { name: "Today", level: 1 }, { timeout: 5000 }),
    ).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/next");
  });

  test.each(["store_staff", "cashier"])(
    "%s, a role Today does not serve, keeps the classic / and nothing loops",
    async (role) => {
      mount(ctxOf(role), "/");
      await settled();
      expect(await screen.findByRole("heading", { name: "Legacy Overview" })).toBeDefined();
      expect(screen.getByTestId("where").textContent).toBe("/");
    },
  );
});

describe("a role the owner has listed", () => {
  test.each(["/", "/alerts"])("an admitted owner is sent from %s to /next", async (at) => {
    mount(ctxOf("owner"), at, ALL);
    expect(
      await screen.findByRole("heading", { name: "Today", level: 1 }, { timeout: 5000 }),
    ).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/next");
  });

  test.each(["store_staff", "cashier"])(
    "%s is listed but not admitted to /next, so / stays legacy and nothing loops",
    async (role) => {
      mount(ctxOf(role), "/", ALL);
      await settled();
      expect(await screen.findByRole("heading", { name: "Legacy Overview" })).toBeDefined();
      expect(screen.getByTestId("where").textContent).toBe("/");
    },
  );

  test("a platform admin who is not a member lands on /next as the owner classic showed (RT-1750)", async () => {
    mount(
      ctxOf("owner", {
        user: { ...user, is_platform_admin: true },
        active_role_code: null,
        memberships: [],
      }),
      "/",
      ALL,
    );
    expect(
      await screen.findByRole("heading", { name: "Today", level: 1 }, { timeout: 5000 }),
    ).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/next");
  });

  test("a preview-off build never redirects, whoever is listed", async () => {
    vi.stubEnv("VITE_VNEXT_PREVIEW", "off");
    mount(ctxOf("owner"), "/", ALL);
    await settled();
    expect(await screen.findByRole("heading", { name: "Legacy Overview" })).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/");
  });

  test("/classic always renders the legacy Overview, the way out of /next", async () => {
    mount(ctxOf("owner"), "/classic", ALL);
    await settled();
    expect(await screen.findByRole("heading", { name: "Legacy Overview" })).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/classic");
  });

  test("a redirect away from /next carries the marker, and / does not redirect again (I2)", async () => {
    mount(ctxOf("owner"), "/", ALL, { from: "next-denied" });
    await settled();
    expect(await screen.findByRole("heading", { name: "Legacy Overview" })).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/");
  });

  test("a person /next denies lands on / once, with the marker, and stays", async () => {
    mount(ctxOf("cashier"), "/next/books", ALL);
    await settled();
    expect(await screen.findByRole("heading", { name: "Legacy Overview" })).toBeDefined();
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/"));
  });
});
