import { copyFor } from "@/next/copy";
import { ScopeSwitcher } from "@/next/frame/ScopeSwitcher";
import { ShellProvider } from "@/next/frame/context";
import type { ScopeInfo, VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1726 (RT-1725 C5): the VNext scope pill for a store-limited member reads «My stores · N» (the
 * frozen design), the switcher's first row names the grant, and choosing it is `changeScope(null)` as
 * "All stores" always was.
 */
const mine = (n: number | null): ScopeInfo => ({
  storeId: null,
  storeName: null,
  kind: "mine",
  limited: true,
  accessCount: n,
});
const tenant: ScopeInfo = {
  storeId: null,
  storeName: null,
  kind: "tenant",
  limited: false,
  accessCount: null,
};

function mount(scope: ScopeInfo) {
  const changeScope = vi.fn().mockResolvedValue(true);
  const onChanged = vi.fn();
  const adapter: VNextAdapter = {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope,
    allowedPaths: new Set(),
    destinations: [],
    useStores: () => ({
      rows: [
        { id: "s1", name: "Nasr City" },
        { id: "s2", name: "Maadi" },
      ],
      state: "ready",
      retry: () => {},
    }),
    changeScope,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
  const root = document.createElement("div");
  document.body.append(root);
  render(
    <MemoryRouter>
      <OverlayRootProvider value={root}>
        <ShellProvider value={{ adapter, workspaces: [], pickScope: async () => true }}>
          <ScopeSwitcher onChanged={onChanged} onFailed={() => {}} />
        </ShellProvider>
      </OverlayRootProvider>
    </MemoryRouter>,
  );
  return { changeScope, onChanged, root };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const c = copyFor("en");

describe("scope pill", () => {
  test("a store-limited member reads My stores · N, and the count class is the frozen one", () => {
    mount(mine(2));
    const pill = screen.getByRole("button", { name: /My stores/ });
    expect(pill.textContent).toContain("My stores");
    expect(pill.querySelector(".d-scope__n")?.textContent).toBe("· 2");
    expect(pill.textContent).not.toContain("All stores");
  });

  test("My stores · 0 is shown for an empty grant, nothing for an unknown one", () => {
    mount(mine(0));
    expect(document.querySelector(".d-scope__n")?.textContent).toBe("· 0");
    cleanup();
    mount(mine(null));
    expect(document.querySelector(".d-scope__n")).toBeNull();
    expect(screen.getByRole("button", { name: /My stores/ })).toBeDefined();
  });

  test("an all-store member still reads All stores, with no count", () => {
    mount(tenant);
    expect(screen.getByRole("button", { name: /All stores/ }).textContent).toContain(c.allStores);
    expect(document.querySelector(".d-scope__n")).toBeNull();
  });

  test("the first row of the switcher is 'My stores — N stores' and picks the same call as All stores", async () => {
    const { changeScope, onChanged, root } = mount(mine(2));
    fireEvent.click(screen.getByRole("button", { name: /My stores/ }));
    const dialog = within(root);
    const row = await dialog.findByRole("button", { name: `${c.myStores} — ${c.storesCount(2)}` });
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(dialog.queryByRole("button", { name: "All stores" })).toBeNull();
    fireEvent.click(dialog.getByRole("button", { name: /Maadi/ }));
    await waitFor(() => expect(changeScope).toHaveBeenCalledWith("s2"));
    changeScope.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /My stores/ }));
    fireEvent.click(
      await within(root).findByRole("button", { name: `${c.myStores} — ${c.storesCount(2)}` }),
    );
    await waitFor(() => expect(changeScope).toHaveBeenCalledWith(null));
    // The change is announced with the scope's own name, not "All stores".
    await waitFor(() => expect(onChanged).toHaveBeenLastCalledWith(c.myStores, null, null));
  });
});
