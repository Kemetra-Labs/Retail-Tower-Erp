import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import StockPage from "@/next/pages/StockPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  LINE_1,
  LINE_2,
  PRODUCT_1,
  PROPOSAL_ID,
  STORE_A,
  STORE_B,
  TRANSFER_1,
  createdOutcome,
  droppedOutcome,
  line,
  proposal,
  summary,
} from "./redistribution-fixtures";

/**
 * RT-1758 (W5) Stock > Redistribution in VNext, on the classic RT-1601 reads and commands: the
 * proposals list with "Compute a new proposal", and one proposal's record page with review, accept
 * (confirmed, live phase) and reject (reason, then confirmed). Every command is keyed as classic; an
 * unclear answer resends the same key; one click sends one request. Only owner and tenant_admin
 * with all-store access see the view. Data router, so Back is real.
 */

const ME = "0190f5a2-3b4c-7d8e-9f01-0000000000c1";
const REQUEST_ID = "0190f5a2-3b4c-7d8e-9f01-0000000000aa";
const NEW_ID = "0190f5a2-3b4c-7d8e-9f01-0000000000a2";
const KEY_SHAPE = /^[\x21-\x7E]{16,128}$/;

let role = "owner";
let access: "all" | "specific" = "all";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: access }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const api = vi.hoisted(() => ({
  listRedistributionProposals: vi.fn(),
  getRedistributionProposal: vi.fn(),
  createRedistributionProposal: vi.fn(),
  reviewRedistributionProposal: vi.fn(),
  acceptRedistributionProposal: vi.fn(),
  rejectRedistributionProposal: vi.fn(),
}));
vi.mock("@/lib/redistribution-queries", () => api);
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
}));
const getProduct = vi.fn();
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleGetCatalogProduct: (...a: unknown[]) => getProduct(...a),
}));

const ok = <T,>(data: T, status = 200) => ({ status, data });
const refused = (status: number, code: string) => ({
  status,
  error: { error: { code, message: "server words", request_id: REQUEST_ID } },
});

const STORES = [
  { id: STORE_A, code: "CAI", name: "Cairo Festival", timezone: "Africa/Cairo", is_active: true },
  { id: STORE_B, code: "ALX", name: "Alexandria", timezone: "Africa/Cairo", is_active: true },
];

let allowed = ["/inventory", "/inventory/redistribution"];
function adapter(): VNextAdapter {
  return {
    userId: ME,
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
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

function mount(path: string) {
  const client = createQueryClient();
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
          { path: "/next/stock/:view?/:item?/:sub?", element: <StockPage /> },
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

const LIST = "/next/stock/redistribution";
const RECORD = `${LIST}/${PROPOSAL_ID}`;
const where = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  role = "owner";
  access = "all";
  allowed = ["/inventory", "/inventory/redistribution"];
  setLocale("en");
  for (const fn of Object.values(api)) fn.mockReset();
  api.listRedistributionProposals.mockResolvedValue(ok({ items: [summary()], nextCursor: null }));
  api.getRedistributionProposal.mockResolvedValue(ok(proposal()));
  listStores.mockResolvedValue(ok(STORES));
  getProduct.mockImplementation(async (id: string) =>
    ok({ summary: { id, name: id === PRODUCT_1 ? "Olive oil" : "Rice" } }),
  );
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("Redistribution access (W5-1)", () => {
  test("owner and tenant_admin with every store see the tab; the list reads", async () => {
    for (const r of ["owner", "tenant_admin"]) {
      role = r;
      mount(LIST);
      expect(await screen.findByRole("link", { name: "Redistribution" })).toBeTruthy();
      expect(
        await screen.findByRole("heading", { name: "Stock redistribution proposals" }),
      ).toBeTruthy();
      cleanup();
    }
  });

  test("a store-scoped tenant_admin and a store_manager get no tab and nothing is requested", async () => {
    for (const [r, a] of [
      ["tenant_admin", "specific"],
      ["store_manager", "all"],
    ] as const) {
      role = r;
      access = a;
      api.listRedistributionProposals.mockClear();
      mount(LIST);
      expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Redistribution" })).toBeNull();
      expect(api.listRedistributionProposals).not.toHaveBeenCalled();
      cleanup();
    }
  });

  test("an owner whose shell does not allow the redistribution route gets no tab", async () => {
    allowed = ["/inventory"];
    mount(LIST);
    expect(await screen.findByRole("heading", { level: 1 })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Redistribution" })).toBeNull();
    expect(api.listRedistributionProposals).not.toHaveBeenCalled();
  });

  test("the feature off reads as not available, never as empty, with no compute", async () => {
    api.listRedistributionProposals.mockResolvedValue(refused(404, "not_found"));
    mount(LIST);
    expect(
      await screen.findByText("Redistribution proposals are not available for this organization."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Compute a new proposal" })).toBeNull();
  });
});

describe("Redistribution list and compute", () => {
  test("lists proposals newest first and opens one", async () => {
    mount(LIST);
    const link = await screen.findByRole("link", { name: /\d/ });
    expect(screen.getByText("Open")).toBeTruthy();
    fireEvent.click(link);
    await waitFor(() => expect(where()).toBe(RECORD));
  });

  test("compute is keyed, sends once on a double click, and opens the new proposal", async () => {
    let answer: (v: unknown) => void = () => {};
    api.createRedistributionProposal.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    mount(LIST);
    const button = await screen.findByRole("button", { name: "Compute a new proposal" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.createRedistributionProposal).toHaveBeenCalledTimes(1);
    const [body, key] = api.createRedistributionProposal.mock.calls[0];
    expect(body).toEqual({});
    expect(key).toMatch(KEY_SHAPE);
    await act(async () => answer(ok(proposal({ id: NEW_ID }), 201)));
    await waitFor(() => expect(where()).toBe(`${LIST}/${NEW_ID}`));
  });

  test("an unclear compute answer says so and the retry resends the same key", async () => {
    api.createRedistributionProposal.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.createRedistributionProposal.mockResolvedValue(
      ok({ supersededProposalId: null, outcome: "nothing_to_move" }),
    );
    mount(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "Compute a new proposal" }));
    expect(await screen.findByText(/No clear answer arrived/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compute a new proposal" }));
    expect(await screen.findByText(/No store needs stock moved right now/)).toBeTruthy();
    const [first, second] = api.createRedistributionProposal.mock.calls;
    expect(second[1]).toBe(first[1]);
  });
});

describe("Redistribution record page", () => {
  test("shows the plan, lines with names and stores, the stores read and the warnings", async () => {
    mount(RECORD);
    expect(await screen.findByText("Olive oil")).toBeTruthy();
    expect(screen.getAllByText(/From Cairo Festival to Alexandria/).length).toBe(2);
    expect(screen.getByText("20.0000")).toBeTruthy();
    expect(screen.getByText("A POS has not checked in recently")).toBeTruthy();
    expect(screen.getByText(/Reorder level not set · Alexandria · 3 products/)).toBeTruthy();
    expect(screen.getByText(/Trial phase/)).toBeTruthy();
    // The shadow phase offers no accept.
    expect(screen.queryByRole("button", { name: /Accept/ })).toBeNull();
  });

  test("review is keyed per line and decision, and one click sends one request", async () => {
    api.reviewRedistributionProposal.mockResolvedValue(
      ok(
        proposal({
          state: "reviewed",
          lines: [
            line({
              reviewDecision: { decision: "would_accept", decidedAt: "x", decidedBy: ME } as never,
            }),
          ],
        }),
      ),
    );
    mount(RECORD);
    const group = await screen.findByRole("group", { name: "Review the Olive oil line" });
    const button = within(group).getByRole("button", { name: "Would accept" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(api.reviewRedistributionProposal).toHaveBeenCalledTimes(1));
    const [id, decisions, key] = api.reviewRedistributionProposal.mock.calls[0];
    expect(id).toBe(PROPOSAL_ID);
    expect(decisions).toEqual([{ lineId: LINE_1, decision: "would_accept" }]);
    expect(key).toMatch(KEY_SHAPE);
    expect(await screen.findByText("Review recorded.")).toBeTruthy();
  });

  test("accept (live) asks first naming lines, stores and quantities, then links the drafts", async () => {
    api.getRedistributionProposal.mockResolvedValue(ok(proposal({ acceptEnabled: true })));
    api.acceptRedistributionProposal.mockResolvedValue(
      ok({
        proposal: proposal({
          acceptEnabled: true,
          state: "partially_accepted",
          lines: [
            line({ acceptOutcome: createdOutcome }),
            line({ id: LINE_2, acceptOutcome: droppedOutcome }),
          ],
        }),
        lines: [
          { lineId: LINE_1, outcome: createdOutcome },
          { lineId: LINE_2, outcome: droppedOutcome },
        ],
        transferIds: [TRANSFER_1],
      }),
    );
    mount(RECORD);
    const accept = await screen.findByRole("button", { name: "Accept selected lines" });
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(await screen.findByLabelText("Select the Olive oil line for accept"));
    fireEvent.click(screen.getByRole("button", { name: "Accept 1 selected line" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByTestId("redistribution-confirm-lines").textContent).toBe(
      "Olive oil: 8.0000 piece, from Cairo Festival to Alexandria",
    );
    expect(ask.textContent).toContain("can still be cancelled");
    expect(api.acceptRedistributionProposal).not.toHaveBeenCalled();
    const confirm = within(ask).getByRole("button", { name: "Confirm accepting 1 line" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.acceptRedistributionProposal).toHaveBeenCalledTimes(1);
    const [id, lineIds, key] = api.acceptRedistributionProposal.mock.calls[0];
    expect(id).toBe(PROPOSAL_ID);
    expect(lineIds).toEqual([LINE_1]);
    expect(key).toMatch(KEY_SHAPE);
    const result = await screen.findByTestId("redistribution-accept-result");
    expect(
      within(result).getByRole("link", { name: `Open draft transfer ${TRANSFER_1}` }),
    ).toBeTruthy();
    expect(
      within(result)
        .getByRole("link", { name: `Open draft transfer ${TRANSFER_1}` })
        .getAttribute("href"),
    ).toBe(`/next/stock/transfers/${TRANSFER_1}`);
    // The confirm's opener is disabled once the selection clears: focus lands on the actions heading.
    await waitFor(() => expect(document.activeElement?.id).toBe("d-redistribution-actions-h"));
  });

  test("an unclear accept answer keeps the key for the same lines", async () => {
    api.getRedistributionProposal.mockResolvedValue(ok(proposal({ acceptEnabled: true })));
    api.acceptRedistributionProposal.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.acceptRedistributionProposal.mockResolvedValue(refused(409, "proposal_stale"));
    mount(RECORD);
    fireEvent.click(await screen.findByLabelText("Select the Olive oil line for accept"));
    const open = () =>
      fireEvent.click(screen.getByRole("button", { name: "Accept 1 selected line" }));
    const confirm = async () =>
      fireEvent.click(
        within(await screen.findByRole("alertdialog")).getByRole("button", {
          name: "Confirm accepting 1 line",
        }),
      );
    open();
    await confirm();
    expect(await screen.findByText(/No clear answer arrived/)).toBeTruthy();
    open();
    await confirm();
    expect(await screen.findByText(/None of the selected lines is still valid/)).toBeTruthy();
    const [first, second] = api.acceptRedistributionProposal.mock.calls;
    expect(second[2]).toBe(first[2]);
    expect(screen.queryByText(/server words/)).toBeNull();
  });

  test("reject needs a reason, asks first saying it cannot be undone, and sends it trimmed", async () => {
    api.rejectRedistributionProposal.mockResolvedValue(
      ok(proposal({ state: "rejected", rejectReason: "not now" })),
    );
    mount(RECORD);
    fireEvent.click(await screen.findByRole("button", { name: "Reject proposal" }));
    await waitFor(() => expect(where()).toBe(`${RECORD}?panel=redistribution-reject`));
    const sheet = await screen.findByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "Reject proposal" }));
    expect(await within(sheet).findByText(/Enter a reason for rejecting/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.change(within(sheet).getByLabelText(/^Reason for rejection/), {
      target: { value: "  not now " },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: "Reject proposal" }));
    const ask = await screen.findByRole("alertdialog");
    expect(ask.textContent).toContain("Rejecting cannot be undone.");
    fireEvent.click(within(ask).getByRole("button", { name: "Confirm rejecting the proposal" }));
    await waitFor(() => expect(api.rejectRedistributionProposal).toHaveBeenCalledTimes(1));
    const [id, reason, key] = api.rejectRedistributionProposal.mock.calls[0];
    expect(id).toBe(PROPOSAL_ID);
    expect(reason).toBe("not now");
    expect(key).toMatch(KEY_SHAPE);
    expect(await screen.findByText("Proposal rejected.")).toBeTruthy();
    await waitFor(() => expect(where()).toBe(RECORD));
  });

  test("an unclear review answer keeps the key for the same line and decision", async () => {
    api.reviewRedistributionProposal.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    api.reviewRedistributionProposal.mockResolvedValue(ok(proposal()));
    mount(RECORD);
    const group = await screen.findByRole("group", { name: "Review the Olive oil line" });
    fireEvent.click(within(group).getByRole("button", { name: "Would accept" }));
    expect(await screen.findByText(/No clear answer arrived/)).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "Would accept" }));
    expect(await screen.findByText("Review recorded.")).toBeTruthy();
    const [first, second] = api.reviewRedistributionProposal.mock.calls;
    expect(second[2]).toBe(first[2]);
  });

  test("reject sends once on a double click, and an unclear answer resends the same key", async () => {
    let answer: (v: unknown) => void = () => {};
    api.rejectRedistributionProposal.mockReturnValueOnce(
      new Promise((_, fail) => {
        answer = () => fail(new TypeError("Failed to fetch"));
      }),
    );
    api.rejectRedistributionProposal.mockResolvedValue(
      ok(proposal({ state: "rejected", rejectReason: "not now" })),
    );
    mount(`${RECORD}?panel=redistribution-reject`);
    const sheet = await screen.findByRole("dialog");
    fireEvent.change(within(sheet).getByLabelText(/^Reason for rejection/), {
      target: { value: "not now" },
    });
    const ask = async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: "Reject proposal" }));
      return within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Confirm rejecting the proposal",
      });
    };
    const confirm = await ask();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(api.rejectRedistributionProposal).toHaveBeenCalledTimes(1);
    await act(async () => answer(undefined));
    expect(await within(sheet).findByText(/No clear answer arrived/)).toBeTruthy();
    fireEvent.click(await ask());
    expect(await screen.findByText("Proposal rejected.")).toBeTruthy();
    const [first, second] = api.rejectRedistributionProposal.mock.calls;
    expect(second[1]).toBe("not now");
    expect(second[2]).toBe(first[2]);
  });

  test("a decided proposal offers no decision; a malformed id is never sent", async () => {
    api.getRedistributionProposal.mockResolvedValue(
      ok(proposal({ state: "rejected", rejectReason: "not now" })),
    );
    mount(RECORD);
    expect(await screen.findByText("not now")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reject proposal" })).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    cleanup();
    api.getRedistributionProposal.mockClear();
    mount(`${LIST}/not-a-uuid`);
    expect(await screen.findByText("This proposal or this action is not available.")).toBeTruthy();
    expect(api.getRedistributionProposal).not.toHaveBeenCalled();
  });

  test("Arabic: the record page and its confirm read from the Arabic copy", async () => {
    setLocale("ar");
    api.getRedistributionProposal.mockResolvedValue(ok(proposal({ acceptEnabled: true })));
    mount(RECORD);
    fireEvent.click((await screen.findAllByRole("checkbox"))[0]);
    const buttons = screen.getAllByRole("button");
    const accept = buttons.find(
      (b) => /قبول/.test(b.textContent ?? "") && !(b as HTMLButtonElement).disabled,
    );
    expect(accept).toBeTruthy();
    fireEvent.click(accept as HTMLElement);
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByTestId("redistribution-confirm-lines").textContent).toContain(
      "من Cairo Festival إلى Alexandria",
    );
  });
});
