import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { barPath, issueNotice } from "@/next/network/pairingWriteLogic";
import NetworkPage from "@/next/pages/NetworkPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1798 (N5a) the pairing-code writes of the Stores & team workspace: issue a plain code
 * (`?panel=pairing-issue`, the classic `consoleIssuePairingCode` with a new key per submit, never
 * retried) and cancel a pending one (the classic `consoleCancelPairingCode`). The code is shown once,
 * in the sheet only: never in the URL, a toast, storage, the page's draft or the query cache.
 */

const S1 = "0190f000-0000-7000-8000-0000000000a1";
const S2 = "0190f000-0000-7000-8000-0000000000a2";
const C1 = "0190f000-0000-7000-8000-0000000000c1";
const C2 = "0190f000-0000-7000-8000-0000000000c2";
const CODE = "ABCD2345EFGH";

let role = "owner";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Nile Mart" },
      active_store: null,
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
const listCodes = vi.fn();
const issueCode = vi.fn();
const cancelCode = vi.fn();
vi.mock("@/lib/device-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/device-queries")>()),
  consoleListPairingCodes: (...a: unknown[]) => listCodes(...a),
  consoleIssuePairingCode: (...a: unknown[]) => issueCode(...a),
  consoleCancelPairingCode: (...a: unknown[]) => cancelCode(...a),
}));

const ok = (data: unknown, status = 200) => ({ status, data, error: undefined });
const fail = (status: number, code = "x") => ({
  status,
  data: undefined,
  error: { error: { code, message: "x", request_id: "req-5" } },
});
const ROSTER = [
  { id: S1, code: "DT-01", name: "Downtown", timezone: "Africa/Cairo", is_active: true },
  { id: S2, code: "MA-02", name: "فرع المعادي", timezone: "Asia/Riyadh", is_active: true },
];
const pending = (id: string, kind: string, label: string, storeId = S1) => ({
  pairingCodeId: id,
  kind,
  storeId,
  terminalId: null,
  terminalLabel: label,
  status: "pending",
  replacesDeviceId: null,
  expiresAt: "2026-12-12T10:00:00Z",
  createdAt: "2026-12-11T10:00:00Z",
});
const issued = (extra: object = {}) => ({
  pairingCodeId: "0190f000-0000-7000-8000-0000000000c9",
  kind: "pair",
  code: CODE,
  storeId: S1,
  terminalLabel: "Till 9",
  createdAt: "2026-12-11T10:00:00Z",
  expiresAt: "2026-12-11T11:00:00Z",
  ...extra,
});

let limited = false;
let storesState: "loading" | "ready" | "error" = "ready";
const retryStores = vi.fn();
function adapter(): VNextAdapter {
  const rows = [
    { id: S1, name: "Downtown" },
    { id: S2, name: "فرع المعادي" },
  ];
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Nile Mart",
    scope: { storeId: null, storeName: null, kind: "tenant", limited, accessCount: null },
    allowedPaths: new Set(["/stores", "/operators", "/devices"]),
    destinations: [],
    useStores: () => ({
      rows: storesState !== "ready" ? [] : limited ? rows.slice(0, 1) : rows,
      state: storesState,
      retry: retryStores,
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

function mount(path = "/next/network/pairing") {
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
  return { router, qc };
}

const where = () => screen.getByTestId("where").textContent ?? "";
const dialog = () => screen.getByRole("dialog");
const inDialog = () => within(dialog());

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  limited = false;
  storesState = "ready";
  retryStores.mockReset();
  listStores.mockReset();
  listStores.mockResolvedValue(ok(ROSTER));
  listCodes.mockReset();
  listCodes.mockResolvedValue(
    ok({
      items: [pending(C1, "pair", "Till 1"), pending(C2, "replace", "Till 2", S2)],
      nextCursor: null,
    }),
  );
  issueCode.mockReset();
  cancelCode.mockReset();
});
afterEach(() => {
  cleanup();
  setLocale("en");
  vi.restoreAllMocks();
});

async function openIssue() {
  const r = mount();
  fireEvent.click(await screen.findByRole("button", { name: "Issue pairing code" }));
  await screen.findByRole("dialog");
  return r;
}
function fill(store = S1) {
  const set = (label: string, value: string) =>
    fireEvent.change(inDialog().getByLabelText(label, { exact: false }), { target: { value } });
  fireEvent.change(inDialog().getByRole("combobox"), { target: { value: store } });
  set("New terminal's label", "Till 9");
  set("Store name on receipts", "Nile Mart Downtown");
  set("Store address on receipts", "1 Nile St");
  set("Tax registration id", "123-456-789");
}
const submit = () =>
  fireEvent.click(inDialog().getByRole("button", { name: "Issue pairing code" }));

describe("logic", () => {
  test("an issue answer that is not a 201 reads as classic; a 5xx or no answer is unknown", () => {
    expect(issueNotice(null)).toMatchObject({
      messageKey: "devices.issue.error.unknownOutcome",
      codesLink: true,
    });
    expect(issueNotice({ status: 502 })).toMatchObject({ codesLink: true });
    expect(issueNotice(fail(404))).toMatchObject({
      messageKey: "devices.issue.error.storeNotFound",
      codesLink: false,
      requestId: "req-5",
    });
    expect(issueNotice(fail(425))).toMatchObject({
      messageKey: "devices.issue.error.inProgress",
      codesLink: true,
    });
  });
  test("the barcode path draws one rect per run of bars after the quiet zone", () => {
    expect(barPath("1101", 10, 60)).toBe("M10 0h2v60h-2zM13 0h1v60h-1z");
  });
});

describe("issue (?panel=pairing-issue)", () => {
  test("sends the classic body with a fresh key, then shows the code once in the sheet only", async () => {
    issueCode.mockResolvedValue(ok(issued(), 201));
    const { qc } = await openIssue();
    expect(where()).toContain("panel=pairing-issue");
    fill();
    submit();
    expect(await screen.findByText("ABCD-2345-EFGH")).toBeTruthy();
    expect(issueCode).toHaveBeenCalledOnce();
    expect(issueCode.mock.calls[0]?.[0]).toEqual({
      storeId: S1,
      terminalLabel: "Till 9",
      branchName: "Nile Mart Downtown",
      branchAddress: "1 Nile St",
      taxRegistrationId: "123-456-789",
    });
    expect(typeof issueCode.mock.calls[0]?.[1]).toBe("string");
    expect(screen.getByRole("img", { name: "Barcode of the pairing code" })).toBeTruthy();
    expect(screen.getByText(/Valid for 1 hour/)).toBeTruthy();
    // Nowhere else: not the URL, storage, or any cached query or mutation.
    expect(where()).not.toContain(CODE);
    expect(JSON.stringify({ ...localStorage })).not.toContain(CODE);
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(CODE);
    expect(
      JSON.stringify(
        qc
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(CODE);
    expect(
      JSON.stringify(
        qc
          .getMutationCache()
          .getAll()
          .map((m) => m.state.data),
      ),
    ).not.toContain(CODE);
  });

  test("a double click sends one issue; a failed one is never retried with the same key", async () => {
    let answer: (v: unknown) => void = () => {};
    issueCode.mockImplementationOnce(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    await openIssue();
    fill();
    submit();
    submit();
    await waitFor(() => expect(issueCode).toHaveBeenCalled());
    submit();
    await act(async () => answer(fail(422, "x")));
    expect(await inDialog().findByRole("alert")).toBeTruthy();
    expect(issueCode).toHaveBeenCalledOnce();
    issueCode.mockResolvedValueOnce(ok(issued(), 201));
    submit();
    await screen.findByText("ABCD-2345-EFGH");
    expect(issueCode).toHaveBeenCalledTimes(2);
    expect(issueCode.mock.calls[1]?.[1]).not.toBe(issueCode.mock.calls[0]?.[1]);
  });

  test("required fields are said on their fields and nothing is sent", async () => {
    await openIssue();
    submit();
    expect((await inDialog().findAllByText("This field is required.")).length).toBe(4);
    expect(issueCode).not.toHaveBeenCalled();
  });

  test("no answer stops and points at the pending codes, read again", async () => {
    issueCode.mockRejectedValue(new TypeError("offline"));
    await openIssue();
    fill();
    submit();
    expect(await inDialog().findByText(/we don't know whether a code was issued/)).toBeTruthy();
    expect(issueCode).toHaveBeenCalledOnce();
    const calls = listCodes.mock.calls.length;
    fireEvent.click(inDialog().getByRole("button", { name: "View pending pairing codes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(listCodes.mock.calls.length).toBeGreaterThan(calls));
  });

  test("offers only the stores the shell adapter returns (its scopeMenuStores narrows them)", async () => {
    role = "store_manager";
    limited = true;
    await openIssue();
    const select = inDialog().getByRole("combobox") as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toEqual(["", S1]);
  });

  test("a 5xx answer says the outcome is unknown and points at the pending codes", async () => {
    issueCode.mockResolvedValue(fail(502));
    await openIssue();
    fill();
    submit();
    expect(await inDialog().findByText(/we don't know whether a code was issued/)).toBeTruthy();
    expect(inDialog().getByRole("button", { name: "View pending pairing codes" })).toBeTruthy();
  });

  test("stores still loading or not loaded are said as such, with a retry; never 'no stores'", async () => {
    storesState = "loading";
    await openIssue();
    expect(inDialog().getByText("Loading stores…")).toBeTruthy();
    expect(inDialog().queryByText(/no stores to issue/)).toBeNull();
    cleanup();
    storesState = "error";
    await openIssue();
    expect(inDialog().getByText("Your stores could not be loaded.")).toBeTruthy();
    fireEvent.click(inDialog().getByRole("button", { name: "Retry" }));
    expect(retryStores).toHaveBeenCalledOnce();
    submit();
    expect(issueCode).not.toHaveBeenCalled();
  });

  test("a failed list read after an issue never drops the code unasked", async () => {
    listCodes.mockReset();
    listCodes.mockResolvedValueOnce(ok({ items: [], nextCursor: null }));
    listCodes.mockRejectedValue(new TypeError("offline"));
    issueCode.mockResolvedValue(ok(issued(), 201));
    const { router } = await openIssue();
    fill();
    submit();
    await screen.findByText("ABCD-2345-EFGH");
    await waitFor(() => expect(listCodes.mock.calls.length).toBeGreaterThan(1));
    // The empty list gave way to its read failure, behind the still-open sheet.
    await waitFor(() => expect(document.querySelector(".d-empty")).toBeNull());
    expect(document.getElementById("d-net-issue")).toBeTruthy();
    expect(screen.getByText("ABCD-2345-EFGH")).toBeTruthy();
    expect(JSON.stringify(router.state.location.state ?? null)).not.toContain("ABCD");
    fireEvent.click(inDialog().getByRole("button", { name: "Close" }));
    expect((await screen.findByRole("alertdialog")).textContent).toContain(
      "will not be shown again",
    );
  });

  test("Close or Escape after issue asks first; Close then drops the code for good", async () => {
    issueCode.mockResolvedValue(ok(issued(), 201));
    await openIssue();
    fill();
    submit();
    await screen.findByText("ABCD-2345-EFGH");
    fireEvent.click(inDialog().getByRole("button", { name: "Close" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("will not be shown again");
    fireEvent.click(within(ask).getByRole("button", { name: "Keep showing the code" }));
    expect(screen.getByText("ABCD-2345-EFGH")).toBeTruthy();
    fireEvent.keyDown(dialog(), { key: "Escape" });
    const again = await screen.findByRole("alertdialog");
    fireEvent.click(within(again).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain("ABCD-2345-EFGH");
    expect(where()).not.toContain("panel=");
  });

  test("Back after issue keeps the code and asks; Close, then Forward, shows no code", async () => {
    issueCode.mockResolvedValue(ok(issued(), 201));
    const { router } = await openIssue();
    fill();
    submit();
    await screen.findByText("ABCD-2345-EFGH");
    await act(() => router.navigate(-1));
    const ask = await screen.findByRole("alertdialog");
    expect(screen.getByText("ABCD-2345-EFGH")).toBeTruthy();
    // Keep goes forward to the sheet's entry again.
    fireEvent.click(within(ask).getByRole("button", { name: "Keep showing the code" }));
    await waitFor(() => expect(where()).toContain("panel=pairing-issue"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await act(() => router.navigate(-1));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => expect(document.body.textContent).not.toContain("ABCD-2345-EFGH"));
    await act(() => router.navigate(1));
    await screen.findByRole("dialog");
    expect(document.body.textContent).not.toContain("ABCD-2345-EFGH");
    expect(inDialog().getByRole("button", { name: "Issue pairing code" })).toBeTruthy();
  });

  test("Copy says copied only after the clipboard accepts", async () => {
    issueCode.mockResolvedValue(ok(issued(), 201));
    const writeText = vi
      .fn()
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await openIssue();
    fill();
    submit();
    await screen.findByText("ABCD-2345-EFGH");
    fireEvent.click(inDialog().getByRole("button", { name: "Copy code" }));
    expect(await inDialog().findByText(/could not be copied/)).toBeTruthy();
    expect(inDialog().queryByText("Code copied.")).toBeNull();
    fireEvent.click(inDialog().getByRole("button", { name: "Copy code" }));
    expect(await inDialog().findByText("Code copied.")).toBeTruthy();
    expect(writeText).toHaveBeenLastCalledWith(CODE);
  });

  test("Print prints in place: no new window", async () => {
    issueCode.mockResolvedValue(ok(issued(), 201));
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    const open = vi.spyOn(window, "open");
    await openIssue();
    fill();
    submit();
    await screen.findByText("ABCD-2345-EFGH");
    fireEvent.click(inDialog().getByRole("button", { name: "Print for installer" }));
    await waitFor(() => expect(print).toHaveBeenCalledOnce());
    expect(open).not.toHaveBeenCalled();
    expect(document.querySelector(".d-net-print")).not.toBeNull();
    act(() => {
      window.dispatchEvent(new Event("afterprint"));
    });
    await waitFor(() => expect(document.querySelector(".d-net-print")).toBeNull());
  });
});

describe("cancel", () => {
  test("the confirm names the code and its store; 200 cancels and the list is read again", async () => {
    cancelCode.mockResolvedValue(ok({ outcome: "cancelled" }));
    mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    const calls = listCodes.mock.calls.length;
    fireEvent.click(
      within(table).getAllByRole("button", { name: "Cancel code" })[1] as HTMLElement,
    );
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm.textContent).toContain("Till 2");
    expect(confirm.textContent).toContain("فرع المعادي");
    expect(confirm.textContent).toContain("can't be used afterwards");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel code" }));
    await waitFor(() => expect(cancelCode).toHaveBeenCalledWith(C2));
    expect(await screen.findByText("The code is cancelled.")).toBeTruthy();
    await waitFor(() => expect(listCodes.mock.calls.length).toBeGreaterThan(calls));
  });

  test("while a cancel is in flight Keep and Escape leave the confirm; a reissue still opens once", async () => {
    let answer: (v: unknown) => void = () => {};
    cancelCode.mockImplementationOnce(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    fireEvent.click(within(table).getByRole("button", { name: "Cancel and issue new code" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel and issue new code" }));
    await waitFor(() => expect(cancelCode).toHaveBeenCalledOnce());
    const keep = within(confirm).getByRole("button", { name: "Keep code" });
    expect(keep.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(keep);
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await act(async () => answer(ok({ outcome: "cancelled" })));
    await screen.findByRole("dialog");
    expect((inDialog().getByRole("combobox") as HTMLSelectElement).value).toBe(S1);
  });

  test("a reissue that answers while an issue sheet is already open keeps that sheet and says so", async () => {
    let answer: (v: unknown) => void = () => {};
    cancelCode.mockImplementationOnce(
      () =>
        new Promise((r) => {
          answer = r;
        }),
    );
    const { router } = mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    fireEvent.click(within(table).getByRole("button", { name: "Cancel and issue new code" }));
    const confirm = await screen.findByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel and issue new code" }));
    await waitFor(() => expect(cancelCode).toHaveBeenCalledOnce());
    // Meanwhile the issue sheet opens (a linked panel) and the person types into it.
    await act(async () => {
      await router.navigate("/next/network/pairing?panel=pairing-issue", {
        state: { vnextPanel: true },
      });
    });
    const label = await screen.findByRole("textbox", { name: /new terminal.s label/i });
    fireEvent.change(label, { target: { value: "Front till" } });
    await act(async () => answer(ok({ outcome: "cancelled" })));
    // The cancel reads as a cancel only, and says the new code was not filled in.
    expect(await screen.findByText(/was not filled in/)).toBeTruthy();
    // The open sheet and what was typed are kept: no store or label from the cancelled code.
    expect(
      (screen.getByRole("textbox", { name: /new terminal.s label/i }) as HTMLInputElement).value,
    ).toBe("Front till");
    expect((inDialog().getByRole("combobox") as HTMLSelectElement).value).toBe("");
  });

  test("cancelling the last code keeps focus on the view's heading once the list is empty", async () => {
    cancelCode.mockResolvedValue(ok({ outcome: "cancelled" }));
    let reread: (v: unknown) => void = () => {};
    listCodes.mockReset();
    listCodes
      .mockResolvedValueOnce(
        ok({ items: [pending(C2, "replace", "Till 2", S2)], nextCursor: null }),
      )
      .mockImplementation(
        () =>
          new Promise((r) => {
            reread = r;
          }),
      );
    const { qc } = mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    fireEvent.click(within(table).getByRole("button", { name: "Cancel code" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel code" }),
    );
    // The cancel answers first: focus goes to the table's heading.
    await screen.findByText("The code is cancelled.");
    await waitFor(() => expect(document.activeElement?.id).toBe("d-net-codes-h"));
    // Then the read again comes back empty: the heading taken BEFORE it must be the one after it.
    const heading = document.getElementById("d-net-codes-h");
    expect(heading).not.toBeNull();
    await act(async () => reread(ok({ items: [], nextCursor: null })));
    await screen.findByText("No pairing codes are pending.");
    // The same heading element stays (table and empty list share it), and so does focus.
    expect(document.getElementById("d-net-codes-h")).toBe(heading);
    expect(document.activeElement).toBe(heading);
    // A later, unrelated read that brings a code back never moves focus again.
    (document.activeElement as HTMLElement).blur();
    act(() => {
      void qc.refetchQueries({ queryKey: ["devices", "pairing-codes"] });
    });
    await waitFor(() => expect(listCodes.mock.calls.length).toBe(3));
    await act(async () => reread(ok({ items: [pending(C1, "pair", "Till 1")], nextCursor: null })));
    await screen.findByRole("table", { name: /pairing codes/i });
    expect(document.activeElement).toBe(document.body);
  });

  test("after a cancel that leaves codes, a later read that empties the list never moves focus", async () => {
    cancelCode.mockResolvedValue(ok({ outcome: "cancelled" }));
    let reread: (v: unknown) => void = () => {};
    listCodes.mockReset();
    listCodes
      .mockResolvedValueOnce(
        ok({
          items: [pending(C1, "pair", "Till 1"), pending(C2, "replace", "Till 2", S2)],
          nextCursor: null,
        }),
      )
      .mockResolvedValueOnce(ok({ items: [pending(C1, "pair", "Till 1")], nextCursor: null }))
      .mockImplementation(
        () =>
          new Promise((r) => {
            reread = r;
          }),
      );
    const { qc } = mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    fireEvent.click(
      within(table).getAllByRole("button", { name: "Cancel code" })[1] as HTMLElement,
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel code" }),
    );
    await screen.findByText("The code is cancelled.");
    await waitFor(() => expect(screen.queryByText("Till 2")).toBeNull());
    (document.activeElement as HTMLElement).blur();
    act(() => {
      void qc.refetchQueries({ queryKey: ["devices", "pairing-codes"] });
    });
    await waitFor(() => expect(listCodes.mock.calls.length).toBe(3));
    await act(async () => reread(ok({ items: [], nextCursor: null })));
    await screen.findByText("No pairing codes are pending.");
    // Let every effect of that read run before asserting focus stayed put.
    await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(document.activeElement).toBe(document.body);
  });

  test("a used code is refused with a warning; it never reads as success", async () => {
    cancelCode.mockResolvedValue(fail(409));
    mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    fireEvent.click(
      within(table).getAllByRole("button", { name: "Cancel code" })[0] as HTMLElement,
    );
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel code" }),
    );
    expect(await screen.findByText(/already used/)).toBeTruthy();
    expect(screen.queryByText("The code is cancelled.")).toBeNull();
  });

  test("only a plain code offers cancel and issue new; a confirmed cancel opens the sheet prefilled", async () => {
    cancelCode.mockResolvedValue(ok({ outcome: "cancelled" }));
    mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    expect(
      within(table).getAllByRole("button", { name: "Cancel and issue new code" }),
    ).toHaveLength(1);
    fireEvent.click(within(table).getByRole("button", { name: "Cancel and issue new code" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Cancel and issue new code",
      }),
    );
    await screen.findByRole("dialog");
    expect((inDialog().getByRole("combobox") as HTMLSelectElement).value).toBe(S1);
    expect(
      (inDialog().getByLabelText("New terminal's label", { exact: false }) as HTMLInputElement)
        .value,
    ).toBe("Till 1");
    expect(
      (inDialog().getByLabelText("Store name on receipts", { exact: false }) as HTMLInputElement)
        .value,
    ).toBe("");
  });

  test("a reissue for a store the person cannot issue in leaves the store unchosen", async () => {
    role = "store_manager";
    limited = true;
    cancelCode.mockResolvedValue(ok({ outcome: "cancelled" }));
    listCodes.mockResolvedValue(
      ok({ items: [pending(C1, "pair", "Till 1", S2)], nextCursor: null }),
    );
    mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    fireEvent.click(within(table).getByRole("button", { name: "Cancel and issue new code" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Cancel and issue new code",
      }),
    );
    await screen.findByRole("dialog");
    expect((inDialog().getByRole("combobox") as HTMLSelectElement).value).toBe("");
    submit();
    expect(issueCode).not.toHaveBeenCalled();
  });

  test("a refused cancel never opens a new issue", async () => {
    cancelCode.mockResolvedValue(fail(404));
    mount();
    const table = await screen.findByRole("table", { name: /pairing codes/i });
    fireEvent.click(within(table).getByRole("button", { name: "Cancel and issue new code" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Cancel and issue new code",
      }),
    );
    await waitFor(() => expect(cancelCode).toHaveBeenCalled());
    expect(await screen.findByText(/This code is not available to you\./)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
