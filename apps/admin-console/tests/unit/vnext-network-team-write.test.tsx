import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { networkCopyFor } from "@/next/network/copy";
import {
  type Actor,
  accessChoices,
  canEditMember,
  canRevokeMember,
  defaultAccess,
  roleChoices,
  updateBody,
} from "@/next/network/memberWriteLogic";
import NetworkPage from "@/next/pages/NetworkPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1797 (N4) the Team writes of the Stores & team workspace: invite (`?panel=member-invite`,
 * through `submitInvite`), edit role and store access (`?panel=member-edit&sel=`) and revoke (a
 * confirm in the inspector), on the classic membership commands with the classic bodies (D7).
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

const listStores = vi.fn();
const readStore = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
  readStore: (...a: unknown[]) => readStore(...a),
}));
const listMembers = vi.fn();
const createInvitation = vi.fn();
const updateMembership = vi.fn();
const revokeMembership = vi.fn();
const refreshSession = vi.fn(async () => ({ status: 200 }));
vi.mock("@/lib/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/client")>()),
  listMembers: (...a: unknown[]) => listMembers(...a),
  createInvitation: (...a: unknown[]) => createInvitation(...a),
  updateMembership: (...a: unknown[]) => updateMembership(...a),
  revokeMembership: (...a: unknown[]) => revokeMembership(...a),
  refreshSession: () => refreshSession(),
}));

const ok = (data: unknown) => ({ status: 200, data, error: undefined });
const fail = (status: number) => ({
  status,
  data: undefined,
  error: { error: { code: "x", message: "x", request_id: "req-7" } },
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
const member = (id: string, name: string | null, roleCode: string, extra: object = {}) => ({
  membership_id: id,
  user: { id: `u-${id}`, email: `${id}@example.test`, display_name: name },
  role_code: roleCode,
  store_access_kind: "all",
  revoked_at: null,
  ...extra,
});

let signOut = vi.fn();
let limited = false;
let me = "u-m1";
const MY_STORES = [
  { id: S1, name: "Downtown" },
  { id: S2, name: "فرع المعادي" },
];
function adapter(paths: string[] = ["/stores", "/operators", "/devices"]): VNextAdapter {
  return {
    userId: me,
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Nile Mart",
    scope: { storeId: null, storeName: null, kind: "tenant", limited, accessCount: null },
    allowedPaths: new Set(paths),
    destinations: [],
    useStores: () => ({
      rows: limited ? MY_STORES.slice(0, 1) : MY_STORES,
      state: "ready",
      retry: () => {},
    }),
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

const MEMBERS = [
  member("m1", "Salma", "owner"),
  member("m2", "Karim", "store_manager", {
    store_access_kind: "specific",
    accessible_store_ids: [S1],
  }),
  member("m3", null, "mystery_role"),
  member("m4", "Old", "store_staff", { revoked_at: "2026-12-01T00:00:00Z" }),
  member("m5", "Nour", "owner"),
];

const result = (status: number, code?: string, headers: Record<string, string> = {}) => ({
  status,
  data: undefined,
  error: code ? { error: { code, request_id: "req-9" } } : undefined,
  headers: new Headers(headers),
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
  limited = false;
  me = "u-m1";
  signOut = vi.fn();
  listStores.mockReset();
  listStores.mockResolvedValue(ok(ROSTER));
  readStore.mockReset();
  listMembers.mockReset();
  listMembers.mockResolvedValue(ok(MEMBERS));
  createInvitation.mockReset();
  updateMembership.mockReset();
  revokeMembership.mockReset();
  refreshSession.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setLocale("en");
});

const dialog = () => screen.getByRole("dialog");
/** A linked sheet takes its own history entry once the page settles (RT-1744), so it mounts again. */
async function linkedSheet(path: string) {
  const router = mount(path);
  await screen.findByRole("dialog");
  await act(() => new Promise((r) => setTimeout(r, 100)));
  await screen.findByRole("dialog");
  return router;
}
const inDialog = () => within(dialog());
const send = () => fireEvent.click(inDialog().getByRole("button", { name: "Send invitation" }));
// An organization role keeps all stores (RT-1811), so a filled invite can be sent as is.
function fillInvite(email = "new@nile.test", roleCode = "tenant_admin") {
  fireEvent.change(inDialog().getByLabelText("Email", { exact: false }), {
    target: { value: email },
  });
  fireEvent.change(inDialog().getByLabelText("Role", { exact: false }), {
    target: { value: roleCode },
  });
}

const ACTOR: Actor = { userId: "u-m1", role: "owner", limited: false };
const row = (roleCode: string, extra: object = {}) => ({
  membershipId: "x",
  userId: "u-x",
  email: "x@example.test",
  displayName: null,
  roleCode,
  storeAccessKind: "all" as const,
  accessibleStoreIds: [],
  revoked: false,
  ...extra,
});

describe("logic (client mirror of the membership hierarchy)", () => {
  test("only an owner offers the owner role (D2)", () => {
    expect(roleChoices(ACTOR)).toEqual(["owner", "tenant_admin", "store_manager", "store_staff"]);
    expect(roleChoices({ ...ACTOR, role: "tenant_admin" })).not.toContain("owner");
  });
  test("an owner has all stores (D5a); a limited actor never grants all", () => {
    expect(accessChoices(ACTOR, "owner")).toEqual(["all"]);
    expect(accessChoices({ ...ACTOR, limited: true }, "store_staff")).toEqual(["specific"]);
    expect(accessChoices(ACTOR, "store_staff")).toEqual(["all", "specific"]);
  });
  test("no self edit (D4) but self revoke; only an owner manages an owner; revoked rows are history", () => {
    const admin = { ...ACTOR, role: "tenant_admin" };
    expect(canEditMember(ACTOR, row("store_staff", { userId: "u-m1" }))).toBe(false);
    expect(canRevokeMember(ACTOR, row("owner", { userId: "u-m1" }))).toBe(true);
    expect(canEditMember(admin, row("owner"))).toBe(false);
    expect(canRevokeMember(admin, row("owner"))).toBe(false);
    expect(canEditMember(admin, row("store_staff"))).toBe(true);
    expect(canEditMember(ACTOR, row("store_staff", { revoked: true }))).toBe(false);
    expect(canRevokeMember(ACTOR, row("store_staff", { revoked: true }))).toBe(false);
  });
  test("an unknown role is not sent unless changed; all access carries no store list", () => {
    const r = row("mystery_role");
    expect(updateBody(r, { role: "mystery_role", access: "all", stores: [] })).toEqual({
      store_access_kind: "all",
      store_ids: undefined,
    });
    expect(updateBody(r, { role: "store_staff", access: "specific", stores: [S1] })).toEqual({
      role_code: "store_staff",
      store_access_kind: "specific",
      store_ids: [S1],
    });
  });
});

describe("Arabic counts", () => {
  test("stores outside the grant agree with the number (11 متجرًا, 100 متجر)", () => {
    const ar = networkCopyFor("ar");
    expect(ar.outsideStores(3)).toContain("3 متاجر");
    expect(ar.outsideStores(11)).toContain("11 متجرًا");
    expect(ar.outsideStores(100)).toContain("100 متجر ");
  });
});

describe("invite (?panel=member-invite)", () => {
  test("the Invite button opens the sheet; 201 sends the classic body with a key, toasts, re-reads", async () => {
    createInvitation.mockResolvedValue(result(201));
    mount("/next/network/team");
    fireEvent.click(await screen.findByRole("button", { name: "Invite" }));
    await screen.findByRole("dialog");
    expect(where()).toContain("panel=member-invite");
    fillInvite();
    send();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [body, key] = createInvitation.mock.calls[0];
    expect(body).toEqual({
      email: "new@nile.test",
      role_code: "tenant_admin",
      store_access_kind: "all",
      store_ids: undefined,
    });
    expect(typeof key).toBe("string");
    expect(await screen.findByText("Invitation sent to \u2068new@nile.test\u2069.")).toBeTruthy();
    await waitFor(() => expect(listMembers).toHaveBeenCalledTimes(2));
  });

  test("specific stores send store_ids from the person's own stores", async () => {
    createInvitation.mockResolvedValue(result(201));
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    fireEvent.click(inDialog().getByLabelText("Specific stores"));
    fireEvent.click(inDialog().getByLabelText("Downtown"));
    send();
    await waitFor(() => expect(createInvitation).toHaveBeenCalledOnce());
    expect(createInvitation.mock.calls[0][0]).toMatchObject({
      store_access_kind: "specific",
      store_ids: [S1],
    });
  });

  test("empty email, no role, and specific with no store are said on their fields; nothing is sent", async () => {
    await linkedSheet("/next/network/team?panel=member-invite");
    fireEvent.click(inDialog().getByLabelText("Specific stores"));
    send();
    expect(await inDialog().findByText("Enter an email address.")).toBeTruthy();
    expect(inDialog().getByText("Choose a role.")).toBeTruthy();
    expect(inDialog().getByText("Choose at least one store.")).toBeTruthy();
    expect(createInvitation).not.toHaveBeenCalled();
  });

  test("errors follow the grant that is sent: owner turns a store error off", async () => {
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite("o@nile.test", "store_staff");
    fireEvent.click(inDialog().getByLabelText("Specific stores"));
    send();
    expect(await inDialog().findByText("Choose at least one store.")).toBeTruthy();
    fireEvent.change(inDialog().getByLabelText("Role", { exact: false }), {
      target: { value: "owner" },
    });
    await waitFor(() => expect(inDialog().queryByText("Choose at least one store.")).toBeNull());
  });

  test("an owner invite has all stores only (D5a)", async () => {
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite("o@nile.test", "owner");
    const specific = inDialog().getByLabelText("Specific stores") as HTMLInputElement;
    expect(specific.disabled).toBe(true);
    expect(inDialog().getByText("An owner always has access to all stores.")).toBeTruthy();
  });

  test("an organization admin is not offered the owner role (D2)", async () => {
    role = "tenant_admin";
    await linkedSheet("/next/network/team?panel=member-invite");
    const select = inDialog().getByLabelText("Role", { exact: false }) as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).not.toContain("owner");
    expect(values).toContain("tenant_admin");
  });

  test("a store-limited admin cannot grant all stores and sees only their own stores", async () => {
    role = "tenant_admin";
    limited = true;
    await linkedSheet("/next/network/team?panel=member-invite");
    expect((inDialog().getByLabelText("All stores") as HTMLInputElement).disabled).toBe(true);
    expect(inDialog().getByLabelText("Downtown")).toBeTruthy();
    expect(inDialog().queryByLabelText("فرع المعادي")).toBeNull();
  });

  test.each([
    [403, "forbidden", "You do not have permission to invite"],
    [409, "pending_invitation", "already pending"],
    [409, "idempotency_key_conflict", "could not be completed"],
  ])("%i %s stays on the sheet with the request id", async (status, code, words) => {
    createInvitation.mockResolvedValue(result(status, code));
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    const line = await inDialog().findByRole("alert");
    expect(line.textContent).toMatch(new RegExp(words, "i"));
    expect(line.textContent).toContain("req-9");
  });

  test("400 validation is said on the email field", async () => {
    createInvitation.mockResolvedValue(result(400, "validation_error"));
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    expect(await inDialog().findByText("Check the invitation details and try again.")).toBeTruthy();
  });

  test("401 precondition is the select-organization warning, never a sign-out", async () => {
    createInvitation.mockResolvedValue(result(401));
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    expect((await inDialog().findByRole("alert")).textContent).toContain("Select a tenant");
    expect(signOut).not.toHaveBeenCalled();
  });

  test("401 with a failed refresh signs out", async () => {
    createInvitation.mockResolvedValue(result(401));
    refreshSession.mockResolvedValueOnce({ status: 401 });
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
  });

  test("a double click sends one invitation", async () => {
    let answer: (v: unknown) => void = () => {};
    createInvitation.mockImplementation(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    send();
    await waitFor(() => expect(createInvitation).toHaveBeenCalledOnce());
    await act(async () => answer(result(201)));
  });

  test("no answer: a second Send of the same invitation reuses the key", async () => {
    createInvitation.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(result(201));
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    await inDialog().findByRole("alert");
    expect(inDialog().getByText(/may already have been sent/)).toBeTruthy();
    send();
    await waitFor(() => expect(createInvitation).toHaveBeenCalledTimes(2));
    expect(createInvitation.mock.calls[1][1]).toBe(createInvitation.mock.calls[0][1]);
  });

  test("425 shows the countdown and retries with the same key", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    createInvitation
      .mockResolvedValueOnce(result(425, undefined, { "Retry-After": "3" }))
      .mockResolvedValue(result(201));
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    expect(await inDialog().findByRole("button", { name: /Retrying in 3s/ })).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await waitFor(() => expect(createInvitation).toHaveBeenCalledTimes(2));
    expect(createInvitation.mock.calls[1][1]).toBe(createInvitation.mock.calls[0][1]);
  });

  test("an organization switch during the 425 wait stops the retry: no second call, no success", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    createInvitation.mockResolvedValue(result(425, undefined, { "Retry-After": "3" }));
    const router = await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite();
    send();
    await inDialog().findByRole("button", { name: /Retrying in 3s/ });
    tenant = "t2";
    router.rerender();
    await waitFor(() => expect(where()).not.toContain("panel="));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(createInvitation).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Invitation sent/)).toBeNull();
  });

  test("staff get no Team tab, so a linked invite never opens", async () => {
    role = "store_staff";
    mount("/next/network/team?panel=member-invite");
    await screen.findByText("Only an owner or an organization admin can see the team.");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("edit (?panel=member-edit&sel=)", () => {
  test("Edit opens the sheet prefilled; Save sends the classic body and toasts", async () => {
    updateMembership.mockResolvedValue({ status: 200, data: {}, error: undefined });
    mount("/next/network/team?sel=m2");
    fireEvent.click(await screen.findByRole("button", { name: "Edit role and stores" }));
    await screen.findByRole("dialog");
    expect(where()).toContain("panel=member-edit");
    expect(where()).toContain("sel=m2");
    expect((inDialog().getByLabelText("Downtown") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(inDialog().getByLabelText("فرع المعادي"));
    fireEvent.click(inDialog().getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMembership).toHaveBeenCalledOnce());
    expect(updateMembership).toHaveBeenCalledWith("m2", {
      role_code: "store_manager",
      store_access_kind: "specific",
      store_ids: [S1, S2],
    });
    expect(await screen.findByText("Role and store access saved.")).toBeTruthy();
  });

  test("an unchanged grant cannot be saved", async () => {
    await linkedSheet("/next/network/team?sel=m2&panel=member-edit");
    const saveBtn = inDialog().getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(inDialog().getByText("Change the role or stores to save.")).toBeTruthy();
  });

  test("a 404 says not found and locks; a 403 is the generic refusal with the request id", async () => {
    updateMembership.mockResolvedValueOnce(fail(404));
    await linkedSheet("/next/network/team?sel=m2&panel=member-edit");
    fireEvent.change(inDialog().getByLabelText("Role", { exact: false }), {
      target: { value: "store_staff" },
    });
    fireEvent.click(inDialog().getByRole("button", { name: "Save changes" }));
    expect((await inDialog().findByRole("alert")).textContent).toContain(
      "This member could not be found.",
    );
    expect(
      (inDialog().getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  test("a hierarchy 403 is the generic refusal with the request id", async () => {
    updateMembership.mockResolvedValueOnce(fail(403));
    await linkedSheet("/next/network/team?sel=m2&panel=member-edit");
    fireEvent.change(inDialog().getByLabelText("Role", { exact: false }), {
      target: { value: "store_staff" },
    });
    fireEvent.click(inDialog().getByRole("button", { name: "Save changes" }));
    const line = await inDialog().findByRole("alert");
    expect(line.textContent).toContain("You do not have permission");
    expect(line.textContent).toContain("req-7");
  });

  test("an owner row forces all stores when the role becomes owner", async () => {
    updateMembership.mockResolvedValue({ status: 200, data: {}, error: undefined });
    await linkedSheet("/next/network/team?sel=m2&panel=member-edit");
    fireEvent.change(inDialog().getByLabelText("Role", { exact: false }), {
      target: { value: "owner" },
    });
    fireEvent.click(inDialog().getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMembership).toHaveBeenCalledOnce());
    expect(updateMembership.mock.calls[0][1]).toEqual({
      role_code: "owner",
      store_access_kind: "all",
      store_ids: undefined,
    });
  });

  test("an unknown role is shown and kept: only the store access is sent", async () => {
    updateMembership.mockResolvedValue({ status: 200, data: {}, error: undefined });
    await linkedSheet("/next/network/team?sel=m3&panel=member-edit");
    expect(inDialog().getByText("Unknown role: kept unless you choose another.")).toBeTruthy();
    fireEvent.click(inDialog().getByLabelText("Specific stores"));
    fireEvent.click(inDialog().getByLabelText("Downtown"));
    fireEvent.click(inDialog().getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(updateMembership).toHaveBeenCalledOnce());
    expect(updateMembership.mock.calls[0][1]).toEqual({
      store_access_kind: "specific",
      store_ids: [S1],
    });
  });

  test("no self edit (D4): one's own row has no Edit, and a linked edit does not open", async () => {
    mount("/next/network/team?sel=m1&panel=member-edit");
    const insp = await screen.findByRole("complementary");
    expect(within(insp).queryByRole("button", { name: "Edit role and stores" })).toBeNull();
    expect(within(insp).getByText("You cannot change your own role or store access.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a store-limited admin editing an all-stores member is told it can only be narrowed", async () => {
    role = "tenant_admin";
    limited = true;
    me = "u-m2";
    await linkedSheet("/next/network/team?sel=m3&panel=member-edit");
    expect(
      inDialog().getByText(
        "This person has access to all stores. You can only narrow it to stores you have access to.",
      ),
    ).toBeTruthy();
  });

  test("stores the editor cannot grant can be removed in one press", async () => {
    role = "tenant_admin";
    limited = true;
    me = "u-m9";
    listMembers.mockResolvedValue(
      ok([
        ...MEMBERS,
        member("m6", "Hana", "store_staff", {
          store_access_kind: "specific",
          accessible_store_ids: [S1, S3],
        }),
      ]),
    );
    updateMembership.mockResolvedValue({ status: 200, data: {}, error: undefined });
    await linkedSheet("/next/network/team?sel=m6&panel=member-edit");
    fireEvent.click(inDialog().getByRole("button", { name: "Remove the stores you cannot grant" }));
    await waitFor(() =>
      expect(
        inDialog().queryByRole("button", { name: "Remove the stores you cannot grant" }),
      ).toBeNull(),
    );
    fireEvent.click(inDialog().getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(updateMembership).toHaveBeenCalledWith("m6", {
        role_code: "store_staff",
        store_access_kind: "specific",
        store_ids: [S1],
      }),
    );
  });

  test("an organization admin cannot edit or revoke an owner", async () => {
    role = "tenant_admin";
    me = "u-m2";
    mount("/next/network/team?sel=m5");
    const insp = await screen.findByRole("complementary");
    expect(within(insp).queryByRole("button", { name: "Edit role and stores" })).toBeNull();
    expect(within(insp).queryByRole("button", { name: "Revoke membership" })).toBeNull();
    expect(within(insp).getByText("Only an owner can change an owner's membership.")).toBeTruthy();
  });

  test("a revoked membership offers nothing", async () => {
    mount("/next/network/team?sel=m4");
    const insp = await screen.findByRole("complementary");
    expect(within(insp).queryByRole("button")).toBeTruthy(); // close only
    expect(within(insp).queryByRole("button", { name: "Revoke membership" })).toBeNull();
    expect(within(insp).queryByRole("button", { name: "Edit role and stores" })).toBeNull();
  });
});

describe("revoke (inspector confirm)", () => {
  test("the confirm names the person and says it cannot be undone; 204 toasts and closes", async () => {
    revokeMembership.mockResolvedValue({ status: 204, data: undefined, error: undefined });
    mount("/next/network/team?sel=m2");
    const insp = await screen.findByRole("complementary");
    fireEvent.click(within(insp).getByRole("button", { name: "Revoke membership" }));
    const confirm = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    expect(confirm.textContent).toContain("\u2068Karim\u2069 loses access");
    expect(confirm.textContent).toContain("cannot be undone");
    fireEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(revokeMembership).toHaveBeenCalledWith("m2"));
    expect((await screen.findAllByText(/Membership revoked\./)).length).toBeGreaterThan(0);
    await waitFor(() => expect(where()).not.toContain("sel="));
    // The inspector it was pressed in is gone: focus lands on the Team heading, not <body>.
    await waitFor(() => expect(document.activeElement?.id).toBe("d-net-team-h"));
  });

  test("self revoke is allowed and says the person loses their own access", async () => {
    mount("/next/network/team?sel=m1");
    const insp = await screen.findByRole("complementary");
    fireEvent.click(within(insp).getByRole("button", { name: "Revoke membership" }));
    const confirm = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    expect(confirm.textContent).toContain("You lose access to this organization");
  });

  test("a self revoke re-reads the active context, so access ends at once", async () => {
    revokeMembership.mockResolvedValue({ status: 204, data: undefined, error: undefined });
    const spy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    try {
      mount("/next/network/team?sel=m1");
      const insp = await screen.findByRole("complementary");
      fireEvent.click(within(insp).getByRole("button", { name: "Revoke membership" }));
      const confirm = await screen
        .findByRole("alertdialog")
        .catch(() => screen.getByRole("dialog"));
      fireEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
      await waitFor(() =>
        expect(spy).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["activeContext"] })),
      );
    } finally {
      spy.mockRestore();
    }
  });

  test("revoking someone else leaves the active context alone", async () => {
    revokeMembership.mockResolvedValue({ status: 204, data: undefined, error: undefined });
    const spy = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    try {
      mount("/next/network/team?sel=m2");
      const insp = await screen.findByRole("complementary");
      fireEvent.click(within(insp).getByRole("button", { name: "Revoke membership" }));
      const confirm = await screen
        .findByRole("alertdialog")
        .catch(() => screen.getByRole("dialog"));
      fireEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
      expect((await screen.findAllByText(/Membership revoked\./)).length).toBeGreaterThan(0);
      expect(spy).not.toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ["activeContext"] }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  test("a failed revoke line does not follow the selection to another member", async () => {
    revokeMembership.mockResolvedValue(fail(403));
    const router = mount("/next/network/team?sel=m2");
    const insp = await screen.findByRole("complementary");
    fireEvent.click(within(insp).getByRole("button", { name: "Revoke membership" }));
    const confirm = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    fireEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
    expect((await within(insp).findByRole("alert")).textContent).toContain("req-7");
    await act(() => router.navigate("/next/network/team?sel=m3"));
    const next = await screen.findByRole("complementary");
    await waitFor(() => expect(within(next).queryByText(/req-7/)).toBeNull());
  });

  test("a 403 (last owner) stays in the inspector with the request id", async () => {
    revokeMembership.mockResolvedValue(fail(403));
    mount("/next/network/team?sel=m1");
    const insp = await screen.findByRole("complementary");
    fireEvent.click(within(insp).getByRole("button", { name: "Revoke membership" }));
    const confirm = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    fireEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
    const line = await within(insp).findByRole("alert");
    expect(line.textContent).toContain("req-7");
    expect(where()).toContain("sel=m1");
  });
});

describe("RT-1811 least privilege, role help and store names", () => {
  test("a store role starts on specific stores; an organization role keeps all", () => {
    expect(defaultAccess(ACTOR, "store_manager")).toBe("specific");
    expect(defaultAccess(ACTOR, "store_staff")).toBe("specific");
    expect(defaultAccess(ACTOR, "tenant_admin")).toBe("all");
    expect(defaultAccess(ACTOR, "owner")).toBe("all");
    expect(defaultAccess({ ...ACTOR, limited: true }, "tenant_admin")).toBe("specific");
  });

  test("inviting a store role cannot be sent until a store is chosen (AC1)", async () => {
    createInvitation.mockResolvedValue(result(201));
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite("m@nile.test", "store_manager");
    expect((inDialog().getByLabelText("Specific stores") as HTMLInputElement).checked).toBe(true);
    send();
    expect(await inDialog().findByText("Choose at least one store.")).toBeTruthy();
    expect(createInvitation).not.toHaveBeenCalled();
    fireEvent.click(inDialog().getByLabelText("Downtown"));
    send();
    await waitFor(() => expect(createInvitation).toHaveBeenCalledOnce());
    expect(createInvitation.mock.calls[0][0]).toMatchObject({
      role_code: "store_manager",
      store_access_kind: "specific",
      store_ids: [S1],
    });
  });

  test("changing to an organization role restores all stores; back to a store role narrows again", async () => {
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite("m@nile.test", "store_staff");
    const all = () => inDialog().getByLabelText("All stores") as HTMLInputElement;
    expect(all().checked).toBe(false);
    fillInvite("m@nile.test", "tenant_admin");
    expect(all().checked).toBe(true);
    fillInvite("m@nile.test", "store_staff");
    expect(all().checked).toBe(false);
  });

  test("stores already chosen are kept when the role becomes an organization role", async () => {
    await linkedSheet("/next/network/team?panel=member-invite");
    fillInvite("m@nile.test", "store_staff");
    fireEvent.click(inDialog().getByLabelText("Downtown"));
    fillInvite("m@nile.test", "tenant_admin");
    expect((inDialog().getByLabelText("Specific stores") as HTMLInputElement).checked).toBe(true);
    expect((inDialog().getByLabelText("Downtown") as HTMLInputElement).checked).toBe(true);
  });

  test("the store list reads as a phrase: first name, then how many more", () => {
    expect(networkCopyFor("en").accessFirst("Downtown", 0)).toBe("\u2068Downtown\u2069");
    expect(networkCopyFor("en").accessFirst("Downtown", 2)).toBe("\u2068Downtown\u2069 and 2 more");
    const ar = networkCopyFor("ar");
    expect(ar.accessFirst("وسط البلد", 1)).toBe("\u2068وسط البلد\u2069 ومتجر واحد آخر");
    expect(ar.accessFirst("وسط البلد", 2)).toBe("\u2068وسط البلد\u2069 ومتجران آخران");
    expect(ar.accessFirst("وسط البلد", 3)).toBe("\u2068وسط البلد\u2069 و3 متاجر أخرى");
    // A Latin store name is isolated, so the Arabic phrase keeps its own direction.
    expect(ar.accessFirst("Downtown", 2)).toBe("\u2068Downtown\u2069 ومتجران آخران");
  });

  test("the picker says in one line what the chosen role may do", async () => {
    await linkedSheet("/next/network/team?panel=member-invite");
    const c = networkCopyFor("en");
    fillInvite("m@nile.test", "store_manager");
    expect(inDialog().getByText(c.roleHelp.store_manager as string)).toBeTruthy();
    fillInvite("m@nile.test", "tenant_admin");
    const help = inDialog().getByText(c.roleHelp.tenant_admin as string);
    // Tied to the role select, so a screen reader hears it with the field.
    const select = inDialog().getByLabelText("Role", { exact: false });
    expect(help.id).not.toBe("");
    expect(select.getAttribute("aria-describedby") ?? "").toContain(help.id);
  });

  test("the team table names a member's store (AC3)", async () => {
    mount("/next/network/team");
    const link = await screen.findByRole("link", { name: /Karim/ });
    const tr = link.closest("tr") as HTMLElement;
    await waitFor(() => expect(within(tr).getByText("\u2068Downtown\u2069")).toBeTruthy());
  });
});
