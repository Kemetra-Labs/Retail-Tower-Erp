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
import { OFFER_ID, STORE_A, STORE_B, definition, offer } from "./offer-fixtures";

/**
 * RT-1763 (W9) Sales > Offers in VNext: the list with a state filter in the URL, an offer's record
 * page with the classic lifecycle (pause in the side sheet, resume, end and archive after a confirm
 * naming the offer), each keyed by `useOfferWrites` so a retry after an unclear answer resends the
 * same key. Roles and stores as classic (`offerAccess`, `offerActions`). Edit and New offer open the
 * classic editor (D2). Data router, so Back is real.
 */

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
  consoleListOffers: vi.fn(),
  consoleGetOffer: vi.fn(),
  consolePauseOffer: vi.fn(),
  consoleResumeOffer: vi.fn(),
  consoleEndOffer: vi.fn(),
  consoleArchiveOffer: vi.fn(),
}));
vi.mock("@/lib/offer-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/offer-queries")>()),
  ...api,
}));

let allowed = ["/offers", "/vouchers"];
const MINE = [
  { id: STORE_A, name: "Maadi" },
  { id: STORE_B, name: "Zamalek" },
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

const LIST = "/next/sales/offers";
const PAGE = `${LIST}/${OFFER_ID}`;
const where = () => screen.getByTestId("where").textContent ?? "";

function summary(over: Record<string, unknown> = {}) {
  return {
    offerId: OFFER_ID,
    state: "active",
    nameAr: "اشترِ واحصل",
    nameEn: "Buy and get",
    currentVersion: 1,
    hasDraft: false,
    schedule: { timeBasis: "store_local", startsAt: "2026-11-20T09:00", endsAt: null },
    storeScope: { allStores: true },
    updatedAt: "2026-11-12T10:00:00Z",
    rematerialisationConflictCount: 0,
    ...over,
  };
}

const ok = <T,>(data: T, status = 200) => ({ status, data });
const refused = (status: number, code: string) => ({
  status,
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});
const T = { timeout: 4000 };

const keysOf = (fn: typeof api.consoleEndOffer, at: number) =>
  fn.mock.calls.map((c) => c[at] as string);

async function confirmStep(open: string, ok: string) {
  fireEvent.click(await screen.findByRole("button", { name: open }, T));
  const ask = await screen.findByRole("alertdialog");
  fireEvent.click(within(ask).getByRole("button", { name: ok }));
  return ask;
}

async function openPause() {
  fireEvent.click(await screen.findByRole("button", { name: "Pause" }, T));
  return screen.findByRole("dialog", { name: /Pause the offer/ }, T);
}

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
  allowed = ["/offers", "/vouchers"];
  for (const fn of Object.values(api)) fn.mockReset();
  api.consoleListOffers.mockResolvedValue(ok({ items: [summary()], nextCursor: null }));
  api.consoleGetOffer.mockResolvedValue(ok(offer()));
  for (const fn of [
    api.consolePauseOffer,
    api.consoleResumeOffer,
    api.consoleEndOffer,
    api.consoleArchiveOffer,
  ]) {
    fn.mockResolvedValue(ok(offer()));
  }
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("the tenant's offers (RT-1763)", () => {
  test("lists each offer with state, schedule and stores, linked to its page; the classic link goes", async () => {
    mount(LIST);
    const table = await screen.findByRole("table", {}, T);
    expect(within(table).getByText("Buy and get")).toBeTruthy();
    expect(within(table).getByText("Active")).toBeTruthy();
    expect(within(table).getByText("All stores")).toBeTruthy();
    expect(within(table).getByRole("link").getAttribute("href")).toBe(PAGE);
    expect(screen.getByRole("link", { name: "Offers" }).getAttribute("aria-current")).toBe("page");
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).not.toContain("/offers");
    // New offer opens the classic editor (D2).
    expect(screen.getByRole("link", { name: "New offer" }).getAttribute("href")).toBe(
      "/offers/new",
    );
  });

  test("names stores the roster knows, and counts the rest", async () => {
    api.consoleListOffers.mockResolvedValue(
      ok({
        items: [
          summary({ storeScope: { storeIds: [STORE_A, "0190f000-0000-7000-8000-00000000b009"] } }),
        ],
        nextCursor: null,
      }),
    );
    mount(LIST);
    expect(await screen.findByText(/^Maadi, /, {}, T)).toBeTruthy();
  });

  test("the state filter asks the server and stays in the URL", async () => {
    mount(LIST);
    await screen.findByRole("table", {}, T);
    fireEvent.change(screen.getByLabelText("State"), { target: { value: "paused" } });
    await waitFor(() =>
      expect(api.consoleListOffers).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: "paused" }),
      ),
    );
    expect(where()).toBe(`${LIST}?state=paused`);
  });

  test("a failed read shows the classic words and the request id", async () => {
    api.consoleListOffers.mockResolvedValue(refused(500, "internal"));
    mount(LIST);
    expect(await screen.findByText("Couldn't load the offers.", {}, T)).toBeTruthy();
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
  });

  test.each(["cashier", "auditor", "store_staff"])(
    "a %s sees no Offers and nothing is read",
    async (r) => {
      role = r;
      mount(LIST);
      await screen.findByText(/.+/, { selector: "h1" });
      const hrefs = screen.queryAllByRole("link").map((a) => a.getAttribute("href"));
      expect(hrefs).not.toContain(LIST);
      expect(api.consoleListOffers).not.toHaveBeenCalled();
    },
  );

  test("a store_manager reads offers for their stores, with no New offer", async () => {
    role = "store_manager";
    access = "specific";
    mount(LIST);
    await screen.findByRole("table", {}, T);
    expect(screen.getByText("Only offers that cover your stores are shown here.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "New offer" })).toBeNull();
  });

  test("without the classic screen in the nav there is no Offers view", async () => {
    allowed = ["/vouchers"];
    mount(LIST);
    await screen.findByText(/.+/, { selector: "h1" });
    expect(screen.queryByRole("link", { name: "Offers" })).toBeNull();
    expect(screen.getByText("You don't have permission for this action.")).toBeTruthy();
    expect(api.consoleListOffers).not.toHaveBeenCalled();
  });
});

describe("an offer's page and its lifecycle (RT-1763)", () => {
  test("shows the published version, schedule, stores and draft; Edit opens the classic editor", async () => {
    mount(PAGE);
    expect(await screen.findByText("Version 1 ·", { exact: false }, T)).toBeTruthy();
    const stores = screen.getByText("Stores", { selector: "dt" }).closest("div") as HTMLElement;
    expect(within(stores).getByText("All stores")).toBeTruthy();
    expect(screen.getByText("No draft")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Edit in the offer editor" }).getAttribute("href"),
    ).toBe(`/offers/${OFFER_ID}`);
  });

  test("a malformed id is never sent", async () => {
    mount(`${LIST}/not-an-id`);
    expect(
      await screen.findByText("This offer doesn't exist or you can't see it.", {}, T),
    ).toBeTruthy();
    expect(api.consoleGetOffer).not.toHaveBeenCalled();
  });

  test("an active offer offers Pause and End to the owner, not Resume or Archive", async () => {
    mount(PAGE);
    await screen.findByRole("button", { name: "Pause" }, T);
    expect(screen.getByRole("button", { name: "End offer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  test("a store_manager is offered Pause only", async () => {
    role = "store_manager";
    access = "specific";
    mount(PAGE);
    await screen.findByRole("button", { name: "Pause" }, T);
    expect(screen.queryByRole("button", { name: "End offer" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit in the offer editor" })).toBeNull();
  });

  test("a specific-store admin gets no manage action on an all-stores offer", async () => {
    role = "tenant_admin";
    access = "specific";
    mount(PAGE);
    await screen.findByRole("button", { name: "Pause" }, T);
    expect(screen.queryByRole("button", { name: "End offer" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit in the offer editor" })).toBeNull();
  });

  test("End asks first, naming the offer; one keyed request; a toast", async () => {
    mount(PAGE);
    fireEvent.click(await screen.findByRole("button", { name: "End offer" }, T));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Buy and get")).toBeTruthy();
    expect(within(ask).getByText(/can't be brought back/)).toBeTruthy();
    expect(api.consoleEndOffer).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "End the offer" }));
    expect(await screen.findByText("The offer ended.", {}, T)).toBeTruthy();
    expect(api.consoleEndOffer).toHaveBeenCalledTimes(1);
    expect(api.consoleEndOffer.mock.calls[0][0]).toBe(OFFER_ID);
    expect(api.consoleEndOffer.mock.calls[0][1]).toMatch(KEY_SHAPE);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  test("an unclear End keeps the confirm, and the retry resends the same key", async () => {
    api.consoleEndOffer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    mount(PAGE);
    const ask = await confirmStep("End offer", "End the offer");
    // The reason to retry shows in the confirm that stays open.
    expect(await within(ask).findByText(/No clear answer came back/, {}, T)).toBeTruthy();
    expect(screen.getByRole("alertdialog")).toBe(ask);
    fireEvent.click(within(ask).getByRole("button", { name: "End the offer" }));
    await screen.findByText("The offer ended.", {}, T);
    const [k1, k2] = keysOf(api.consoleEndOffer, 1);
    expect(k2).toBe(k1);
  });

  test("a double click on the confirm sends one request", async () => {
    let answer: (v: unknown) => void = () => {};
    api.consoleEndOffer.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount(PAGE);
    fireEvent.click(await screen.findByRole("button", { name: "End offer" }, T));
    const ask = await screen.findByRole("alertdialog");
    const go = within(ask).getByRole("button", { name: "End the offer" });
    fireEvent.click(go);
    fireEvent.click(go);
    await act(async () => {
      answer(ok(offer({ state: "ended" })));
    });
    await screen.findByText("The offer ended.", {}, T);
    expect(api.consoleEndOffer).toHaveBeenCalledTimes(1);
  });

  test("a refusal (403) closes the confirm and shows the classic words with the request id", async () => {
    api.consoleEndOffer.mockResolvedValue(refused(403, "forbidden"));
    mount(PAGE);
    await confirmStep("End offer", "End the offer");
    expect(
      await screen.findByText("You don't have permission for this action.", {}, T),
    ).toBeTruthy();
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  test("an ended offer offers Archive; a paused one offers Resume of the whole offer and of each store", async () => {
    api.consoleGetOffer.mockResolvedValue(
      ok(offer({ state: "ended", endedAt: "2026-12-01T10:00:00Z" })),
    );
    const first = mount(PAGE);
    await confirmStep("Archive", "Archive the offer");
    await screen.findByText("The offer was archived.", {}, T);
    expect(api.consoleArchiveOffer).toHaveBeenCalledTimes(1);
    void first;
    cleanup();
    api.consoleGetOffer.mockResolvedValue(
      ok(
        offer({
          state: "paused",
          pause: { reason: "Stock check", pausedAt: "2026-12-01T10:00:00Z", pausedByUserId: "u" },
          pausedStores: [
            {
              storeId: STORE_B,
              reason: "Leak",
              pausedAt: "2026-12-01T11:00:00Z",
              pausedByUserId: "u",
            },
          ],
        } as never),
      ),
    );
    mount(PAGE);
    expect(await screen.findByText("Stock check", {}, T)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume the offer in Zamalek" }));
    await waitFor(() =>
      expect(api.consoleResumeOffer).toHaveBeenLastCalledWith(
        OFFER_ID,
        { storeIds: [STORE_B] },
        expect.stringMatching(KEY_SHAPE),
      ),
    );
    await confirmStep("Resume", "Resume the offer");
    await waitFor(() => expect(api.consoleResumeOffer).toHaveBeenCalledTimes(2));
    expect(api.consoleResumeOffer.mock.calls[1][1]).toEqual({});
  });

  test("a resume refused for overlapping offers shows the conflict words", async () => {
    api.consoleGetOffer.mockResolvedValue(ok(offer({ state: "paused" })));
    api.consoleResumeOffer.mockResolvedValue({
      status: 409,
      error: {
        error: { code: "offer_conflict", message: "x", request_id: REQUEST_ID },
        conflicts: [],
      },
    });
    mount(PAGE);
    await confirmStep("Resume", "Resume the offer");
    expect(
      await screen.findByText(
        /conflicts with other live or paused offers|state doesn't allow|Couldn't carry out/,
        {},
        T,
      ),
    ).toBeTruthy();
  });
});

describe("pause (RT-1763)", () => {
  test("the whole offer: a required reason, then one keyed request and a toast", async () => {
    mount(PAGE);
    const sheet = await openPause();
    expect(where()).toBe(`${PAGE}?panel=offer-pause`);
    fireEvent.click(within(sheet).getByRole("button", { name: "Pause" }));
    expect(await within(sheet).findByText("Enter the reason for pausing.")).toBeTruthy();
    expect(api.consolePauseOffer).not.toHaveBeenCalled();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for pausing/), {
      target: { value: "  Stock check " },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Pause" }));
    expect(await screen.findByText("The offer was paused.", {}, T)).toBeTruthy();
    const [id, body, key] = api.consolePauseOffer.mock.calls[0];
    expect(id).toBe(OFFER_ID);
    expect(body).toEqual({ reason: "Stock check" });
    expect(key).toMatch(KEY_SHAPE);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("chosen stores: at least one, from the caller's stores", async () => {
    mount(PAGE);
    const sheet = await openPause();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for pausing/), {
      target: { value: "Leak" },
    });
    fireEvent.click(within(sheet).getByRole("radio", { name: "Chosen stores" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Pause" }));
    expect(await within(sheet).findByText("Choose at least one store.")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Zamalek" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Pause" }));
    await screen.findByText("The offer was paused.", {}, T);
    expect(api.consolePauseOffer.mock.calls[0][1]).toEqual({ reason: "Leak", storeIds: [STORE_B] });
  });

  test("a store_manager pauses only own stores, never the whole offer", async () => {
    role = "store_manager";
    access = "specific";
    mount(PAGE);
    const sheet = await openPause();
    expect(within(sheet).queryByRole("radio")).toBeNull();
    expect(within(sheet).getByText("My stores")).toBeTruthy();
    expect(within(sheet).getAllByRole("checkbox")).toHaveLength(2);
  });

  test("a store already paused is not offered; a store outside the offer is not offered", async () => {
    api.consoleGetOffer.mockResolvedValue(
      ok(
        offer({
          currentVersion: {
            ...offer().currentVersion,
            definition: definition({ storeScope: { storeIds: [STORE_A, STORE_B] } }),
          } as never,
          pausedStores: [
            {
              storeId: STORE_A,
              reason: "x",
              pausedAt: "2026-12-01T11:00:00Z",
              pausedByUserId: "u",
            },
          ],
        } as never),
      ),
    );
    mount(PAGE);
    const sheet = await openPause();
    fireEvent.click(within(sheet).getByRole("radio", { name: "Chosen stores" }));
    const boxes = within(sheet).getAllByRole("checkbox");
    expect(boxes).toHaveLength(1);
    expect(within(sheet).getByRole("checkbox", { name: "Zamalek" })).toBeTruthy();
  });

  test("an unclear pause keeps its key, also after Back and the restored draft", async () => {
    api.consolePauseOffer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const router = mount(PAGE);
    const sheet = await openPause();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for pausing/), {
      target: { value: "Stock check" },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Pause" }));
    expect(await screen.findByText(/No clear answer came back/, {}, T)).toBeTruthy();
    await act(async () => {
      await router.navigate(-1);
    });
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    const back = await screen.findByRole("dialog", { name: /Pause the offer/ }, T);
    expect((within(back).getByLabelText(/^Reason for pausing/) as HTMLTextAreaElement).value).toBe(
      "Stock check",
    );
    fireEvent.click(within(back).getByRole("button", { name: "Pause" }));
    await screen.findByText("The offer was paused.", {}, T);
    const [k1, k2] = keysOf(api.consolePauseOffer, 2);
    expect(k2).toBe(k1);
  });

  test("a restored draft never sends a store that is no longer offered", async () => {
    api.consolePauseOffer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const router = mount(PAGE);
    const sheet = await openPause();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for pausing/), {
      target: { value: "Leak" },
    });
    fireEvent.click(within(sheet).getByRole("radio", { name: "Chosen stores" }));
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Maadi" }));
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Zamalek" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "Pause" }));
    await screen.findAllByText(/No clear answer came back/, {}, T);
    // Meanwhile Maadi was paused by someone else.
    api.consoleGetOffer.mockResolvedValue(
      ok(
        offer({
          pausedStores: [
            {
              storeId: STORE_A,
              reason: "x",
              pausedAt: "2026-12-01T11:00:00Z",
              pausedByUserId: "u",
            },
          ],
        } as never),
      ),
    );
    await act(async () => {
      await router.navigate(-1);
    });
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep editing" }),
    );
    // The page re-reads (Refresh): the sheet now offers only Zamalek.
    await act(async () => {
      await client.invalidateQueries();
    });
    await screen.findByText("x", { exact: false }, T);
    const back = await screen.findByRole("dialog", { name: /Pause the offer/ }, T);
    fireEvent.click(within(back).getByRole("button", { name: "Pause" }));
    await screen.findByText("The offer was paused.", {}, T);
    expect(api.consolePauseOffer.mock.calls[1][1]).toEqual({ reason: "Leak", storeIds: [STORE_B] });
  });

  test("a double click sends one pause", async () => {
    let answer: (v: unknown) => void = () => {};
    api.consolePauseOffer.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount(PAGE);
    const sheet = await openPause();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for pausing/), {
      target: { value: "Stock check" },
    });
    const go = within(sheet).getByRole("button", { name: "Pause" });
    fireEvent.click(go);
    fireEvent.click(go);
    await act(async () => {
      answer(ok(offer({ state: "paused" })));
    });
    await screen.findByText("The offer was paused.", {}, T);
    expect(api.consolePauseOffer).toHaveBeenCalledTimes(1);
  });
});
