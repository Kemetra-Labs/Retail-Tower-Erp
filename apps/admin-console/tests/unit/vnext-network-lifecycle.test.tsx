import { setLocale } from "@/i18n/locale";
import { initialDraft } from "@/lib/flowTypes";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { issueScopeStores, storeLabel } from "@/next/network/issueScope";
import { isDirtyDraft, orderedActions } from "@/next/network/lifecycleWriteLogic";
import NetworkPage from "@/next/pages/NetworkPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1799 (N5b) the device lifecycle writes on the VNext Device page: revoke, retire, replace and
 * move, each behind the server's impact preview, on the classic flow (`useLifecycleFlow` and the
 * classic `consoleGetDeviceImpact`, `consoleRevokeDevice`, `consoleRetireDevice`,
 * `consoleIssuePairingCode`, moved to `src/lib`). The console decides nothing: the confirm exists
 * only for a verdict that proceeds.
 */

const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const D1 = "0190f000-0000-7000-8000-0000000000d1";
const SHIFT = "0190f000-0000-7000-8000-0000000000b9";
const CODE = "ABCD2345EFGH";

let role = "owner";
let activeStore: { id: string; name: string } | null = null;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Nile Mart" },
      active_store: activeStore,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
}));
const getDevice = vi.fn();
const getImpact = vi.fn();
const revoke = vi.fn();
const retire = vi.fn();
const issue = vi.fn();
const listCodes = vi.fn();
vi.mock("@/lib/device-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/device-queries")>()),
  consoleGetDevice: (...a: unknown[]) => getDevice(...a),
  consoleGetDeviceImpact: (...a: unknown[]) => getImpact(...a),
  consoleRevokeDevice: (...a: unknown[]) => revoke(...a),
  consoleRetireDevice: (...a: unknown[]) => retire(...a),
  consoleIssuePairingCode: (...a: unknown[]) => issue(...a),
  consoleListPairingCodes: (...a: unknown[]) => listCodes(...a),
}));
const getHealth = vi.fn();
vi.mock("@/lib/device-health-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/device-health-queries")>()),
  consoleGetDeviceHealth: (...a: unknown[]) => getHealth(...a),
}));

const ok = (data: unknown, status = 200) => ({ status, data, error: undefined });
const fail = (status: number, code = "x", details?: unknown) => ({
  status,
  data: undefined,
  error: { error: { code, message: "x", request_id: "req-7", ...(details ? { details } : {}) } },
});
const detail = (extra: object = {}) => ({
  deviceId: D1,
  storeId: S1,
  label: "Till 1",
  trustState: "active",
  createdAt: "2026-11-01T08:00:00Z",
  expiresAt: "2099-01-01T00:00:00Z",
  lastSeenAt: null,
  lastSeenSource: null,
  revokedAt: null,
  revokedByUserId: null,
  revokeReason: null,
  retiredAt: null,
  custodyExceptionShiftId: null,
  replacesDeviceId: null,
  replacedByDeviceId: null,
  revokeNote: null,
  retiredByUserId: null,
  retireReason: null,
  ...extra,
});
const impact = (extra: object = {}) => ({
  deviceId: D1,
  action: "revoke",
  revokeReason: "lost",
  trustState: "active",
  verdict: "allowed",
  blockCode: null,
  requires: [],
  openShift: null,
  custodyExceptionShiftId: null,
  cascade: { operatorSessionCount: 2, pendingPairingCodeCount: 1 },
  replacesDeviceId: null,
  replacedByDeviceId: null,
  evaluatedAt: "2026-12-11T10:00:00Z",
  ...extra,
});
const openShift = {
  shiftId: SHIFT,
  source: "cash_up",
  openedAt: "2026-12-11T07:30:00Z",
  openingCashierUserId: null,
  cashFacts: { view: "server_received", receivedCount: 3, lastReceivedAt: "2026-12-11T09:40:00Z" },
};

function adapter(): VNextAdapter {
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Nile Mart",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(["/stores", "/operators", "/devices"]),
    destinations: [],
    useStores: () => ({
      rows: [
        { id: S1, name: "Downtown" },
        { id: S2, name: "فرع المعادي" },
      ],
      state: "ready",
      retry: () => {},
    }),
    changeScope: async () => true,
    signOut: vi.fn(),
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

function mount(path = `/next/network/devices/${D1}`) {
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <Where />
          </>
        ),
        children: [{ path: "/next/network/:view?/:item?", element: <NetworkPage /> }],
      },
    ],
    { initialEntries: [path] },
  );
  setLocale("en");
  const qc = createQueryClient();
  const shell = { adapter: adapter(), workspaces: [], pickScope: async () => true };
  render(
    <QueryClientProvider client={qc}>
      <ShellProvider value={shell}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return router;
}

const where = () => screen.getByTestId("where").textContent ?? "";
const sheet = () => within(screen.getByRole("dialog"));
const actions = async () =>
  within(
    (await screen.findByRole("heading", { name: "Device lifecycle actions" })).closest(
      "section",
    ) as HTMLElement,
  );

async function openAction(name: string) {
  fireEvent.click((await actions()).getByRole("button", { name }));
  await screen.findByRole("dialog");
}

async function toReview() {
  fireEvent.click(sheet().getByRole("button", { name: "Review impact" }));
  await waitFor(() => expect(getImpact).toHaveBeenCalled());
}

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  activeStore = null;
  listStores.mockReset();
  listStores.mockResolvedValue(
    ok([
      { id: S1, code: "DT-01", name: "Downtown", timezone: "Africa/Cairo", is_active: true },
      { id: S2, code: "MA-02", name: "فرع المعادي", timezone: "Asia/Riyadh", is_active: true },
    ]),
  );
  getDevice.mockReset();
  getDevice.mockResolvedValue(ok(detail()));
  getImpact.mockReset();
  getImpact.mockResolvedValue(ok(impact()));
  revoke.mockReset();
  retire.mockReset();
  issue.mockReset();
  listCodes.mockReset();
  listCodes.mockResolvedValue(ok({ items: [], nextCursor: null }));
  getHealth.mockReset();
  getHealth.mockResolvedValue(fail(404));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("pure parts", () => {
  test("actions come from actionsFor(trust), the destructive ones last", () => {
    expect(orderedActions("active")).toEqual(["replace", "move", "revoke", "retire"]);
    expect(orderedActions("revoked")).toEqual(["replace", "move", "retire"]);
    expect(orderedActions("retired")).toEqual([]);
    expect(orderedActions("weird")).toEqual([]);
  });

  test("a draft is dirty only once it differs from where the sheet started", () => {
    const start = initialDraft("replace", S1);
    expect(isDirtyDraft("replace", start, S1)).toBe(false);
    expect(
      isDirtyDraft("replace", { ...start, issue: { ...start.issue, branchName: "x" } }, S1),
    ).toBe(true);
    expect(isDirtyDraft("revoke", { ...initialDraft("revoke", S1), reason: "lost" }, S1)).toBe(
      true,
    );
  });
});

describe("actions on the Device page", () => {
  test("an active device offers four actions; a retired one offers none and says so", async () => {
    mount();
    const region = await actions();
    expect(region.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Replace",
      "Move to another store",
      "Revoke",
      "Retire",
    ]);
    cleanup();
    getDevice.mockResolvedValue(ok(detail({ trustState: "retired" })));
    mount();
    expect(
      await screen.findByText("This device is retired. There are no further actions on it."),
    ).toBeTruthy();
    expect((await actions()).queryAllByRole("button")).toHaveLength(0);
  });
});

describe("revoke", () => {
  test("reasons are grouped security/other and never offer replaced, moved or retired", async () => {
    mount();
    await openAction("Revoke");
    expect(where()).toContain("panel=device-revoke");
    const security = sheet().getByRole("group", { name: "Security events" });
    expect(within(security).getAllByRole("radio")).toHaveLength(3);
    const other = sheet().getByRole("group", { name: "Other reasons" });
    expect(within(other).getAllByRole("radio")).toHaveLength(3);
    for (const gone of [/^replaced$/i, /^moved$/i, /^retired$/i]) {
      expect(sheet().queryByRole("radio", { name: gone })).toBeNull();
    }
    // No reason: the review is not asked for, and the error is on the radios.
    fireEvent.click(sheet().getByRole("button", { name: "Review impact" }));
    expect(await screen.findByText("Choose a reason.")).toBeTruthy();
    expect(getImpact).not.toHaveBeenCalled();
  });

  test("lost: the impact is asked with the reason, the confirm sends the classic body", async () => {
    revoke.mockResolvedValue(ok({ outcome: "revoked", device: detail({ trustState: "revoked" }) }));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    expect(getImpact).toHaveBeenCalledWith(D1, "revoke", "lost");
    expect(await screen.findByText("Allowed by the server.")).toBeTruthy();
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith(D1, { reason: "lost" }));
    expect(await screen.findByText("The device is revoked.")).toBeTruthy();
    // A security revoke offers the replacement; it takes the revoke's history entry.
    getDevice.mockResolvedValue(ok(detail({ trustState: "revoked" })));
    fireEvent.click(sheet().getByRole("button", { name: "Replace this device" }));
    await waitFor(() => expect(where()).toContain("panel=device-replace"));
    expect(await screen.findByRole("dialog", { name: /replace device/i })).toBeTruthy();
  });

  test("a recovery revoke asks for the note, then the acknowledgement, in that order", async () => {
    getImpact.mockResolvedValue(
      ok(
        impact({
          revokeReason: "hardware_failure",
          verdict: "allowed_with_custody_exception",
          requires: ["owner_or_tenant_admin", "note", "acknowledge_custody_exception"],
          openShift,
        }),
      ),
    );
    revoke.mockResolvedValue(ok({ outcome: "revoked", device: detail() }));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Hardware failure" }));
    await toReview();
    const note = await screen.findByRole("textbox", { name: /drawer cash/i });
    const ack = sheet().getByRole("checkbox", { name: /unresolved custody exception/i });
    // The note comes first, then the acknowledgement.
    expect(note.compareDocumentPosition(ack) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    expect(
      await screen.findByText("Required. No personal data or PIN.", { selector: "*" }),
    ).toBeTruthy();
    expect(await screen.findByText("Confirm that you understand before revoking.")).toBeTruthy();
    expect(revoke).not.toHaveBeenCalled();
    fireEvent.change(note, { target: { value: "Screen dead; cash in the safe" } });
    fireEvent.click(sheet().getByRole("checkbox", { name: /unresolved custody exception/i }));
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    await waitFor(() =>
      expect(revoke).toHaveBeenCalledWith(D1, {
        reason: "hardware_failure",
        note: "Screen dead; cash in the safe",
        acknowledgeCustodyException: true,
      }),
    );
  });

  test("forbidden_recovery shows 'needs an owner or tenant admin' and no confirm", async () => {
    role = "store_manager";
    getImpact.mockResolvedValue(
      ok(impact({ revokeReason: "hardware_failure", verdict: "forbidden_recovery", openShift })),
    );
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Hardware failure" }));
    await toReview();
    expect(await screen.findByText(/can only be made by an owner or a tenant admin/)).toBeTruthy();
    expect(sheet().queryByRole("button", { name: "Revoke device" })).toBeNull();
  });

  test("a 403 recovery_revoke_forbidden on the confirm reads the same, with the request id", async () => {
    revoke.mockResolvedValue(fail(403, "recovery_revoke_forbidden"));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    expect(await screen.findByText(/can only be made by an owner or a tenant admin/)).toBeTruthy();
    expect(sheet().getByText("req-7")).toBeTruthy();
  });

  test("a 409 re-renders the review with the server's fresh preview", async () => {
    revoke.mockResolvedValue(
      fail(
        409,
        "impact_changed",
        impact({ verdict: "blocked", blockCode: "unresolved_cash_session" }),
      ),
    );
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    expect(await screen.findByText(/Blocked: this device has an open shift/)).toBeTruthy();
    expect(sheet().queryByRole("button", { name: "Revoke device" })).toBeNull();
    // D4: the force-close next step is the classic link, for an owner.
    expect(
      sheet()
        .getByRole("link", { name: /open shifts/i })
        .getAttribute("href"),
    ).toBe(`/stores/${S1}/open-shifts`);
  });

  test("already_revoked is a success", async () => {
    revoke.mockResolvedValue(ok({ outcome: "already_revoked", device: detail() }));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Stolen" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    expect(
      await screen.findByText("This device was already revoked. Nothing changed."),
    ).toBeTruthy();
  });

  test("the force-close link is not shown to a store manager", async () => {
    role = "store_manager";
    getImpact.mockResolvedValue(
      ok(impact({ verdict: "blocked", blockCode: "unresolved_cash_session", openShift })),
    );
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    expect(await screen.findByText(/Blocked: this device has an open shift/)).toBeTruthy();
    expect(sheet().queryByRole("link", { name: /open shifts/i })).toBeNull();
  });

  test("Escape with a chosen reason asks before dropping it", async () => {
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(where()).toContain("panel=device-revoke");
  });
});

describe("retire", () => {
  test("retiring a revoked device warns about its replacement codes and asks to confirm", async () => {
    getDevice.mockResolvedValue(ok(detail({ trustState: "revoked" })));
    getImpact.mockResolvedValue(
      ok(impact({ action: "retire", revokeReason: null, trustState: "revoked", cascade: null })),
    );
    listCodes.mockResolvedValue(
      ok({
        items: [
          {
            pairingCodeId: "c1",
            kind: "replace",
            storeId: S1,
            terminalId: null,
            terminalLabel: "New till",
            status: "pending",
            replacesDeviceId: D1,
            expiresAt: "2026-12-12T10:00:00Z",
            createdAt: "2026-12-11T10:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    );
    retire.mockResolvedValue(ok({ outcome: "retired", device: detail({ trustState: "retired" }) }));
    mount();
    await openAction("Retire");
    fireEvent.change(sheet().getByRole("textbox", { name: /why is this device retired/i }), {
      target: { value: "End of life" },
    });
    await toReview();
    const box = await screen.findByRole("checkbox", { name: /cancel the replacement codes/i });
    fireEvent.click(sheet().getByRole("button", { name: "Retire device" }));
    expect(
      await screen.findByText("Confirm cancelling the replacement codes to continue."),
    ).toBeTruthy();
    expect(retire).not.toHaveBeenCalled();
    fireEvent.click(box);
    fireEvent.click(sheet().getByRole("button", { name: "Retire device" }));
    await waitFor(() => expect(retire).toHaveBeenCalledWith(D1, "End of life"));
    expect(await screen.findByText("The device is retired.")).toBeTruthy();
  });
});

describe("replace and move follow N5a's code rules", () => {
  async function fillBinding() {
    fireEvent.change(sheet().getByRole("textbox", { name: /store name on receipts/i }), {
      target: { value: "Downtown" },
    });
    fireEvent.change(sheet().getByRole("textbox", { name: /store address on receipts/i }), {
      target: { value: "1 Nile St" },
    });
    fireEvent.change(sheet().getByRole("textbox", { name: /tax registration/i }), {
      target: { value: "123-456-789" },
    });
  }

  test("replace keeps the device's store, sends replacesDeviceId, shows the code once and asks on close", async () => {
    getImpact.mockResolvedValue(ok(impact({ action: "replace", revokeReason: null })));
    issue.mockResolvedValue(
      ok(
        {
          pairingCodeId: "c9",
          kind: "replace",
          code: CODE,
          storeId: S1,
          terminalLabel: "Till 1",
          createdAt: "2026-12-11T10:00:00Z",
          expiresAt: "2026-12-11T11:00:00Z",
        },
        201,
      ),
    );
    mount();
    await openAction("Replace");
    expect(sheet().queryByRole("combobox")).toBeNull();
    expect(sheet().getByText("Downtown")).toBeTruthy();
    await fillBinding();
    await toReview();
    expect(getImpact).toHaveBeenCalledWith(D1, "replace", undefined);
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Issue pairing code" }));
    await waitFor(() =>
      expect(issue).toHaveBeenCalledWith(
        expect.objectContaining({ storeId: S1, replacesDeviceId: D1, branchName: "Downtown" }),
        expect.anything(),
      ),
    );
    expect(await screen.findByText("ABCD-2345-EFGH")).toBeTruthy();
    expect(where()).not.toContain(CODE);
    fireEvent.click(sheet().getByRole("button", { name: /close/i }));
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText("ABCD-2345-EFGH")).toBeNull());
    expect(where()).not.toContain("panel=");
  });

  test("move offers only the other stores; no answer stops and points at the pending codes", async () => {
    getImpact.mockResolvedValue(ok(impact({ action: "move", revokeReason: null })));
    issue.mockRejectedValue(new Error("network"));
    mount();
    await openAction("Move to another store");
    const select = sheet().getByRole("combobox") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(["", S2]);
    fireEvent.change(select, { target: { value: S2 } });
    await fillBinding();
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Issue pairing code" }));
    const view = await screen.findByRole("button", { name: "View pending pairing codes" });
    expect(issue).toHaveBeenCalledOnce();
    fireEvent.click(view);
    await waitFor(() => expect(where()).toBe("/next/network/pairing"));
  });

  test("a done revoke outlives the refetch that no longer offers revoke", async () => {
    revoke.mockResolvedValue(ok({ outcome: "revoked", device: detail({ trustState: "revoked" }) }));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Admin error" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    getDevice.mockResolvedValue(ok(detail({ trustState: "revoked" })));
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    expect(await screen.findByText("The device is revoked.")).toBeTruthy();
    await waitFor(() => expect(getDevice.mock.calls.length).toBeGreaterThan(1));
    await act(async () => {});
    expect(screen.getByText("The device is revoked.")).toBeTruthy();
    // Not a security or recovery reason: no replacement is offered.
    expect(sheet().queryByRole("button", { name: "Replace this device" })).toBeNull();
    fireEvent.click(sheet().getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("held writes, single flight and focus (RT-1744, AC d and f)", () => {
  async function toRevokeConfirm() {
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
  }

  test("a double click on the confirm sends one revoke", async () => {
    let answer: (v: unknown) => void = () => {};
    revoke.mockImplementation(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    await toRevokeConfirm();
    const confirm = sheet().getByRole("button", { name: "Revoke device" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await act(async () => answer(ok({ outcome: "revoked", device: detail() })));
    expect(revoke).toHaveBeenCalledOnce();
  });

  test("Back during the write holds the sheet; a failure brings its entry back", async () => {
    let answer: (v: unknown) => void = () => {};
    revoke.mockImplementation(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    const router = await (async () => {
      const r = mount();
      await openAction("Revoke");
      fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
      await toReview();
      await screen.findByText("Allowed by the server.");
      return r;
    })();
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    await waitFor(() => expect(revoke).toHaveBeenCalled());
    await act(async () => {
      await router.navigate(-1);
    });
    expect(where()).not.toContain("panel=");
    expect(screen.getByRole("dialog")).toBeTruthy();
    await act(async () => answer(fail(500)));
    await waitFor(() => expect(where()).toContain("panel=device-revoke"));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  test("Back during the write, then success: the sheet closes and focus lands on the actions", async () => {
    let answer: (v: unknown) => void = () => {};
    revoke.mockImplementation(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    const router = mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    await waitFor(() => expect(revoke).toHaveBeenCalled());
    await act(async () => {
      await router.navigate(-1);
    });
    getDevice.mockResolvedValue(ok(detail({ trustState: "revoked" })));
    await act(async () => answer(ok({ outcome: "revoked", device: detail() })));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(["d-net-actions-h", "d-net-act-revoke"]).toContain(document.activeElement?.id),
    );
  });

  test("the footer Back returns to the details and focus goes to the step heading", async () => {
    await toRevokeConfirm();
    const back = sheet().getByRole("button", { name: "Back" });
    back.focus();
    fireEvent.click(back);
    await screen.findByRole("radio", { name: "Lost" });
    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe("H3");
      expect(document.activeElement?.textContent).toBe("Step 1 of 3: Details");
    });
  });

  test("a replacement code is gone after Back, Close, then Forward", async () => {
    getImpact.mockResolvedValue(ok(impact({ action: "replace", revokeReason: null })));
    issue.mockResolvedValue(
      ok(
        {
          pairingCodeId: "c9",
          kind: "replace",
          code: CODE,
          storeId: S1,
          terminalLabel: "Till 1",
          createdAt: "2026-12-11T10:00:00Z",
          expiresAt: "2026-12-11T11:00:00Z",
        },
        201,
      ),
    );
    const router = mount();
    await openAction("Replace");
    for (const [name, value] of [
      [/store name on receipts/i, "Downtown"],
      [/store address on receipts/i, "1 Nile St"],
      [/tax registration/i, "123-456-789"],
    ] as const) {
      fireEvent.change(sheet().getByRole("textbox", { name }), { target: { value } });
    }
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Issue pairing code" }));
    expect(await screen.findByText("ABCD-2345-EFGH")).toBeTruthy();
    await act(async () => {
      await router.navigate(-1);
    });
    // Back asks first; the code is still shown under the question.
    const ask = await screen.findByRole("alertdialog");
    expect(screen.getByText("ABCD-2345-EFGH")).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText("ABCD-2345-EFGH")).toBeNull());
    await act(async () => {
      await router.navigate(1);
    });
    expect(screen.queryByText("ABCD-2345-EFGH")).toBeNull();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain(CODE);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(CODE);
    expect(JSON.stringify(router.state.location.state ?? null)).not.toContain(CODE);
  });

  test("no answer to an issue removes the confirm: the next step is the pending codes", async () => {
    getImpact.mockResolvedValue(ok(impact({ action: "replace", revokeReason: null })));
    issue.mockResolvedValue(fail(502));
    mount();
    await openAction("Replace");
    for (const [name, value] of [
      [/store name on receipts/i, "Downtown"],
      [/store address on receipts/i, "1 Nile St"],
      [/tax registration/i, "123-456-789"],
    ] as const) {
      fireEvent.change(sheet().getByRole("textbox", { name }), { target: { value } });
    }
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Issue pairing code" }));
    expect(await screen.findByRole("button", { name: "View pending pairing codes" })).toBeTruthy();
    expect(sheet().queryByRole("button", { name: "Issue pairing code" })).toBeNull();
    expect(issue).toHaveBeenCalledOnce();
  });
});

describe("review round 2 (RT-1799)", () => {
  const recovery = impact({
    revokeReason: "hardware_failure",
    verdict: "allowed_with_custody_exception",
    requires: ["owner_or_tenant_admin", "note", "acknowledge_custody_exception"],
    openShift,
  });

  test("a 409 with a fresh preview unticks the acknowledgement given against the old one", async () => {
    getImpact.mockResolvedValue(ok(recovery));
    revoke.mockResolvedValue(
      fail(409, "impact_changed", { ...recovery, evaluatedAt: "2026-12-11T10:05:00Z" }),
    );
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Hardware failure" }));
    await toReview();
    fireEvent.change(await screen.findByRole("textbox", { name: /drawer cash/i }), {
      target: { value: "Cash in the safe" },
    });
    fireEvent.click(sheet().getByRole("checkbox", { name: /unresolved custody exception/i }));
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(
        (
          sheet().getByRole("checkbox", {
            name: /unresolved custody exception/i,
          }) as HTMLInputElement
        ).checked,
      ).toBe(false),
    );
  });

  test("Back to the details and a second review also unticks the acknowledgement", async () => {
    getImpact.mockResolvedValue(ok(recovery));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Hardware failure" }));
    await toReview();
    fireEvent.click(await screen.findByRole("checkbox", { name: /unresolved custody exception/i }));
    fireEvent.click(sheet().getByRole("button", { name: "Back" }));
    fireEvent.click(await screen.findByRole("button", { name: "Review impact" }));
    const box = (await screen.findByRole("checkbox", {
      name: /unresolved custody exception/i,
    })) as HTMLInputElement;
    expect(box.checked).toBe(false);
  });

  test("a note the server asks for alone stays on screen while it is typed", async () => {
    getImpact.mockResolvedValue(ok(impact({ requires: ["note"] })));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    const note = await screen.findByRole("textbox", { name: /^note/i });
    fireEvent.change(note, { target: { value: "Left on the bus" } });
    expect(sheet().getByRole("textbox", { name: /^note/i })).toBe(note);
  });

  test("the review names the destination store of a move, and says a revoke is final", async () => {
    getImpact.mockResolvedValue(ok(impact({ action: "move", revokeReason: null })));
    mount();
    await openAction("Move to another store");
    fireEvent.change(sheet().getByRole("combobox"), { target: { value: S2 } });
    for (const [name, value] of [
      [/store name on receipts/i, "Maadi"],
      [/store address on receipts/i, "1 Nile St"],
      [/tax registration/i, "123-456-789"],
    ] as const) {
      fireEvent.change(sheet().getByRole("textbox", { name }), { target: { value } });
    }
    await toReview();
    await screen.findByText("Allowed by the server.");
    expect(within(sheet().getByRole("region")).getByText("فرع المعادي")).toBeTruthy();
    cleanup();
    getImpact.mockResolvedValue(ok(impact()));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    expect(within(sheet().getByRole("region")).getByText(/There is no un-revoke/)).toBeTruthy();
  });

  test("a plain Back on a done revoke closes it and gives focus to the actions", async () => {
    revoke.mockResolvedValue(ok({ outcome: "revoked", device: detail({ trustState: "revoked" }) }));
    const router = mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Admin error" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    getDevice.mockResolvedValue(ok(detail({ trustState: "revoked" })));
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    await screen.findByText("The device is revoked.");
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => {
      await router.navigate(-1);
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe("d-net-actions-h"));
  });

  test("the Replace hand-over never shows the revoke sheet again", async () => {
    revoke.mockResolvedValue(ok({ outcome: "revoked", device: detail({ trustState: "revoked" }) }));
    mount();
    await openAction("Revoke");
    fireEvent.click(sheet().getByRole("radio", { name: "Lost" }));
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Revoke device" }));
    await screen.findByText("The device is revoked.");
    // The device still reads active here: a flash would mount a fresh revoke sheet.
    fireEvent.click(sheet().getByRole("button", { name: "Replace this device" }));
    expect(screen.getByRole("dialog", { name: /replace device/i })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: /revoke device/i })).toBeNull();
    await waitFor(() => expect(where()).toContain("panel=device-replace"));
  });
});

describe("CodeRabbit round (RT-1799)", () => {
  test("the stores a code can be issued in follow the server's scope", () => {
    const rows = [
      { id: S1, name: "Downtown" },
      { id: S2, name: null },
    ];
    expect(issueScopeStores(rows, "owner", S1)).toEqual([
      [S1, "Downtown"],
      [S2, S2],
    ]);
    expect(issueScopeStores(rows, "tenant_admin", S1)).toHaveLength(2);
    expect(issueScopeStores(rows, "store_manager", S1)).toEqual([[S1, "Downtown"]]);
    expect(issueScopeStores(rows, "store_manager", null)).toHaveLength(2);
    expect(storeLabel(() => undefined, [[S2, "Picked"]], S2)).toBe("Picked");
    expect(storeLabel(() => undefined, [], S2)).toBe(S2);
  });

  test("a store manager narrowed to the device's store is offered no move destination", async () => {
    role = "store_manager";
    activeStore = { id: S1, name: "Downtown" };
    getImpact.mockResolvedValue(ok(impact({ action: "move", revokeReason: null })));
    mount();
    await openAction("Move to another store");
    const store = sheet().getByRole("combobox", { name: /store/i }) as HTMLSelectElement;
    expect([...store.options].map((o) => o.value)).toEqual([""]);
    expect(sheet().getByText("You have no stores to issue a pairing code in.")).toBeTruthy();
  });

  test("after no answer, Back and a fresh review never offer a second issue", async () => {
    getImpact.mockResolvedValue(ok(impact({ action: "replace", revokeReason: null })));
    issue.mockResolvedValue(fail(502));
    mount();
    await openAction("Replace");
    for (const [name, value] of [
      [/store name on receipts/i, "Downtown"],
      [/store address on receipts/i, "1 Nile St"],
      [/tax registration/i, "123-456-789"],
    ] as const) {
      fireEvent.change(sheet().getByRole("textbox", { name }), { target: { value } });
    }
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Issue pairing code" }));
    await screen.findByRole("button", { name: "View pending pairing codes" });
    fireEvent.click(sheet().getByRole("button", { name: "Back" }));
    fireEvent.click(await sheet().findByRole("button", { name: "Review impact" }));
    await waitFor(() => expect(getImpact).toHaveBeenCalledTimes(2));
    await screen.findByText("Allowed by the server.");
    expect(sheet().getByRole("button", { name: "View pending pairing codes" })).toBeTruthy();
    expect(sheet().queryByRole("button", { name: "Issue pairing code" })).toBeNull();
    expect(issue).toHaveBeenCalledOnce();
  });

  test("after no answer, browser Back brings the draft back with its lock", async () => {
    getImpact.mockResolvedValue(ok(impact({ action: "replace", revokeReason: null })));
    issue.mockResolvedValue(fail(502));
    const router = mount();
    await openAction("Replace");
    for (const [name, value] of [
      [/store name on receipts/i, "Downtown"],
      [/store address on receipts/i, "1 Nile St"],
      [/tax registration/i, "123-456-789"],
    ] as const) {
      fireEvent.change(sheet().getByRole("textbox", { name }), { target: { value } });
    }
    await toReview();
    await screen.findByText("Allowed by the server.");
    fireEvent.click(sheet().getByRole("button", { name: "Issue pairing code" }));
    await screen.findByRole("button", { name: "View pending pairing codes" });
    await act(async () => {
      await router.navigate(-1);
    });
    // The page goes forward again: the sheet comes back with the draft and the discard question.
    const ask = await screen.findByRole("alertdialog");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      (sheet().getByRole("textbox", { name: /store name on receipts/i }) as HTMLInputElement).value,
    ).toBe("Downtown");
    expect(sheet().getByRole("button", { name: "View pending pairing codes" })).toBeTruthy();
    fireEvent.click(sheet().getByRole("button", { name: "Review impact" }));
    await waitFor(() => expect(getImpact).toHaveBeenCalledTimes(2));
    await screen.findByText("Allowed by the server.");
    expect(sheet().queryByRole("button", { name: "Issue pairing code" })).toBeNull();
    expect(issue).toHaveBeenCalledOnce();
  });
});
