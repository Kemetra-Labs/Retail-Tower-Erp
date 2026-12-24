import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { checkCreate, noticeOf } from "@/next/network/storeWriteLogic";
import NetworkPage from "@/next/pages/NetworkPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1796 (N3) the store writes of the Stores & team workspace: create (`?panel=store-new`), rename
 * (`?panel=store-edit`), the time-zone change behind the impact review (`?panel=store-timezone`) and
 * suspend/activate, on the classic store commands (`createStore`, `updateStore`, the zone preview).
 */

const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const S3 = "0190f000-0000-7000-8000-0000000000a3";

let role = "owner";
let tenant = "t1";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: tenant, name: "Nile Mart" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: tenant, role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
// RTV-20 B6: the store page's offline prices section has its own tests; here it reads "not available".
vi.mock("@/lib/pricing-offline-settings-queries", () => ({
  getStoreOfflineSettings: async () => ({ status: 404, data: undefined, error: undefined }),
}));

const listStores = vi.fn();
const readStore = vi.fn();
const createStore = vi.fn();
const updateStore = vi.fn();
const preview = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
  readStore: (...a: unknown[]) => readStore(...a),
  createStore: (...a: unknown[]) => createStore(...a),
  updateStore: (...a: unknown[]) => updateStore(...a),
  previewStoreTimezoneChange: (...a: unknown[]) => preview(...a),
}));

const ok = (data: unknown) => ({ status: 200, data, error: undefined });
const fail = (status: number, code = "x") => ({
  status,
  data: undefined,
  error: { error: { code, message: "x", request_id: "req-7" } },
});
const store = (id: string, name: string, code: string, extra: object = {}) => ({
  id,
  code,
  name,
  timezone: "Africa/Cairo",
  is_active: true,
  ...extra,
});
const ROSTER = [
  store(S1, "Downtown", "DT-01"),
  store(S2, "فرع المعادي", "MA-02", { timezone: "Asia/Riyadh" }),
  store(S3, "Airport", "AP-03", { is_active: false }),
];
let signOut = vi.fn();
function adapter(paths: string[] = ["/stores", "/operators", "/devices"]): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Nile Mart",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(paths),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut,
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

function mount(
  path = "/next/network",
  locale: "en" | "ar" = "en",
  paths: string[] = ["/stores", "/operators", "/devices"],
) {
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
          { path: "/next/network/:view?/:item?", element: <NetworkPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  setLocale(locale);
  const qc = createQueryClient();
  const shell = { adapter: adapter(paths), workspaces: [], pickScope: async () => true };
  const tree = () => (
    <QueryClientProvider client={qc}>
      <ShellProvider value={{ ...shell }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  /** Re-render after a context change (the mocked active context is read on render). */
  const rerender = () => view.rerender(tree());
  return Object.assign(router, { rerender });
}

const where = () => screen.getByTestId("where").textContent ?? "";

const zonePreview = (extra: object = {}) => ({
  store_id: S1,
  current_timezone: "Africa/Cairo",
  proposed_timezone: "Asia/Riyadh",
  no_op: false,
  now: "2026-12-11T10:00:00Z",
  utc_offset_minutes_current: 120,
  utc_offset_minutes_proposed: 180,
  business_date_current: "2026-12-11",
  business_date_proposed: "2026-12-11",
  business_date_changes_now: false,
  open_shift_count: 0,
  blockers: [],
  ...extra,
});

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  tenant = "t1";
  signOut = vi.fn();
  listStores.mockReset();
  listStores.mockResolvedValue(ok(ROSTER));
  readStore.mockReset();
  readStore.mockImplementation(async (id: string) => {
    const s = ROSTER.find((r) => r.id === id);
    return s ? ok(s) : fail(404);
  });
  createStore.mockReset();
  updateStore.mockReset();
  preview.mockReset();
  preview.mockResolvedValue(ok(zonePreview()));
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

const dialog = () => screen.getByRole("dialog");
/**
 * A linked sheet takes its own history entry once the page settles (RT-1744: replace, then push), so
 * it mounts again once; wait for that before using it.
 */
async function linkedSheet(path: string) {
  mount(path);
  await screen.findByRole("dialog");
  await act(() => new Promise((r) => setTimeout(r, 100)));
  return screen.findByRole("dialog");
}
const save = (name: string) => fireEvent.click(within(dialog()).getByRole("button", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(within(dialog()).getByLabelText(label, { exact: false }), {
    target: { value },
  });

describe("logic", () => {
  test("an unanswered create is known only from a roster read that holds the code", () => {
    const rows = { kind: "rows" as const, rows: ROSTER };
    expect(checkCreate(rows, " dt-01 ")).toEqual({ kind: "created", storeId: S1 });
    expect(checkCreate(rows, "NEW-9")).toEqual({ kind: "absent" });
    expect(checkCreate(undefined, "NEW-9")).toEqual({ kind: "unknown" });
    // A code on a store that was there before Save is a conflict, never this create.
    expect(checkCreate(rows, "DT-01", new Set([S1]))).toEqual({ kind: "taken" });
    // A new store with the code counts as this create only when what was sent matches it.
    const sent = { name: "Downtown", timezone: "Africa/Cairo" };
    const uptown = { ...sent, name: "Uptown" };
    expect(checkCreate(rows, "DT-01", new Set(), sent, [sent])).toEqual({
      kind: "created",
      storeId: S1,
    });
    expect(checkCreate(rows, "DT-01", new Set(), uptown, [uptown])).toEqual({
      kind: "other",
      storeId: S1,
    });
    expect(
      checkCreate(rows, "DT-01", new Set(), sent, [{ ...sent, timezone: "Asia/Riyadh" }]),
    ).toEqual({ kind: "other", storeId: S1 });
    // It must match what the form asks for now: a store made by an earlier send, since edited, is not.
    expect(checkCreate(rows, "DT-01", new Set(), uptown, [sent, uptown])).toEqual({
      kind: "other",
      storeId: S1,
    });
    // Any unanswered send may be the one that landed: a later one matching the form counts.
    expect(checkCreate(rows, "DT-01", new Set(), sent, [uptown, sent])).toEqual({
      kind: "created",
      storeId: S1,
    });
    // A roster without the zone says nothing about it.
    const bare = { kind: "rows" as const, rows: [{ id: S1, code: "DT-01", name: "Downtown" }] };
    const riyadh = { ...sent, timezone: "Asia/Riyadh" };
    expect(checkCreate(bare, "DT-01", new Set(), riyadh, [riyadh])).toEqual({
      kind: "created",
      storeId: S1,
    });
  });
  test("a 403 on an edit is the classic 'can't edit this store' words; a field error has no line", () => {
    const forbidden = {
      kind: "banner",
      messageKey: "errors.forbidden",
      requestId: "r",
      retryable: false,
    } as const;
    expect(noticeOf(forbidden, true)).toEqual({
      kind: "render",
      render: { kind: "banner", messageKey: "stores.errors.editDeniedBody", requestId: "r" },
    });
    expect(noticeOf(forbidden, false)?.kind).toBe("render");
    expect(
      noticeOf(
        { kind: "conflict", field: "code", messageKey: "stores.errors.codeConflict" },
        false,
      ),
    ).toBeUndefined();
  });
});

describe("create", () => {
  test("creates with name, code and zone, then opens the new store's page with a note", async () => {
    createStore.mockResolvedValue({
      status: 201,
      data: store(S2, "Maadi", "MA-02"),
      error: undefined,
    });
    mount("/next/network/stores");
    fireEvent.click(await screen.findByRole("button", { name: "New store" }));
    await waitFor(() => expect(where()).toBe("/next/network/stores?panel=store-new"));
    type("Store name", "  Maadi ");
    type("Store code", "MA-02");
    save("Create store");
    await waitFor(() => expect(where()).toBe(`/next/network/stores/${S2}`));
    expect(createStore).toHaveBeenCalledWith({
      name: "Maadi",
      code: "MA-02",
      timezone: "Africa/Cairo",
    });
    expect(await screen.findByText("Store \u2068Maadi\u2069 created.")).toBeTruthy();
  });

  test("blank name and code are said on their fields and nothing is sent", async () => {
    await linkedSheet("/next/network/stores?panel=store-new");
    save("Create store");
    expect(await within(dialog()).findByText("Enter the store name.")).toBeTruthy();
    expect(within(dialog()).getByText("Enter the store code.")).toBeTruthy();
    expect(createStore).not.toHaveBeenCalled();
  });

  test("a taken code is said on the code field; a 403 is a line with the request id", async () => {
    createStore.mockResolvedValueOnce(fail(409)).mockResolvedValueOnce(fail(403));
    await linkedSheet("/next/network/stores?panel=store-new");
    type("Store name", "Maadi");
    type("Store code", "DT-01");
    save("Create store");
    const code = within(dialog()).getByLabelText("Store code", { exact: false });
    await waitFor(() => expect(code.getAttribute("aria-invalid")).toBe("true"));
    type("Store code", "MA-09");
    save("Create store");
    const line = await within(dialog()).findByRole("alert");
    expect(line.textContent).toContain("req-7");
    expect(where()).toBe("/next/network/stores?panel=store-new");
  });

  test("an invalid zone answer is said on the zone field", async () => {
    createStore.mockResolvedValue(fail(400, "invalid_timezone"));
    await linkedSheet("/next/network/stores?panel=store-new");
    type("Store name", "Maadi");
    type("Store code", "MA-09");
    save("Create store");
    expect(
      await within(dialog()).findByText("Choose a valid time zone from the list."),
    ).toBeTruthy();
  });

  test("an unanswered create that did make the store opens it; it is never created twice", async () => {
    createStore.mockRejectedValue(new TypeError("offline"));
    await linkedSheet("/next/network/stores?panel=store-new");
    listStores.mockResolvedValue(
      ok([...ROSTER, store("0190f000-0000-7000-8000-0000000000b9", "Maadi", "MA-09")]),
    );
    type("Store name", "Maadi");
    type("Store code", "ma-09");
    save("Create store");
    await waitFor(() =>
      expect(where()).toBe("/next/network/stores/0190f000-0000-7000-8000-0000000000b9"),
    );
    expect(createStore).toHaveBeenCalledTimes(1);
  });

  test("an unanswered create found with other details keeps the draft and says so", async () => {
    createStore.mockRejectedValue(new TypeError("offline"));
    await linkedSheet("/next/network/stores?panel=store-new");
    listStores.mockResolvedValue(
      ok([...ROSTER, store("0190f000-0000-7000-8000-0000000000b9", "Someone else's", "MA-09")]),
    );
    type("Store name", "Maadi");
    type("Store code", "MA-09");
    save("Create store");
    expect(await within(dialog()).findByText(/but with other details than these/)).toBeTruthy();
    expect(where()).toBe("/next/network/stores?panel=store-new");
    expect(within(dialog()).getByLabelText("Store name", { exact: false })).toHaveProperty(
      "value",
      "Maadi",
    );
    expect(createStore).toHaveBeenCalledTimes(1);
  });

  test("a store matching the first unanswered send but not the edited form is not opened", async () => {
    const made = "0190f000-0000-7000-8000-0000000000b9";
    createStore.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(fail(409));
    await linkedSheet("/next/network/stores?panel=store-new");
    type("Store name", "Maadi");
    type("Store code", "MA-09");
    save("Create store");
    expect(await within(dialog()).findByText(/No store with this code was created/)).toBeTruthy();
    // The earlier create lands meanwhile; the person has renamed the draft before saving again.
    listStores.mockResolvedValue(ok([...ROSTER, store(made, "Maadi", "MA-09")]));
    type("Store name", "Airport");
    save("Create store");
    expect(await within(dialog()).findByText(/but with other details than these/)).toBeTruthy();
    expect(where()).toBe("/next/network/stores?panel=store-new");
    // Saving again keeps saying so; it never opens a store made with other details.
    createStore.mockResolvedValueOnce(fail(409));
    save("Create store");
    await waitFor(() => expect(createStore).toHaveBeenCalledTimes(3));
    expect(await within(dialog()).findByText(/but with other details than these/)).toBeTruthy();
    expect(where()).toBe("/next/network/stores?panel=store-new");
  });

  test("a later unanswered send that made the store opens it, though an earlier send differed", async () => {
    const made = "0190f000-0000-7000-8000-0000000000b9";
    createStore.mockRejectedValue(new TypeError("offline"));
    await linkedSheet("/next/network/stores?panel=store-new");
    type("Store name", "Maadi");
    type("Store code", "MA-09");
    save("Create store");
    expect(await within(dialog()).findByText(/No store with this code was created/)).toBeTruthy();
    // Renamed, saved again, again no answer: this second create is the one that landed.
    listStores.mockResolvedValue(ok([...ROSTER, store(made, "Airport", "MA-09")]));
    type("Store name", "Airport");
    save("Create store");
    await waitFor(() => expect(where()).toBe(`/next/network/stores/${made}`));
    expect(createStore).toHaveBeenCalledTimes(2);
  });

  test("an unanswered create the roster does not hold offers Save again", async () => {
    createStore.mockRejectedValue(new TypeError("offline"));
    await linkedSheet("/next/network/stores?panel=store-new");
    type("Store name", "Maadi");
    type("Store code", "MA-09");
    save("Create store");
    expect(await within(dialog()).findByText(/No store with this code was created/)).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Create store" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  test("an unanswered create whose code was already another store's is a code conflict", async () => {
    createStore.mockRejectedValue(new TypeError("offline"));
    mount("/next/network/stores");
    fireEvent.click(await screen.findByRole("button", { name: "New store" }));
    await screen.findByRole("dialog");
    type("Store name", "Another");
    type("Store code", "DT-01");
    save("Create store");
    const code = within(dialog()).getByLabelText("Store code", { exact: false });
    await waitFor(() => expect(code.getAttribute("aria-invalid")).toBe("true"));
    expect(where()).toBe("/next/network/stores?panel=store-new");
  });

  test("the taken code takes focus, so a screen reader hears it", async () => {
    createStore.mockRejectedValue(new TypeError("offline"));
    await linkedSheet("/next/network/stores?panel=store-new");
    type("Store name", "Another");
    type("Store code", "DT-01");
    save("Create store");
    const code = within(dialog()).getByLabelText("Store code", { exact: false });
    await waitFor(() => expect(document.activeElement).toBe(code));
  });

  test("a 409 after an unanswered create of the same code is that store: it opens, not 'taken'", async () => {
    const made = "0190f000-0000-7000-8000-0000000000b9";
    createStore.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(fail(409));
    await linkedSheet("/next/network/stores?panel=store-new");
    type("Store name", "Maadi");
    type("Store code", "MA-09");
    save("Create store");
    // The first check does not see it yet; the server commits meanwhile.
    expect(await within(dialog()).findByText(/No store with this code was created/)).toBeTruthy();
    listStores.mockResolvedValue(ok([...ROSTER, store(made, "Maadi", "MA-09")]));
    save("Create store");
    await waitFor(() => expect(where()).toBe(`/next/network/stores/${made}`));
    expect(createStore).toHaveBeenCalledTimes(2);
  });

  test("a filter change keeps an open create sheet in the URL", async () => {
    await linkedSheet("/next/network/stores?panel=store-new");
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "air" } });
    await waitFor(() => expect(where()).toContain("q=air"));
    expect(where()).toContain("panel=store-new");
  });

  test("when the roster cannot be read again either, Save waits for a check", async () => {
    createStore.mockRejectedValue(new TypeError("offline"));
    await linkedSheet("/next/network/stores?panel=store-new");
    listStores.mockRejectedValue(new TypeError("offline"));
    type("Store name", "Maadi");
    type("Store code", "MA-09");
    save("Create store");
    // The query client retries a failed read once before it gives up.
    expect(
      await within(dialog()).findByText(
        /could not check whether the store was created/,
        {},
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Create store" })).toHaveProperty(
      "disabled",
      true,
    );
    listStores.mockResolvedValue(ok(ROSTER));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Check again" }));
    await waitFor(() =>
      expect(within(dialog()).getByRole("button", { name: "Create store" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    expect(createStore).toHaveBeenCalledTimes(1);
  });

  test("staff get no New store and a linked create sheet does not show", async () => {
    role = "store_staff";
    mount("/next/network/stores?panel=store-new");
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: "New store" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("rename", () => {
  test("sends the name only; the code is shown and never sent", async () => {
    updateStore.mockResolvedValue(ok(store(S1, "Downtown East", "DT-01")));
    mount(`/next/network/stores/${S1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Edit name" }));
    await screen.findByRole("dialog");
    expect(within(dialog()).getByText("DT-01")).toBeTruthy();
    type("Store name", "Downtown East");
    save("Save store");
    await waitFor(() => expect(updateStore).toHaveBeenCalledWith(S1, { name: "Downtown East" }));
    expect(await screen.findByText("Store name saved.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("an unchanged name has nothing to send", async () => {
    await linkedSheet(`/next/network/stores/${S1}?panel=store-edit`);
    expect(within(dialog()).getByRole("button", { name: "Save store" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  test("outer spaces only are not a change", async () => {
    await linkedSheet(`/next/network/stores/${S1}?panel=store-edit`);
    type("Store name", "  Downtown ");
    expect(within(dialog()).getByRole("button", { name: "Save store" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  test("a stored name with outer spaces can be saved trimmed", async () => {
    const padded = store(S1, " Downtown ", "DT-01");
    listStores.mockResolvedValue(ok([padded, ...ROSTER.slice(1)]));
    readStore.mockResolvedValue(ok(padded));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-edit`);
    type("Store name", "Downtown");
    expect(within(dialog()).getByRole("button", { name: "Save store" })).toHaveProperty(
      "disabled",
      false,
    );
  });

  test("a 404 says the store is not available and locks the form", async () => {
    updateStore.mockResolvedValue(fail(404));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-edit`);
    type("Store name", "X");
    save("Save store");
    const line = await within(dialog()).findByRole("alert");
    expect(line.textContent).toMatch(/not available|doesn't exist|not found/i);
    expect(within(dialog()).getByRole("button", { name: "Save store" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  test("closing with changes asks first; focus goes back to Edit name", async () => {
    mount(`/next/network/stores/${S1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Edit name" }));
    await screen.findByRole("dialog");
    type("Store name", "Changed");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit name" })),
    );
    expect(updateStore).not.toHaveBeenCalled();
  });

  test("staff get no store sheets, linked or not", async () => {
    role = "store_staff";
    for (const panel of ["store-edit", "store-timezone"]) {
      const view = mount(`/next/network/stores/${S1}?panel=${panel}`);
      await screen.findByRole("heading", { level: 1, name: "Downtown" });
      expect(screen.queryByRole("dialog")).toBeNull();
      cleanup();
      void view;
    }
  });

  test("a 403 says the classic 'can't edit' words and locks the form", async () => {
    updateStore.mockResolvedValue(fail(403));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-edit`);
    type("Store name", "X");
    save("Save store");
    const line = await within(dialog()).findByRole("alert");
    expect(line.textContent).toContain("req-7");
    expect(within(dialog()).getByRole("button", { name: "Save store" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  test("Save waits while the store's status is changing", async () => {
    let finish: (v: unknown) => void = () => {};
    updateStore.mockImplementation(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    );
    mount(`/next/network/stores/${S1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Suspend store" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Suspend store" }),
    );
    await waitFor(() => expect(updateStore).toHaveBeenCalledWith(S1, { is_active: false }));
    fireEvent.click(screen.getByRole("button", { name: "Edit name" }));
    await screen.findByRole("dialog");
    type("Store name", "Downtown East");
    expect(within(dialog()).getByRole("button", { name: "Save store" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(dialog()).getByText(/status is changing/)).toBeTruthy();
    finish(ok(store(S1, "Downtown", "DT-01", { is_active: false })));
    await waitFor(() =>
      expect(within(dialog()).getByRole("button", { name: "Save store" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
  });
});

describe("time zone", () => {
  test("sends the three fields together, only after the review box on a fresh preview", async () => {
    updateStore.mockResolvedValue(ok(store(S1, "Downtown", "DT-01", { timezone: "Asia/Riyadh" })));
    mount(`/next/network/stores/${S1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Change time zone" }));
    await screen.findByRole("dialog");
    const submit = () => within(dialog()).getByRole("button", { name: "Change time zone" });
    expect(submit()).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    await within(dialog()).findByText(/No open shifts at this store/);
    expect(preview).toHaveBeenCalledWith({ storeId: S1, timezone: "Asia/Riyadh" });
    expect(submit()).toHaveProperty("disabled", true);
    fireEvent.click(within(dialog()).getByRole("checkbox"));
    expect(submit()).toHaveProperty("disabled", false);
    fireEvent.click(submit());
    await waitFor(() =>
      expect(updateStore).toHaveBeenCalledWith(S1, {
        timezone: "Asia/Riyadh",
        expected_current_timezone: "Africa/Cairo",
        timezone_impact_reviewed: true,
      }),
    );
    expect(await screen.findByText("Time zone changed.")).toBeTruthy();
  });

  test("an open shift blocks the change: no review box, Save stays off", async () => {
    preview.mockResolvedValue(
      ok(zonePreview({ open_shift_count: 1, blockers: ["store_has_open_shift"] })),
    );
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    await within(dialog()).findByText(/1 shift is open at this store/);
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    expect(within(dialog()).getByRole("button", { name: "Change time zone" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  test("the pricing block shows its reason, not an open shift to close, and offers no review", async () => {
    preview.mockResolvedValue(
      ok(
        zonePreview({
          open_shift_count: 1,
          blockers: [{ code: "store_has_open_shift", count: 1 }],
          pricing_authority_blocks_change: true,
          can_apply: false,
        }),
      ),
    );
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    await within(dialog()).findByText(/contact Retail Tower support/);
    expect(within(dialog()).queryByText(/1 shift is open/)).toBeNull();
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    const submit = within(dialog()).getByRole("button", { name: "Change time zone" });
    expect(submit).toHaveProperty("disabled", true);
  });

  test("the pricing flag alone blocks; false offers the review as before", async () => {
    preview.mockResolvedValue(ok(zonePreview({ pricing_authority_blocks_change: true })));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    const pick = (z: string) =>
      fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: z } });
    pick("Asia/Riyadh");
    await within(dialog()).findByText(/contact Retail Tower support/);
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    preview.mockResolvedValue(ok(zonePreview({ pricing_authority_blocks_change: false })));
    pick("Africa/Cairo");
    pick("Asia/Riyadh");
    expect(await within(dialog()).findByRole("checkbox")).toBeTruthy();
    expect(within(dialog()).queryByText(/contact Retail Tower support/)).toBeNull();
  });

  test("a recent stock count blocks the change and says until when, in the store's time (RTV-70)", async () => {
    preview.mockResolvedValue(
      ok(
        zonePreview({ stock_count_blocks_change_until: "2026-12-12T08:30:00Z", can_apply: false }),
      ),
    );
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    const pick = (z: string) =>
      fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: z } });
    pick("Asia/Riyadh");
    const why = await within(dialog()).findByText(/was counted recently/);
    expect(why.textContent).toMatch(/Dec 12, 2026, 10:30/); // Cairo, UTC+2
    act(() => setLocale("ar"));
    expect((await within(dialog()).findByText(/تم جرد مخزون هذا المتجر/)).textContent).toMatch(
      /بعد .*(12|١٢).*(10:30|١٠:٣٠)/,
    );
    act(() => setLocale("en"));
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    preview.mockResolvedValue(ok(zonePreview({ stock_count_blocks_change_until: null })));
    pick("Africa/Cairo");
    pick("Asia/Riyadh");
    expect(await within(dialog()).findByRole("checkbox")).toBeTruthy();
  });

  test("a switch after the preview: the refusal is explained and the review withdrawn", async () => {
    updateStore.mockResolvedValue(fail(409, "pricing_authority_blocks_timezone_change"));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    fireEvent.click(await within(dialog()).findByRole("checkbox"));
    preview.mockResolvedValue(
      ok(zonePreview({ now: "2026-12-11T10:01:00Z", pricing_authority_blocks_change: true })),
    );
    fireEvent.click(within(dialog()).getByRole("button", { name: "Change time zone" }));
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain("The time zone wasn't changed");
    await waitFor(() => expect(within(dialog()).queryByRole("checkbox")).toBeNull());
    expect(updateStore).toHaveBeenCalledTimes(1);
  });

  test("a count cut after the preview: the refusal withdraws the review and shows until when (RTV-70)", async () => {
    updateStore.mockResolvedValue(fail(409, "stock_count_blocks_timezone_change"));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    fireEvent.click(await within(dialog()).findByRole("checkbox"));
    preview.mockResolvedValue(
      ok(
        zonePreview({ stock_count_blocks_change_until: "2026-12-12T08:30:00Z", can_apply: false }),
      ),
    );
    fireEvent.click(within(dialog()).getByRole("button", { name: "Change time zone" }));
    expect(await within(dialog()).findByText(/Dec 12, 2026, 10:30/)).toBeTruthy();
    expect(within(dialog()).queryByRole("checkbox")).toBeNull();
    expect(updateStore).toHaveBeenCalledTimes(1);
  });

  test("a shift and a switch after the preview: nobody is told to close the shift", async () => {
    updateStore.mockResolvedValue(fail(409, "store_has_open_shift"));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    fireEvent.click(await within(dialog()).findByRole("checkbox"));
    preview.mockResolvedValue(
      ok(
        zonePreview({
          now: "2026-12-11T10:01:00Z",
          open_shift_count: 1,
          blockers: [{ code: "store_has_open_shift", count: 1 }],
          pricing_authority_blocks_change: true,
        }),
      ),
    );
    fireEvent.click(within(dialog()).getByRole("button", { name: "Change time zone" }));
    await within(dialog()).findByText(/contact Retail Tower support/);
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    expect(updateStore).toHaveBeenCalledTimes(1);
  });

  test("a draft brought back by Back can still return to the store's own zone", async () => {
    const router = mount(`/next/network/stores/${S1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Change time zone" }));
    await screen.findByRole("dialog");
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    await within(dialog()).findByText(/No open shifts/);
    await act(() => router.navigate(-1));
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    const select = within(dialog()).getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("Asia/Riyadh");
    fireEvent.change(select, { target: { value: "Africa/Cairo" } });
    expect(
      await within(dialog()).findByText("Choose a different zone to see the impact of the change."),
    ).toBeTruthy();
    expect((within(dialog()).getByRole("combobox") as HTMLSelectElement).value).toBe(
      "Africa/Cairo",
    );
  });

  test("the preview is asked again each time, never served from cache", async () => {
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    const pick = (z: string) =>
      fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: z } });
    pick("Asia/Riyadh");
    await within(dialog()).findByText(/No open shifts/);
    pick("Africa/Cairo");
    pick("Asia/Riyadh");
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
  });

  test("a zone moved under the person re-reads the store and asks for the review again", async () => {
    updateStore.mockResolvedValue(fail(409, "timezone_changed_concurrently"));
    await linkedSheet(`/next/network/stores/${S1}?panel=store-timezone`);
    fireEvent.change(within(dialog()).getByRole("combobox"), { target: { value: "Asia/Riyadh" } });
    await within(dialog()).findByText(/No open shifts/);
    fireEvent.click(within(dialog()).getByRole("checkbox"));
    const reads = readStore.mock.calls.length;
    fireEvent.click(within(dialog()).getByRole("button", { name: "Change time zone" }));
    await within(dialog()).findByRole("alert");
    await waitFor(() => expect(readStore.mock.calls.length).toBeGreaterThan(reads));
    await waitFor(() => expect(preview.mock.calls.length).toBeGreaterThan(1));
    const box = await within(dialog()).findByRole("checkbox");
    expect((box as HTMLInputElement).checked).toBe(false);
  });
});

describe("status", () => {
  test("suspend asks first, naming the store; activate is one press", async () => {
    updateStore.mockResolvedValue(ok(store(S1, "Downtown", "DT-01", { is_active: false })));
    mount(`/next/network/stores/${S1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Suspend store" }));
    const ask = screen.getByRole("alertdialog");
    expect(ask.textContent).toContain("Downtown");
    expect(updateStore).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Suspend store" }));
    await waitFor(() => expect(updateStore).toHaveBeenCalledWith(S1, { is_active: false }));
    expect(await screen.findByText("Store suspended.")).toBeTruthy();
  });

  test("activating a suspended store sends is_active true at once", async () => {
    updateStore.mockResolvedValue(ok(store(S3, "Airport", "AP-03", { is_active: true })));
    mount(`/next/network/stores/${S3}`);
    fireEvent.click(await screen.findByRole("button", { name: "Activate store" }));
    await waitFor(() => expect(updateStore).toHaveBeenCalledWith(S3, { is_active: true }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("a failed status change stays on the section with the request id", async () => {
    updateStore.mockResolvedValue(fail(503));
    mount(`/next/network/stores/${S3}`);
    fireEvent.click(await screen.findByRole("button", { name: "Activate store" }));
    const line = await screen.findByRole("alert");
    expect(line.textContent).toContain("req-7");
  });
});
