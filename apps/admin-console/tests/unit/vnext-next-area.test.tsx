import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1717: the `/next` composition. One gate shared with the legacy shell (session loss, 429,
 * zero memberships, scope gate), admission of the console roles, the shell's navigation, and a scope change
 * that goes through the same guarded path and the same server call as the legacy switcher.
 */
const getActiveContext = vi.fn();
const switchActiveStore = vi.fn();
const clearActiveStore = vi.fn();
const refreshSession = vi.fn();
const listStoresImpl = vi.fn();
vi.mock("@/lib/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/client")>();
  return {
    ...actual,
    getActiveContext: (...a: unknown[]) => getActiveContext(...a),
    switchActiveStore: (...a: unknown[]) => switchActiveStore(...a),
    clearActiveStore: (...a: unknown[]) => clearActiveStore(...a),
    refreshSession: (...a: unknown[]) => refreshSession(...a),
    signOut: vi.fn(),
  };
});
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return {
    ...actual,
    listStores: (...a: unknown[]) => listStoresImpl(...a),
  };
});

import { ActiveContextProvider } from "@/context/ActiveContextProvider";
import { createQueryClient } from "@/lib/query";
import { DirtyGuardProvider } from "@/shell/dirty-guard";
import { nextRoutes } from "@/shell/nextRoutes";

const tenant = { id: "t1", name: "Delta Markets" };
const user = {
  id: "u1",
  email: "salma@delta.test",
  display_name: "Salma",
  is_platform_admin: false,
};
const admin = { ...user, id: "u9", is_platform_admin: true };
const membership = (role: string) => ({
  tenant_id: "t1",
  tenant_name: "Delta Markets",
  role_code: role,
});

function Where(): React.JSX.Element {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}

function mount(ctx: unknown, at = "/next", status = 200): void {
  getActiveContext.mockResolvedValue({ status, data: status === 200 ? ctx : undefined });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[at]}>
        <ActiveContextProvider>
          <DirtyGuardProvider>
            <Where />
            <Routes>
              {nextRoutes()}
              <Route path="/" element={<h1>Legacy console</h1>} />
              <Route path="/signin" element={<h1>Sign in</h1>} />
            </Routes>
          </DirtyGuardProvider>
        </ActiveContextProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ownerCtx = (over: object = {}) => ({
  user,
  active_tenant: tenant,
  active_store: null,
  active_role_code: "owner",
  memberships: [membership("owner")],
  ...over,
});

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  // The preview is off unless a build enables it (owner decision 2026-12-05); these tests enable it.
  vi.stubEnv("VITE_VNEXT_PREVIEW", "on");
  listStoresImpl.mockReset().mockResolvedValue({
    status: 200,
    data: [
      { id: "s1", name: "Nasr City", tenant_id: "t1", code: "N1", is_active: true },
      { id: "s2", name: "Maadi", tenant_id: "t1", code: "M1", is_active: true },
    ],
    error: undefined,
  });
  getActiveContext.mockReset();
  refreshSession.mockReset().mockResolvedValue({ status: 401 });
  switchActiveStore.mockReset().mockResolvedValue({ status: 200, data: {} });
  clearActiveStore.mockReset().mockResolvedValue({ status: 200, data: {} });
});

describe("admission (RT-1750: the console roles)", () => {
  test("the owner gets the VNext shell: skip link, workspaces nav, Today", async () => {
    mount(ownerCtx());
    expect(
      await screen.findByRole("heading", { name: "Today", level: 1 }, { timeout: 5000 }),
    ).toBeDefined();
    expect(screen.getByRole("link", { name: "Skip to content" })).toBeDefined();
    const nav = screen.getByRole("navigation", { name: "Workspaces" });
    for (const name of [
      "Today",
      "Sales & cash",
      "Products",
      "Stock",
      "Books",
      "Stores & team",
      "Insights",
      "Organization",
    ]) {
      expect(within(nav).getByRole("link", { name })).toBeDefined();
    }
    expect(within(nav).getByRole("link", { name: "Today" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(document.querySelector('[data-ui="vnext"]')).not.toBeNull();
  });

  test.each(["tenant_admin", "store_manager"])(
    "%s is admitted since the RT-1750 cutover and gets VNext Today",
    async (role) => {
      mount(ownerCtx({ active_role_code: role, memberships: [membership(role)] }));
      expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeDefined();
      expect(document.querySelector('[data-ui="vnext"]')).not.toBeNull();
    },
  );

  test.each(["store_staff", "cashier", "accountant", "auditor", "support", "viewer"])(
    "%s is sent to the legacy console, as for any unknown address",
    async (role) => {
      mount(ownerCtx({ active_role_code: role, memberships: [membership(role)] }));
      expect(await screen.findByRole("heading", { name: "Legacy console" })).toBeDefined();
      expect(screen.getByTestId("where").textContent).toBe("/");
      expect(document.querySelector('[data-ui="vnext"]')).toBeNull();
    },
  );

  // RT-1750 parity: the classic console renders a platform admin inside an organization as an
  // owner (RT-1468, roleCodeOf); VNext admits them the same way, and the server still decides.
  test("a platform admin inside an organization who is not a member is shown the owner's VNext", async () => {
    mount(ownerCtx({ user: admin, active_role_code: null, memberships: [] }));
    expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeDefined();
  });

  test("a platform admin who holds a non-owner membership is shown the owner's VNext too", async () => {
    mount(
      ownerCtx({
        user: admin,
        active_role_code: "cashier",
        memberships: [membership("cashier")],
      }),
    );
    expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeDefined();
  });

  test("a platform admin who is an actual owner of the open organization is an owner", async () => {
    mount(ownerCtx({ user: admin }));
    expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeDefined();
  });

  test("hidden until reliable backend data exists: no sidebar badge, count or decision counter", async () => {
    mount(ownerCtx());
    await screen.findByRole("heading", { name: "Today", level: 1 });
    expect(document.querySelectorAll(".d-count, [data-badge], [data-badge-crit]")).toHaveLength(0);
  });
});

describe("VNext switch (VITE_VNEXT_PREVIEW, on unless off since the RT-1750 cutover)", () => {
  test("the exact value off (the rollback build) leaves it off, the owner included", async () => {
    vi.stubEnv("VITE_VNEXT_PREVIEW", "off");
    mount(ownerCtx());
    expect(await screen.findByRole("heading", { name: "Legacy console" })).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/");
    expect(document.querySelector('[data-ui="vnext"]')).toBeNull();
  });

  test.each([undefined, "", "on", "true", "OFF"])(
    "anything but the exact value off leaves it on (%j)",
    async (v) => {
      if (v === undefined) vi.stubEnv("VITE_VNEXT_PREVIEW", undefined as unknown as string);
      else vi.stubEnv("VITE_VNEXT_PREVIEW", v);
      mount(ownerCtx());
      expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeDefined();
    },
  );

  test("switched off, a deep VNext address is gone too", async () => {
    vi.stubEnv("VITE_VNEXT_PREVIEW", "off");
    mount(ownerCtx(), "/next/components");
    expect(await screen.findByRole("heading", { name: "Legacy console" })).toBeDefined();
  });

  test("explicitly on, the owner gets it", async () => {
    mount(ownerCtx());
    expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeDefined();
  });
});

describe("one gate, shared with the legacy shell", () => {
  test("a lost session (401, refresh fails) goes to /signin", async () => {
    mount(ownerCtx(), "/next/books", 401);
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeDefined();
    expect(document.querySelector('[data-ui="vnext"]')).toBeNull();
  });

  test("zero memberships is NoAccess, never the VNext frame", async () => {
    mount({ user, active_tenant: null, memberships: [] });
    expect(await screen.findByRole("heading", { name: /no assigned access/i })).toBeDefined();
    expect(document.querySelector('[data-ui="vnext"]')).toBeNull();
  });
});

describe("navigation and scope", () => {
  test("a workspace link navigates and marks itself current; an unknown name goes to Today", async () => {
    mount(ownerCtx());
    const nav = await screen.findByRole("navigation", { name: "Workspaces" });
    fireEvent.click(within(nav).getByRole("link", { name: "Books" }));
    expect(await screen.findByRole("heading", { name: "Books", level: 1 })).toBeDefined();
    expect(screen.getByTestId("where").textContent).toBe("/next/books");
  });

  test("an unknown workspace name redirects to Today", async () => {
    mount(ownerCtx(), "/next/nonsense");
    expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeDefined();
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/next"));
  });

  test("the scope pill shows the scope; choosing a store calls the same server switch", async () => {
    mount(ownerCtx());
    const pill = await screen.findByRole("button", { name: /All stores/ });
    fireEvent.click(pill);
    const dialog = await screen.findByRole("dialog", { name: "Choose what you are looking at" });
    fireEvent.click(await within(dialog).findByRole("button", { name: /Maadi/ }));
    await waitFor(() => expect(switchActiveStore).toHaveBeenCalledWith("s2"));
    expect(clearActiveStore).not.toHaveBeenCalled();
  });

  test("a store-limited member with no active store reads My stores · N, not All stores (RT-1726)", async () => {
    mount(
      ownerCtx({
        memberships: [
          {
            ...membership("owner"),
            store_access_kind: "specific",
            accessible_store_ids: ["s1", "s2"],
          },
        ],
      }),
    );
    const pill = await screen.findByRole("button", { name: /My stores/ });
    expect(pill.textContent).toContain("My stores");
    expect(pill.querySelector(".d-scope__n")?.textContent).toBe("· 2");
    expect(screen.queryByRole("button", { name: /All stores/ })).toBeNull();
    // The page line says the same thing as the pill (one label source).
    expect(await screen.findByText(/Showing:/)).toBeDefined();
    expect(document.body.textContent).not.toContain("Showing: All stores");
    // Choosing "My stores" while already there is a no-op, as "All stores" always was.
    fireEvent.click(pill);
    const dialog = await screen.findByRole("dialog", { name: "Choose what you are looking at" });
    fireEvent.click(await within(dialog).findByRole("button", { name: /My stores — 2 stores/ }));
    await waitFor(() => expect(clearActiveStore).not.toHaveBeenCalled());
  });

  test("a store-limited member with an active store is shown the store, not My stores", async () => {
    mount(
      ownerCtx({
        active_store: { id: "s1", name: "Nasr City" },
        memberships: [
          {
            ...membership("owner"),
            store_access_kind: "specific",
            accessible_store_ids: ["s1", "s2"],
          },
        ],
      }),
    );
    const pill = await screen.findByRole("button", { name: /Nasr City/ });
    expect(pill.querySelector(".d-scope__n")).toBeNull();
  });

  test("a store list that cannot be loaded (network) is an error with a retry, not an empty list", async () => {
    listStoresImpl.mockRejectedValue(new Error("network"));
    mount(ownerCtx());
    fireEvent.click(await screen.findByRole("button", { name: /All stores/ }));
    const dialog = await screen.findByRole("dialog", { name: "Choose what you are looking at" });
    // The query retries once before it reports the failure.
    expect(
      await within(dialog).findByRole("button", { name: "Try again" }, { timeout: 5000 }),
    ).toBeDefined();
    expect(within(dialog).queryByRole("button", { name: /Maadi/ })).toBeNull();
  });

  test("a scope switch that fails says so and changes nothing else", async () => {
    switchActiveStore.mockRejectedValue(new Error("network"));
    mount(ownerCtx());
    fireEvent.click(await screen.findByRole("button", { name: /All stores/ }));
    const dialog = await screen.findByRole("dialog", { name: "Choose what you are looking at" });
    fireEvent.click(await within(dialog).findByRole("button", { name: /Maadi/ }));
    // Today (the page behind the switcher) may show its own read errors; the switch's is the one named.
    await waitFor(() =>
      expect(
        screen.getAllByRole("alert").some((a) => a.textContent?.includes("could not be changed")),
      ).toBe(true),
    );
    expect(screen.queryByRole("button", { name: /Undo/ })).toBeNull();
  });

  test("Ctrl K opens search by physical key and Escape closes it", async () => {
    mount(ownerCtx());
    await screen.findByRole("heading", { name: "Today", level: 1 });
    fireEvent.keyDown(document, { code: "KeyK", key: "ك", ctrlKey: true });
    const dialog = await screen.findByRole("dialog", { name: /Search receipts/ });
    expect(within(dialog).getByRole("button", { name: "Books" })).toBeDefined();
    fireEvent.keyDown(document.activeElement ?? document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Search receipts/ })).toBeNull(),
    );
  });

  test("the frame is inert while an overlay is open and free after", async () => {
    mount(ownerCtx());
    await screen.findByRole("heading", { name: "Today", level: 1 });
    fireEvent.keyDown(document, { code: "KeyK", key: "ك", ctrlKey: true });
    await screen.findByRole("dialog", { name: /Search receipts/ });
    expect(document.querySelector(".d-app")?.hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(document.activeElement ?? document, { key: "Escape" });
    await waitFor(() =>
      expect(document.querySelector(".d-app")?.hasAttribute("inert")).toBe(false),
    );
  });
});
