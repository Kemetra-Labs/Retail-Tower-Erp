import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { ShellProvider } from "@/next/frame/context";
import SalesPage from "@/next/pages/SalesPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1762 (W8) Sales > Payers in VNext: the payer list with a category filter in the URL, and
 * "Create payer" in the side sheet. The Idempotency-Key belongs to the payer being created: a
 * retry of the same body after no answer or a 5xx reuses it, also after Back and the restored
 * draft; a changed body mints a new one. Owner and tenant_admin only. Data router, so Back is real.
 */

const S1 = "0190f000-0000-7000-8000-0000000007a1";
const S2 = "0190f000-0000-7000-8000-0000000007a2";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";
const KEY_SHAPE = /^[\x21-\x7E]{16,128}$/;

let role = "owner";
let access: "all" | "specific" = "all";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "me", is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: access }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const api = vi.hoisted(() => ({
  consoleListPayerAccounts: vi.fn(),
  consoleCreatePayerAccount: vi.fn(),
}));
vi.mock("@/lib/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/client")>()),
  ...api,
}));

let allowed = ["/payer-accounts", "/offers"];
const MINE = [
  { id: S1, name: "Maadi" },
  { id: S2, name: "Zamalek" },
];
function adapter(): VNextAdapter {
  return {
    userId: "me",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({ rows: MINE, state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{`${loc.pathname}${loc.search}`}</output>;
}

let client: ReturnType<typeof createQueryClient>;

function mount(path: string) {
  client = createQueryClient();
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <Where />
          </>
        ),
        children: [
          { path: "/next/sales/:view?/:item?", element: <SalesPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

const LIST = "/next/sales/payers";
const where = () => screen.getByTestId("where").textContent ?? "";

function payer(over: Record<string, unknown> = {}) {
  return {
    payerRef: "p1",
    category: "insurer",
    displayName: "MedCover Insurance",
    externalRef: "INS-99",
    status: "active",
    storeId: null,
    version: 0,
    ...over,
  };
}

const ok = <T,>(data: T, status = 200) => ({ status, data, headers: new Headers() });
const refused = (status: number, code: string) => ({
  status,
  headers: new Headers(),
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});
const created = () => ok(payer({ payerRef: "p2", displayName: "Acme Corp" }), 201);

const dialog = () => screen.getByRole("dialog", { name: "Create payer account" });
const submit = () =>
  within(dialog()).getByRole("button", { name: /^(Create payer|Send the same request again)$/ });

async function openCreate() {
  fireEvent.click(await screen.findByRole("button", { name: "Create payer" }, { timeout: 4000 }));
  return screen.findByRole("dialog", { name: "Create payer account" }, { timeout: 4000 });
}

function name(sheet: HTMLElement, value: string) {
  fireEvent.change(within(sheet).getByLabelText(/^Display name/), { target: { value } });
}

/** A first test under a loaded runner can take past the default second. */
const madeIt = () => screen.findByText("The payer was created.", {}, { timeout: 4000 });

const keys = () => api.consoleCreatePayerAccount.mock.calls.map((c) => c[1] as string);

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  setLocale("en");
  resetRateLimit();
  role = "owner";
  access = "all";
  allowed = ["/payer-accounts", "/offers"];
  for (const fn of Object.values(api)) fn.mockReset();
  api.consoleListPayerAccounts.mockResolvedValue(ok({ items: [payer()], nextCursor: null }));
  api.consoleCreatePayerAccount.mockResolvedValue(created());
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("the tenant's payers (RT-1762)", () => {
  test("lists each payer with category, scope, ERPNext link and status; the classic link goes", async () => {
    mount(LIST);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("MedCover Insurance")).toBeTruthy();
    expect(within(table).getByText("INS-99")).toBeTruthy();
    expect(within(table).getByText("Active")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Payers" }).getAttribute("aria-current")).toBe("page");
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).not.toContain("/payer-accounts");
  });

  test("the category filter asks the server and stays in the URL", async () => {
    mount(LIST);
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "corporate" } });
    await waitFor(() =>
      expect(api.consoleListPayerAccounts).toHaveBeenLastCalledWith(
        expect.objectContaining({ category: "corporate" }),
      ),
    );
    expect(where()).toBe(`${LIST}?category=corporate`);
  });

  test("a failed read shows the classic words and the request id", async () => {
    api.consoleListPayerAccounts.mockResolvedValue(refused(500, "internal"));
    mount(LIST);
    expect(await screen.findByText(REQUEST_ID)).toBeTruthy();
  });

  test.each(["store_manager", "cashier", "auditor"])(
    "a %s sees no Payers and nothing is read",
    async (r) => {
      role = r;
      mount(LIST);
      await screen.findByText(/.+/, { selector: "h1" });
      const hrefs = screen.queryAllByRole("link").map((a) => a.getAttribute("href"));
      expect(hrefs).not.toContain(LIST);
      expect(screen.queryByRole("button", { name: "Create payer" })).toBeNull();
      expect(api.consoleListPayerAccounts).not.toHaveBeenCalled();
    },
  );

  test("a tenant_admin without the classic screen in the nav sees no Payers", async () => {
    role = "tenant_admin";
    allowed = ["/offers"];
    mount(LIST);
    await screen.findByText(/.+/, { selector: "h1" });
    expect(screen.queryByRole("link", { name: "Payers" })).toBeNull();
    expect(
      screen.getByText("You do not have access to payer accounts for this tenant."),
    ).toBeTruthy();
    expect(api.consoleListPayerAccounts).not.toHaveBeenCalled();
  });

  test("a tenant_admin can create, as classic", async () => {
    role = "tenant_admin";
    mount(LIST);
    expect(await openCreate()).toBeTruthy();
  });

  test("a payer's own page is not part of v1", async () => {
    mount(`${LIST}/p1`);
    expect(await screen.findByText("Not found")).toBeTruthy();
    expect(api.consoleListPayerAccounts).not.toHaveBeenCalled();
  });
});

describe("create (RT-1762 W8)", () => {
  test("sends the classic body under a key; the list refreshes and a toast says so", async () => {
    const router = mount(LIST);
    const sheet = await openCreate();
    name(sheet, "  Acme Corp ");
    fireEvent.change(within(sheet).getByLabelText(/^Scope/), { target: { value: S2 } });
    fireEvent.click(submit());
    await madeIt();
    expect(api.consoleCreatePayerAccount).toHaveBeenCalledTimes(1);
    const [body, key] = api.consoleCreatePayerAccount.mock.calls[0];
    expect(body).toEqual({
      category: "credit_customer",
      displayName: "Acme Corp",
      externalRef: null,
      storeId: S2,
    });
    expect(key).toMatch(KEY_SHAPE);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(where()).toBe(LIST));
    await waitFor(() => expect(api.consoleListPayerAccounts).toHaveBeenCalledTimes(2));
    expect(router.state.location.pathname).toBe(LIST);
  });

  test("a double click sends one request", async () => {
    let answer: (v: unknown) => void = () => {};
    api.consoleCreatePayerAccount.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount(LIST);
    const sheet = await openCreate();
    name(sheet, "Acme Corp");
    fireEvent.click(submit());
    fireEvent.click(submit());
    await act(async () => {
      answer(created());
    });
    await madeIt();
    expect(api.consoleCreatePayerAccount).toHaveBeenCalledTimes(1);
  });

  test("the client guard sends nothing without a name", async () => {
    mount(LIST);
    await openCreate();
    fireEvent.click(submit());
    expect(await screen.findByText("Display name is required.")).toBeTruthy();
    expect(api.consoleCreatePayerAccount).not.toHaveBeenCalled();
  });

  test("a 5xx keeps the key for the same body, offers the same request again, and a changed body mints a new key", async () => {
    api.consoleCreatePayerAccount
      .mockResolvedValueOnce(refused(503, "unavailable"))
      .mockResolvedValueOnce(refused(503, "unavailable"));
    mount(LIST);
    const sheet = await openCreate();
    name(sheet, "Acme Corp");
    fireEvent.click(submit());
    await within(dialog()).findByRole("button", { name: "Send the same request again" });
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
    fireEvent.click(submit());
    await waitFor(() => expect(api.consoleCreatePayerAccount).toHaveBeenCalledTimes(2));
    await within(dialog()).findByRole("button", { name: "Send the same request again" });
    name(dialog(), "Acme Corporation");
    expect(within(dialog()).getByRole("button", { name: "Create payer" })).toBeTruthy();
    fireEvent.click(submit());
    await madeIt();
    const [k1, k2, k3] = keys();
    expect(k2).toBe(k1);
    expect(k3).not.toBe(k1);
  });

  test("a request whose answer was lost keeps its key, also after Back and the restored draft", async () => {
    api.consoleCreatePayerAccount.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const router = mount(LIST);
    const sheet = await openCreate();
    name(sheet, "Acme Corp");
    fireEvent.click(submit());
    await within(dialog()).findByRole("button", { name: "Send the same request again" });
    await act(async () => {
      await router.navigate(-1);
    });
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    const back = await within(dialog()).findByRole("button", {
      name: "Send the same request again",
    });
    expect((within(dialog()).getByLabelText(/^Display name/) as HTMLInputElement).value).toBe(
      "Acme Corp",
    );
    fireEvent.click(back);
    await madeIt();
    const [k1, k2] = keys();
    expect(k2).toBe(k1);
  });

  test("a key conflict (409) is terminal for that key: the next attempt mints a new one", async () => {
    api.consoleCreatePayerAccount.mockResolvedValueOnce(refused(409, "idempotency_key_conflict"));
    mount(LIST);
    const sheet = await openCreate();
    name(sheet, "Acme Corp");
    fireEvent.click(submit());
    expect(
      await screen.findByText("That payer could not be created. Please try again."),
    ).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Create payer" })).toBeTruthy();
    fireEvent.click(submit());
    await madeIt();
    const [k1, k2] = keys();
    expect(k2).not.toBe(k1);
  });

  test("a malformed-key refusal retries once under a new key", async () => {
    api.consoleCreatePayerAccount.mockResolvedValueOnce(refused(400, "idempotency_key_malformed"));
    mount(LIST);
    const sheet = await openCreate();
    name(sheet, "Acme Corp");
    fireEvent.click(submit());
    await madeIt();
    const [k1, k2] = keys();
    expect(keys()).toHaveLength(2);
    expect(k2).not.toBe(k1);
  });

  test("a refusal (403) shows the classic words and keeps the sheet", async () => {
    api.consoleCreatePayerAccount.mockResolvedValueOnce(refused(403, "forbidden"));
    mount(LIST);
    const sheet = await openCreate();
    name(sheet, "Acme Corp");
    fireEvent.click(submit());
    expect(
      await screen.findByText(
        "You do not have permission to create payer accounts for this tenant.",
      ),
    ).toBeTruthy();
    expect(dialog()).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Create payer" })).toBeTruthy();
  });

  test("the scope lists only the caller's stores", async () => {
    mount(LIST);
    const sheet = await openCreate();
    const scope = within(sheet).getByLabelText(/^Scope/) as HTMLSelectElement;
    expect([...scope.options].map((o) => o.textContent)).toEqual([
      "Whole tenant (all stores)",
      "Maadi",
      "Zamalek",
    ]);
  });
});
