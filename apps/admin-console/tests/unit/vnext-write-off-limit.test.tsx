import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { writeOffLimitCopyFor } from "@/next/org/writeOffLimitCopy";
import OrgPage from "@/next/pages/OrgPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-30 Organization > Write-off approval: the owner changes the shop's limit among three choices
 * with a reason; everybody else reads it. The PUT has no key, so after a lost answer the setting is
 * read again and nothing is resent.
 */
const c = writeOffLimitCopyFor("en");
// The sheet is named by its title, then the organization under it.
const SHEET = /^Change the rule/;

let role: string | null = "owner";
let platformAdmin = false;
const refresh = vi.fn(async () => {});
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    refresh,
    context: {
      user: { id: "me", is_platform_admin: platformAdmin },
      active_tenant: { id: "t1", name: "Nile Demo Retail" },
      active_store: null,
      active_role_code: role,
    },
  }),
}));
// A short timeout, so a read that never answers gives up inside the test.
vi.mock("@/lib/writeTimeout", async (actual) => ({
  ...(await actual<typeof import("@/lib/writeTimeout")>()),
  WRITE_TIMEOUT_MS: 200,
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map() }));

const api = vi.hoisted(() => ({ read: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/write-off-queries", () => ({
  getWriteOffLimit: api.read,
  setWriteOffLimit: api.put,
}));

function adapter(): VNextAdapter {
  return {
    userId: "me",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "Owner",
    tenantName: "Nile Demo Retail",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(["/settings"]),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (x) => x,
    salesAsk: null,
  };
}

function mount() {
  const client = createQueryClient();
  const router = createMemoryRouter(
    [
      {
        element: <Outlet />,
        children: [{ path: "/next/org/:view?/:item?", element: <OrgPage /> }],
      },
    ],
    { initialEntries: ["/next/org/write-offs"] },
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
  return client;
}

const setting = (over: object = {}) => ({
  mode: "limit",
  limitAmount: "0.0000",
  isDefault: true,
  reason: null,
  changedAt: null,
  changedBy: null,
  ...over,
});
const changed = (over: object = {}) =>
  setting({
    limitAmount: "750.0000",
    isDefault: false,
    reason: "Small breakages",
    changedAt: "2026-12-20T08:00:00Z",
    changedBy: "0190f000-0000-7000-8000-0000000007b1",
    ...over,
  });
const ok = (data: unknown) => ({ status: 200, data, error: undefined });
const refused = (status: number, code: string) => ({
  status,
  data: undefined,
  error: { error: { code, request_id: "0190f000-0000-7000-8000-0000000007e1" } },
});

const openButton = () => screen.findByRole("button", { name: c.change });
const dialog = () => screen.getByRole("dialog", { name: SHEET });
const pick = (name: string) => fireEvent.click(within(dialog()).getByRole("radio", { name }));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(within(dialog()).getByRole("textbox", { name: label }), { target: { value } });
const review = () => fireEvent.click(within(dialog()).getByRole("button", { name: c.review }));
const confirm = async () => {
  const ask = await screen.findByRole("alertdialog", { name: c.confirmTitle });
  fireEvent.click(within(ask).getByRole("button", { name: c.confirm }));
};

async function openSheet() {
  const button = await openButton();
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  await screen.findByRole("dialog", { name: SHEET });
}

beforeEach(() => {
  setLocale("en");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  platformAdmin = false;
  api.read.mockReset();
  api.put.mockReset();
  refresh.mockClear();
  api.read.mockResolvedValue(ok(setting()));
});
afterEach(cleanup);

describe("write-off limit view", () => {
  test("a shop that never chose reads as every write-off needing approval", async () => {
    mount();
    expect(await screen.findByText(c.every)).toBeTruthy();
    expect(screen.getByText(c.neverChanged)).toBeTruthy();
    expect(screen.getByText(c.notInConsole)).toBeTruthy();
  });

  test.each([
    ["a tenant admin", "tenant_admin", false],
    ["Retail Tower staff who are not members", null, true],
  ])("%s reads it and cannot change it", async (_, as, staff) => {
    role = as;
    platformAdmin = staff;
    mount();
    expect(await screen.findByText(c.every)).toBeTruthy();
    expect(screen.getByText(c.ownerOnly)).toBeTruthy();
    expect(screen.queryByRole("button", { name: c.change })).toBeNull();
  });

  test("staff who are the owner by their own membership can change it", async () => {
    platformAdmin = true;
    mount();
    expect(await openButton()).toBeTruthy();
  });

  test("a failed read shows no rule, and the change stays off", async () => {
    api.read.mockResolvedValue(refused(500, "internal"));
    mount();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(c.every)).toBeNull();
    expect(((await openButton()) as HTMLButtonElement).disabled).toBe(true);
  });

  test("an amount is sent with its reason, after the change is confirmed", async () => {
    api.put.mockResolvedValue(ok(changed()));
    mount();
    await openSheet();
    pick(c.above);
    type(/^Amount/, "750");
    type(c.reason, " Small breakages ");
    review();
    await confirm();
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0][0]).toEqual({
      mode: "limit",
      limitAmount: "750",
      reason: "Small breakages",
    });
    expect((await screen.findAllByText(c.saved)).length).toBeGreaterThan(0);
  });

  test.each([
    ["no approval", c.none, { mode: "none", reason: "Own stock" }],
    ["every write-off", c.every, { mode: "limit", limitAmount: "0", reason: "Own stock" }],
  ])("%s sends its own body", async (_, label, body) => {
    api.read.mockResolvedValue(ok(changed()));
    api.put.mockResolvedValue(ok(setting({ isDefault: false })));
    mount();
    await openSheet();
    pick(label);
    type(c.reason, "Own stock");
    review();
    await confirm();
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(api.put.mock.calls[0][0]).toEqual(body);
  });

  test("a typed zero and a missing reason are refused before anything is sent", async () => {
    mount();
    await openSheet();
    pick(c.above);
    type(/^Amount/, "0");
    review();
    expect(within(dialog()).getByText(c.errors.amountZero)).toBeTruthy();
    expect(within(dialog()).getByText(c.errors.reasonRequired)).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
  });

  test("sending the saved rule again is off, with the reason why", async () => {
    api.read.mockResolvedValue(ok(changed()));
    mount();
    await openSheet();
    expect(within(dialog()).getByText(c.sameChoice)).toBeTruthy();
    const button = within(dialog()).getByRole("button", { name: c.review });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  test("a rule changed by someone else is shown, not overwritten unseen", async () => {
    mount();
    await openSheet();
    pick(c.none);
    type(c.reason, "Own stock");
    api.read.mockResolvedValue(ok(changed()));
    review();
    expect(await within(dialog()).findByText(c.changedMeanwhile)).toBeTruthy();
    expect(screen.queryByRole("alertdialog", { name: c.confirmTitle })).toBeNull();
    expect(api.put).not.toHaveBeenCalled();
  });

  test("a sheet opened before someone else's change does not block choosing the old rule", async () => {
    const none = changed({ mode: "none", limitAmount: null });
    api.read.mockResolvedValue(ok(none));
    const client = mount();
    await openSheet();
    api.read.mockResolvedValue(ok(changed()));
    await client.refetchQueries();
    type(c.reason, "Own stock");
    const button = within(dialog()).getByRole("button", { name: c.review });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    review();
    expect(await within(dialog()).findByText(c.changedMeanwhile)).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
  });

  test("nothing is sent when the rule cannot be read again", async () => {
    mount();
    await openSheet();
    pick(c.none);
    type(c.reason, "Own stock");
    api.read.mockResolvedValue(refused(500, "internal"));
    review();
    expect(await within(dialog()).findByText(c.rereadFailed)).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();
  });

  async function sendNone() {
    mount();
    await openSheet();
    pick(c.none);
    type(c.reason, "Own stock");
    review();
    await confirm();
  }

  test("a lost answer that had saved is found by reading, and never resent", async () => {
    api.put.mockImplementation(async () => {
      api.read.mockResolvedValue(
        ok(changed({ mode: "none", limitAmount: null, reason: "Own stock" })),
      );
      throw new Error("offline");
    });
    await sendNone();
    expect((await screen.findAllByText(c.saved)).length).toBeGreaterThan(0);
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  test("a 5xx whose read shows the old rule says so and keeps it on screen", async () => {
    api.put.mockResolvedValue(refused(503, "unavailable"));
    await sendNone();
    expect(await within(dialog()).findByText(c.notSaved)).toBeTruthy();
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  test("a lost answer after someone else's change shows their rule in the sheet", async () => {
    api.put.mockImplementation(async () => {
      api.read.mockResolvedValue(ok(changed()));
      throw new Error("offline");
    });
    await sendNone();
    expect(await within(dialog()).findByText(c.notSaved)).toBeTruthy();
    expect(within(dialog()).getByText(c.above)).toBeTruthy();
    expect(within(dialog()).getByText(/750/)).toBeTruthy();
  });

  test("a rule someone else had just saved is not called this person's save", async () => {
    api.put.mockResolvedValue(
      ok(changed({ mode: "none", limitAmount: null, reason: "Their reason" })),
    );
    await sendNone();
    expect(await within(dialog()).findByText(c.alreadySet)).toBeTruthy();
  });

  test.each([
    ["refused", async () => refused(500, "internal")],
    ["never answered", () => new Promise<never>(() => {})],
  ])("a lost answer with the read %s shows no rule as the saved one", async (_, read) => {
    api.put.mockImplementation(async () => {
      api.read.mockImplementation(read);
      throw new Error("offline");
    });
    await sendNone();
    expect(await within(dialog()).findByText(c.unknown)).toBeTruthy();
    fireEvent.click(within(dialog()).getByRole("button", { name: c.cancel }));
    fireEvent.click(screen.getByRole("button", { name: c.discard }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(c.neverChanged)).toBeNull();
  });

  test.each([
    [403, "write_off_limit_owner_only", c.ownerOnly, 1],
    [429, "rate_limited", c.rateLimited, 0],
  ])("a %i is said in words", async (status, code, words, reads) => {
    api.put.mockResolvedValue(refused(status, code));
    await sendNone();
    expect(await within(dialog()).findByText(words)).toBeTruthy();
    // The owner-only refusal also reads the membership again.
    expect(refresh).toHaveBeenCalledTimes(reads);
  });

  test("Arabic and English have the same words, and Arabic never says «الفرع»", () => {
    const ar = writeOffLimitCopyFor("ar");
    expect(Object.keys(ar).sort()).toEqual(Object.keys(c).sort());
    expect(Object.keys(ar.errors).sort()).toEqual(Object.keys(c.errors).sort());
    expect(JSON.stringify(ar)).not.toContain("الفرع");
  });
});
