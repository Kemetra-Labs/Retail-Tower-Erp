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
 * RT-1761 (W7) Sales > Vouchers in VNext: the list with filters, a voucher's record page with a
 * keyed, replayable cancel that asks first, and "Issue vouchers" in the side sheet. Issue mints a
 * NEW key on every submit and is never retried; an unclear answer stops offering Issue. The codes
 * show once, in the sheet only: never in the draft, the query cache, storage or the URL, and every
 * way out (close, Escape, Back) asks first. Data router, so Back is real.
 */

const V1 = "11111111-1111-4111-8111-111111111111";
const BATCH = "22222222-2222-4222-8222-222222222222";
const V_NEW = "33333333-3333-4333-8333-333333333333";
const S1 = "0190f000-0000-7000-8000-0000000007a1";
const S2 = "0190f000-0000-7000-8000-0000000007a2";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";
const CODE = "ABCD-EFGH-JKMN-PQRS";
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
  consoleListVouchers: vi.fn(),
  consoleGetVoucher: vi.fn(),
  consoleIssueVouchers: vi.fn(),
  consoleCancelVoucher: vi.fn(),
}));
vi.mock("@/lib/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/client")>()),
  ...api,
}));

function voucher(over: Record<string, unknown> = {}) {
  return {
    voucher_id: V1,
    batch_id: BATCH,
    amount_minor: 5000,
    currency_code: "EGP",
    status: "active",
    expires_at: null,
    applies_to_all_stores: false,
    eligible_store_ids: [S1],
    note: null,
    created_at: "2026-11-11T10:00:00Z",
    cancelled_at: null,
    redemption: null,
    ...over,
  };
}

const ok = <T,>(data: T, status = 200) => ({ status, data });
const refused = (status: number, code: string) => ({
  status,
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});
const issued = () =>
  ok(
    {
      batch_id: BATCH,
      vouchers: [
        {
          voucher_id: V_NEW,
          code: CODE,
          amount_minor: 5000,
          currency_code: "EGP",
          expires_at: null,
        },
      ],
    },
    201,
  );

let allowed = ["/vouchers", "/offers"];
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

const LIST = "/next/sales/vouchers";
const where = () => screen.getByTestId("where").textContent ?? "";

async function openIssue() {
  fireEvent.click(await screen.findByRole("button", { name: "Issue vouchers" }));
  return screen.findByRole("dialog", { name: "Issue vouchers" });
}

function fill(sheet: HTMLElement, amount = "50") {
  fireEvent.change(within(sheet).getByLabelText(/^Value of each voucher/), {
    target: { value: amount },
  });
}

const issueButton = () => screen.queryByRole("button", { name: "Issue the vouchers" });

function cacheHolds(text: string): boolean {
  return JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
  ).includes(text);
}

async function issueCodes() {
  const router = mount(LIST);
  const sheet = await openIssue();
  fill(sheet);
  fireEvent.click(issueButton() as HTMLElement);
  await screen.findByRole("dialog", { name: "Issued voucher codes" });
  expect(screen.getByText(CODE)).toBeTruthy();
  return router;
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
  allowed = ["/vouchers", "/offers"];
  for (const fn of Object.values(api)) fn.mockReset();
  api.consoleListVouchers.mockResolvedValue(ok({ items: [voucher()], next_cursor: null }));
  api.consoleGetVoucher.mockResolvedValue(ok(voucher()));
  api.consoleIssueVouchers.mockResolvedValue(issued());
  api.consoleCancelVoucher.mockResolvedValue(
    ok({ voucher: voucher({ status: "cancelled" }), already_cancelled: false }),
  );
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("the tenant's vouchers (RT-1761)", () => {
  test("lists each voucher with value, status and stores, linked to its page; the classic link goes", async () => {
    mount(LIST);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("50.00 EGP")).toBeTruthy();
    expect(within(table).getByText("Active")).toBeTruthy();
    expect(within(table).getByText("Maadi")).toBeTruthy();
    expect(within(table).getByRole("link").getAttribute("href")).toBe(`${LIST}/${V1}`);
    expect(screen.getByRole("link", { name: "Vouchers" }).getAttribute("aria-current")).toBe(
      "page",
    );
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).not.toContain("/vouchers");
    // RT-1763: Offers is a VNext tab now, no longer a classic link.
    expect(screen.getByRole("link", { name: "Offers" }).getAttribute("href")).toBe(
      "/next/sales/offers",
    );
  });

  test("the filters ask the server and stay in the URL", async () => {
    mount(LIST);
    await screen.findByRole("table");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "redeemed" } });
    fireEvent.change(screen.getByLabelText("Valid in store"), { target: { value: S2 } });
    await waitFor(() =>
      expect(api.consoleListVouchers).toHaveBeenLastCalledWith({
        status: "redeemed",
        eligible_store_id: S2,
        cursor: undefined,
      }),
    );
    expect(where()).toBe(`${LIST}?status=redeemed&store=${S2}`);
  });

  test("a failed read shows the classic words and the request id", async () => {
    api.consoleListVouchers.mockResolvedValue(refused(500, "internal"));
    mount(LIST);
    expect(await screen.findByText(/Vouchers could not be loaded/)).toBeTruthy();
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
  });

  test.each(["store_manager", "cashier"])(
    "a %s sees no Vouchers and nothing is read",
    async (r) => {
      role = r;
      mount(LIST);
      await screen.findByText(/.+/, { selector: "h1" });
      const hrefs = screen.queryAllByRole("link").map((a) => a.getAttribute("href"));
      expect(hrefs).not.toContain(LIST);
      expect(screen.queryByRole("button", { name: "Issue vouchers" })).toBeNull();
      expect(api.consoleListVouchers).not.toHaveBeenCalled();
    },
  );

  test("a tenant_admin without the classic screen in the nav sees no Vouchers", async () => {
    role = "tenant_admin";
    allowed = ["/offers"];
    mount(LIST);
    await screen.findByText(/.+/, { selector: "h1" });
    expect(screen.queryByRole("link", { name: "Vouchers" })).toBeNull();
    expect(screen.getByText("You do not have access to vouchers in this tenant.")).toBeTruthy();
    expect(api.consoleListVouchers).not.toHaveBeenCalled();
  });
  test("a tenant_admin can issue and cancel, as classic", async () => {
    role = "tenant_admin";
    mount(`${LIST}/${V1}`);
    expect(await screen.findByRole("button", { name: "Cancel voucher" })).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Back to vouchers" }));
    expect(await screen.findByRole("button", { name: "Issue vouchers" })).toBeTruthy();
  });

  test("stores read in the page's language", async () => {
    api.consoleListVouchers.mockResolvedValue(
      ok({ items: [voucher({ eligible_store_ids: [S1, S2] })], next_cursor: null }),
    );
    mount(LIST);
    expect(await screen.findByText("Maadi, Zamalek")).toBeTruthy();
  });
});

describe("issue (RT-1761 W7-1, W7-2)", () => {
  test("sends the classic body under a NEW key on every submit", async () => {
    api.consoleIssueVouchers.mockResolvedValueOnce(refused(400, "validation_failure"));
    mount(LIST);
    const sheet = await openIssue();
    fill(sheet, "50.25");
    fireEvent.click(issueButton() as HTMLElement);
    expect(await within(sheet).findByText(/Check the voucher details/)).toBeTruthy();
    fireEvent.click(issueButton() as HTMLElement);
    await screen.findByRole("dialog", { name: "Issued voucher codes" });
    expect(api.consoleIssueVouchers).toHaveBeenCalledTimes(2);
    const [[body, k1], [, k2]] = api.consoleIssueVouchers.mock.calls;
    expect(body).toEqual({
      count: 1,
      amount_minor: 5025,
      expires_at: null,
      applies_to_all_stores: true,
      note: null,
    });
    expect(k1).toMatch(KEY_SHAPE);
    expect(k2).toMatch(KEY_SHAPE);
    expect(k2).not.toBe(k1);
  });

  test("a double click sends one request", async () => {
    let answer: (v: unknown) => void = () => {};
    api.consoleIssueVouchers.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount(LIST);
    const sheet = await openIssue();
    fill(sheet);
    const button = issueButton() as HTMLElement;
    fireEvent.click(button);
    fireEvent.click(button);
    await act(async () => answer(issued()));
    await screen.findByRole("dialog", { name: "Issued voucher codes" });
    expect(api.consoleIssueVouchers).toHaveBeenCalledTimes(1);
  });

  test("the client guard sends nothing for a bad value", async () => {
    mount(LIST);
    const sheet = await openIssue();
    fill(sheet, "0");
    fireEvent.click(issueButton() as HTMLElement);
    expect(await within(sheet).findByText("Enter a number greater than zero.")).toBeTruthy();
    expect(api.consoleIssueVouchers).not.toHaveBeenCalled();
  });

  test.each([
    ["no answer", () => Promise.reject(new Error("offline"))],
    ["a 503", () => Promise.resolve(refused(503, "unavailable"))],
    ["a 425", () => Promise.resolve(refused(425, "in_progress"))],
    ["a key conflict", () => Promise.resolve(refused(409, "idempotency_key_conflict"))],
  ])("after %s it stops offering Issue and sends the operator to the list", async (_, answer) => {
    api.consoleIssueVouchers.mockImplementation(answer);
    mount(LIST);
    const sheet = await openIssue();
    fill(sheet);
    fireEvent.click(issueButton() as HTMLElement);
    expect(await screen.findByText(/The issue result is not confirmed/)).toBeTruthy();
    const warned = screen.getByRole("dialog", { name: "Issue vouchers" });
    expect(within(warned).getByText(/1 voucher of 50.00 EGP/)).toBeTruthy();
    expect(issueButton()).toBeNull();
    fireEvent.click(within(warned).getByRole("button", { name: "Open the voucher list" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(where()).toBe(LIST);
    expect(api.consoleIssueVouchers).toHaveBeenCalledTimes(1);
    // Opening Issue again starts a fresh form.
    await openIssue();
    expect(issueButton()).toBeTruthy();
  });

  test("no store chosen: the first store takes focus and carries the error", async () => {
    access = "specific";
    mount(LIST);
    const sheet = await openIssue();
    fill(sheet);
    fireEvent.click(issueButton() as HTMLElement);
    const first = within(sheet).getByRole("checkbox", { name: "Maadi" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(first.getAttribute("aria-invalid")).toBe("true");
    const said = document.getElementById(first.getAttribute("aria-describedby") ?? "");
    expect(said?.textContent).toBeTruthy();
    expect(api.consoleIssueVouchers).not.toHaveBeenCalled();
  });

  test("a refusal (403) shows the classic words and keeps Issue", async () => {
    api.consoleIssueVouchers.mockResolvedValue(refused(403, "voucher_scope_insufficient"));
    mount(LIST);
    const sheet = await openIssue();
    fill(sheet);
    fireEvent.click(issueButton() as HTMLElement);
    expect(await within(sheet).findByText(/You cannot issue these vouchers/)).toBeTruthy();
    expect(within(sheet).getByText(REQUEST_ID)).toBeTruthy();
    expect(issueButton()).toBeTruthy();
  });

  test("specific store access cannot choose All stores; the stores come from the caller's list", async () => {
    access = "specific";
    mount(LIST);
    const sheet = await openIssue();
    const all = within(sheet).getByRole("radio", { name: /All stores/ }) as HTMLInputElement;
    expect(all.disabled).toBe(true);
    expect(
      (within(sheet).getByRole("radio", { name: /Selected stores/ }) as HTMLInputElement).checked,
    ).toBe(true);
    fill(sheet);
    fireEvent.click(within(sheet).getByRole("checkbox", { name: "Zamalek" }));
    fireEvent.click(issueButton() as HTMLElement);
    await screen.findByRole("dialog", { name: "Issued voucher codes" });
    expect(api.consoleIssueVouchers.mock.calls[0][0]).toMatchObject({
      applies_to_all_stores: false,
      eligible_store_ids: [S2],
    });
  });
});

describe("the codes, once (RT-1761 W7-3)", () => {
  test("never in the query cache, storage or the URL", async () => {
    await issueCodes();
    expect(cacheHolds(CODE)).toBe(false);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(CODE);
    expect(JSON.stringify({ ...localStorage })).not.toContain(CODE);
    expect(where()).not.toContain(CODE);
  });

  test("Escape and the close button ask first; Keep keeps them, Close drops them", async () => {
    await issueCodes();
    const sheet = screen.getByRole("dialog", { name: "Issued voucher codes" });
    fireEvent.keyDown(sheet, { key: "Escape" });
    const ask = await screen.findByRole("alertdialog", { name: "Close the codes?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Keep the codes open" }));
    expect(screen.getByText(CODE)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Close, I saved the codes",
      }),
    );
    await waitFor(() => expect(screen.queryByText(CODE)).toBeNull());
    expect(where()).toBe(LIST);
    await openIssue();
    expect(screen.queryByText(CODE)).toBeNull();
    expect(issueButton()).toBeTruthy();
  });

  test("Back asks with the codes still there; after closing, Forward brings no codes back", async () => {
    const router = await issueCodes();
    await act(async () => {
      await router.navigate(-1);
    });
    const ask = await screen.findByRole("alertdialog", { name: "Close the codes?" });
    expect(screen.getByText(CODE)).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Close, I saved the codes" }));
    await waitFor(() => expect(screen.queryByText(CODE)).toBeNull());
    expect(where()).toBe(LIST);
    await act(async () => {
      await router.navigate(1);
    });
    await screen.findByRole("dialog", { name: "Issue vouchers" });
    expect(screen.queryByText(CODE)).toBeNull();
    expect(cacheHolds(CODE)).toBe(false);
  });

  test("Back while the issue is on its way: the codes still come, in the sheet", async () => {
    let answer: (v: unknown) => void = () => {};
    api.consoleIssueVouchers.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    const router = mount(LIST);
    const sheet = await openIssue();
    fill(sheet);
    fireEvent.click(issueButton() as HTMLElement);
    await act(async () => {
      await router.navigate(-1);
    });
    expect(screen.getByRole("dialog", { name: "Issue vouchers" })).toBeTruthy();
    await act(async () => answer(issued()));
    await screen.findByRole("dialog", { name: "Issued voucher codes" });
    expect(screen.getByText(CODE)).toBeTruthy();
    await waitFor(() => expect(where()).toBe(`${LIST}?panel=voucher-issue`));
  });

  test("Back on the unconfirmed warning closes it, the list re-reads, and a new issue starts clean", async () => {
    api.consoleIssueVouchers.mockResolvedValue(refused(503, "unavailable"));
    const router = mount(LIST);
    const sheet = await openIssue();
    fill(sheet);
    fireEvent.click(issueButton() as HTMLElement);
    await screen.findByText(/The issue result is not confirmed/);
    const before = api.consoleListVouchers.mock.calls.length;
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The list re-reads: the server may have made vouchers whose codes were lost.
    await waitFor(() => expect(api.consoleListVouchers.mock.calls.length).toBeGreaterThan(before));
    await openIssue();
    expect(screen.queryByText(/The issue result is not confirmed/)).toBeNull();
    expect(issueButton()).toBeTruthy();
  });

  test("I saved the codes closes at once and the list refreshes", async () => {
    await issueCodes();
    const before = api.consoleListVouchers.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "I saved the codes, close" }));
    await waitFor(() => expect(screen.queryByText(CODE)).toBeNull());
    await waitFor(() => expect(api.consoleListVouchers.mock.calls.length).toBeGreaterThan(before));
  });
});

describe("a voucher's page and cancel (RT-1761 W7-4)", () => {
  test("shows the voucher without any code", async () => {
    mount(`${LIST}/${V1}`);
    expect(await screen.findByText("Voucher details")).toBeTruthy();
    expect(screen.getByText(BATCH)).toBeTruthy();
    expect(screen.getByText("A voucher code is never shown after it is issued.")).toBeTruthy();
  });

  test("a malformed id is never sent", async () => {
    mount(`${LIST}/not-an-id`);
    expect(await screen.findByText(/does not exist or is outside your access/)).toBeTruthy();
    expect(api.consoleGetVoucher).not.toHaveBeenCalled();
  });

  test("cancel asks first, naming the voucher; a retry after no answer reuses the key", async () => {
    api.consoleCancelVoucher.mockResolvedValueOnce(refused(503, "unavailable"));
    mount(`${LIST}/${V1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel voucher" }));
    let ask = await screen.findByRole("alertdialog", { name: "Cancel this voucher?" });
    expect(within(ask).getByText("50.00 EGP")).toBeTruthy();
    expect(within(ask).getByText("Maadi")).toBeTruthy();
    expect(within(ask).getByText(/is final/)).toBeTruthy();
    expect(api.consoleCancelVoucher).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole("button", { name: "Confirm cancelling the voucher" }));
    expect(await screen.findByText("The voucher could not be cancelled. Try again.")).toBeTruthy();
    api.consoleGetVoucher.mockResolvedValue(ok(voucher({ status: "cancelled" })));
    fireEvent.click(screen.getByRole("button", { name: "Cancel voucher" }));
    ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Confirm cancelling the voucher" }));
    expect(await screen.findByText("Cancelled")).toBeTruthy();
    const [[id, k1], [, k2]] = api.consoleCancelVoucher.mock.calls;
    expect(id).toBe(V1);
    expect(k1).toMatch(KEY_SHAPE);
    expect(k2).toBe(k1);
    expect(screen.queryByRole("button", { name: "Cancel voucher" })).toBeNull();
  });

  test("a double click on the confirm sends one request", async () => {
    let answer: (v: unknown) => void = () => {};
    api.consoleCancelVoucher.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount(`${LIST}/${V1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel voucher" }));
    const confirm = within(await screen.findByRole("alertdialog")).getByRole("button", {
      name: "Confirm cancelling the voucher",
    });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await act(async () => answer(ok({ voucher: voucher(), already_cancelled: true })));
    expect(api.consoleCancelVoucher).toHaveBeenCalledTimes(1);
  });

  test("a 403 on cancel shows the classic refusal and keeps the voucher as read", async () => {
    api.consoleCancelVoucher.mockResolvedValue(refused(403, "forbidden"));
    mount(`${LIST}/${V1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel voucher" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm cancelling the voucher",
      }),
    );
    expect(await screen.findByText("You cannot cancel this voucher.")).toBeTruthy();
    expect(screen.getByText(REQUEST_ID)).toBeTruthy();
  });

  test("a redeemed voucher (409) shows the classic words and its re-read state", async () => {
    api.consoleCancelVoucher.mockResolvedValue(refused(409, "voucher_already_redeemed"));
    mount(`${LIST}/${V1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel voucher" }));
    api.consoleGetVoucher.mockResolvedValue(ok(voucher({ status: "redeemed" })));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm cancelling the voucher",
      }),
    );
    expect(
      await screen.findByText("This voucher was redeemed, so it cannot be cancelled."),
    ).toBeTruthy();
    expect(await screen.findByText("Redeemed")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel voucher" })).toBeNull();
    // A terminal answer drops the key: the next cancel (if any) would mint a new one.
    expect(api.consoleCancelVoucher).toHaveBeenCalledTimes(1);
  });

  test("the cancel answer stays when the re-read fails", async () => {
    api.consoleCancelVoucher.mockResolvedValue(refused(409, "voucher_already_redeemed"));
    mount(`${LIST}/${V1}`);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel voucher" }));
    api.consoleGetVoucher.mockResolvedValue(refused(500, "internal"));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm cancelling the voucher",
      }),
    );
    expect(
      await screen.findByText("This voucher was redeemed, so it cannot be cancelled."),
    ).toBeTruthy();
    expect(await screen.findByText("The voucher could not be loaded.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
