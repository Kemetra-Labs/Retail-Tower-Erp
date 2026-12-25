import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  DUBAI_STORE,
  SHIFT_1,
  USER_A,
  USER_B,
  USER_C,
  ctx,
  detail,
  failure,
  stores,
} from "./shift-close-fixtures";

const consoleListShiftCloses = vi.fn();
const consoleGetShiftClose = vi.fn();
vi.mock("@/lib/shift-close-queries", () => ({
  consoleListShiftCloses: (...a: unknown[]) => consoleListShiftCloses(...a),
  consoleGetShiftClose: (...a: unknown[]) => consoleGetShiftClose(...a),
}));
const readStore = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rf2-queries")>();
  return { ...actual, readStore: (...a: unknown[]) => readStore(...a) };
});
/** Like the real hook: names only for the ids the screen asked about. */
const knownNames = new Map<string, string>();
vi.mock("@/people/usePeopleNames", () => ({
  usePeopleNames: (ids: readonly (string | null | undefined)[]) =>
    new Map([...knownNames].filter(([id]) => ids.includes(id))),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { createQueryClient } from "@/lib/query";
import { ShiftCloseDetail } from "@/shift-closes/ShiftCloseDetail";
import {
  expectBackLinkFirst,
  expectMoney,
  expectNumericColumn,
  expectPanels,
  headerStatus,
} from "./detail-template-helpers";

function renderDetail(shiftId: string = SHIFT_1, state?: unknown): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[{ pathname: `/shift-closes/${shiftId}`, state }]}>
        <Routes>
          <Route path="/shift-closes/:shiftId" element={<ShiftCloseDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** A ledger row's value, by label, in a section panel or the receipt card (not the time bar). */
function field(label: string): HTMLElement {
  const dt = screen
    .getAllByText(label, { selector: "dt" })
    .find((el) => el.closest(".detail-panel, .receipt-card"));
  if (!dt) throw new Error(`no ledger row ${label}`);
  return dt.nextElementSibling as HTMLElement;
}

/** RT-1015: the variance is the receipt card's figure, with its direction in words. */
function variance(): HTMLElement {
  const figure = document.querySelector<HTMLElement>(".receipt-card .shift-receipt__figure");
  if (!figure) throw new Error("no receipt figure");
  return figure;
}

describe("ShiftCloseDetail (RT-18)", () => {
  beforeEach(() => {
    consoleGetShiftClose.mockReset();
    readStore.mockReset();
    activeContext.mockReset();
    activeContext.mockReturnValue(ctx());
    readStore.mockResolvedValue({ status: 200, data: stores[0] });
    consoleGetShiftClose.mockResolvedValue({ status: 200, data: detail() });
  });

  test("reads the close by the route's shift id", async () => {
    renderDetail();
    await screen.findByText("Shift summary");
    expect(consoleGetShiftClose).toHaveBeenCalledWith(SHIFT_1);
    expect(readStore).toHaveBeenCalledWith(DUBAI_STORE);
  });

  test("times are in the store's zone, the server's receipt time is exact UTC evidence", async () => {
    renderDetail();
    await screen.findByText("Shift summary");
    // Opened 08:05Z and closed 20:30Z, in Dubai (+4), once the store's zone is read.
    expect(await within(field("Opened at")).findByText("Oct 7, 2026, 12:05")).toBeDefined();
    expect(within(field("Closed at")).getByText("Oct 8, 2026, 00:30")).toBeDefined();
    expect(field("Recorded by the server at").textContent).toContain("2026-10-07 20:31:12 UTC");
    expect(
      screen.getByText(
        (_, el) => el?.tagName === "P" && el.textContent === "Times are in Asia/Dubai.",
      ),
    ).toBeDefined();
  });

  test("no UTC flash: times wait for the store's zone before they render", async () => {
    let release: (value: unknown) => void = () => {};
    readStore.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    renderDetail();
    await waitFor(() => expect(readStore).toHaveBeenCalled());
    expect(screen.queryByText("Shift summary")).toBeNull();
    expect(document.body.textContent).not.toMatch(/UTC/);
    release({ status: 200, data: stores[0] });
    await screen.findByText("Shift summary");
    expect(within(field("Closed at")).getByText("Oct 8, 2026, 00:30")).toBeDefined();
  });

  test("free text is isolated for bidirectional display", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ closeKind: "forced", forcedReason: "نسي الكاشير الإقفال" }),
    });
    renderDetail();
    await screen.findByText("Shift summary");
    expect(screen.getByText("نسي الكاشير الإقفال").getAttribute("dir")).toBe("auto");
    expect(screen.getByText("Cleaning supplies").getAttribute("dir")).toBe("auto");
  });

  test("falls back to UTC when the store's zone cannot be read", async () => {
    readStore.mockResolvedValue(failure(404));
    renderDetail();
    await screen.findByText("Shift summary");
    await waitFor(() => expect(readStore).toHaveBeenCalled());
    expect(within(field("Closed at")).getByText("Oct 7, 2026, 20:30 UTC")).toBeDefined();
  });

  test("the cash reconciliation shows each figure as received, in the close's currency", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ currencyCode: "USD" }),
    });
    renderDetail();
    await screen.findByText("Cash reconciliation");
    expect(within(field("Opening float")).getByText("500.00 USD")).toBeDefined();
    expect(within(field("Cash sales")).getByText("2,500.00 USD")).toBeDefined();
    expect(within(field("Cash refunds")).getByText("100.00 USD")).toBeDefined();
    expect(within(field("Pay-ins")).getByText("0.00 USD")).toBeDefined();
    expect(within(field("Pay-outs")).getByText("50.00 USD")).toBeDefined();
    expect(within(field("Expected cash")).getByText("2,850.00 USD")).toBeDefined();
    expect(within(field("Counted cash")).getByText("2,875.00 USD")).toBeDefined();
    const figure = variance();
    expect(within(figure).getByText("+25.00 USD")).toBeDefined();
    expect(within(figure).getByText("Over")).toBeDefined();
  });

  test("a shortage is signed negative and labelled short, with no colour class", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ variance: "-40.0000", countedCash: "2810.0000" }),
    });
    renderDetail();
    await screen.findByText("Cash reconciliation");
    const figure = variance();
    expect(within(figure).getByText("-40.00 EGP")).toBeDefined();
    expect(within(figure).getByText("Short")).toBeDefined();
    expect(figure.querySelector("[class*='danger'], [class*='success']")).toBeNull();
  });

  test("a recorded approver is attribution: shown as recorded, never verified, and the variance is untouched", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ variance: "-40.0000", varianceApprovedByUserId: USER_A }),
    });
    renderDetail();
    await screen.findByText("Variance approval");
    expect(within(field("Recorded approver")).getByText(USER_A)).toBeDefined();
    expect(screen.getByText(/has not been verified/i)).toBeDefined();
    expect(within(variance()).getByText("-40.00 EGP")).toBeDefined();
    expect(document.body.textContent).not.toMatch(/\bverified by\b|\bmatched\b|\bresolved\b/i);
    expect(screen.getByText(/A difference is something to review/)).toBeDefined();
  });

  test("no recorded approver is stated plainly", async () => {
    renderDetail();
    expect(await screen.findByText("No approver was recorded for this variance.")).toBeDefined();
  });

  test("actors are bare ids, isolated LTR machine data, with no name lookup", async () => {
    renderDetail();
    await screen.findByText("Shift summary");
    for (const [label, id] of [
      ["Opened by", USER_B],
      ["Closed by", USER_A],
      ["Close recorded by", USER_C],
    ] as const) {
      const bdi = within(field(label)).getByText(id);
      expect(bdi.tagName).toBe("BDI");
      expect(bdi.getAttribute("dir")).toBe("ltr");
    }
  });

  test("a forced close shows its reason", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ closeKind: "forced", forcedReason: "Cashier left the shift open" }),
    });
    renderDetail();
    await screen.findByText("Shift summary");
    expect(headerStatus("Close kind").textContent).toBe("Close kind: Forced close");
    expect(
      within(field("Forced-close reason")).getByText("Cashier left the shift open"),
    ).toBeDefined();
  });

  test("cash movements: kind, reason, amount, note and time in the store's zone", async () => {
    renderDetail();
    await screen.findByText("Cash movements");
    const row = screen.getByRole("row", { name: /Petty expense/ });
    expect(within(row).getByText("Pay-out")).toBeDefined();
    expect(within(row).getByText("50.00 EGP")).toBeDefined();
    expect(within(row).getByText("Cleaning supplies")).toBeDefined();
    expect(await within(row).findByText("Oct 7, 2026, 16:00")).toBeDefined();
  });

  test("an unrecognised movement or reason gets a localized fallback, never the raw code", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({
        cashMovements: [
          {
            ...detail().cashMovements[0],
            kind: "transfer",
            reasonCode: "mystery",
            note: null,
          },
        ],
      }),
    });
    renderDetail();
    await screen.findByText("Cash movements");
    expect(screen.getByText("Unknown movement")).toBeDefined();
    expect(screen.getByText("Unknown reason")).toBeDefined();
    expect(screen.queryByText("mystery")).toBeNull();
  });

  test("no movements and no returns say so", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ cashMovements: [], cashRefundReturnRefs: [] }),
    });
    renderDetail();
    expect(await screen.findByText("No cash movements in this shift.")).toBeDefined();
    expect(screen.getByText("No returns were refunded in cash from this drawer.")).toBeDefined();
  });

  test("cash-refund return refs are listed as machine data", async () => {
    renderDetail();
    await screen.findByText("Returns refunded in cash");
    expect(screen.getByText("RET-0001").tagName).toBe("BDI");
    expect(screen.getByText("RET-0002")).toBeDefined();
  });

  test("a zero variance reads as no variance, not as matched", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ variance: "0.0000", countedCash: "2850.0000" }),
    });
    renderDetail();
    await screen.findByText("Cash reconciliation");
    const figure = variance();
    expect(within(figure).getByText("0.00 EGP")).toBeDefined();
    expect(within(figure).getByText("No variance")).toBeDefined();
    expect(screen.queryByText(/something to review/)).toBeNull();
  });

  test("the uniform 404 renders as not available, with a way back", async () => {
    consoleGetShiftClose.mockResolvedValue(failure(404));
    renderDetail();
    expect(await screen.findByText("This shift close is not available.")).toBeDefined();
    expect(screen.getByRole("link", { name: /Back to shift closes/ })).toBeDefined();
  });

  test("a route id that is not a UUID is not-found and never reaches the API", async () => {
    renderDetail("not-a-uuid");
    expect(await screen.findByText("This shift close is not available.")).toBeDefined();
    expect(consoleGetShiftClose).not.toHaveBeenCalled();
  });

  test("a server failure shows an error with retry, not the not-found copy", async () => {
    consoleGetShiftClose
      .mockResolvedValueOnce(failure(500, "req-9"))
      .mockResolvedValueOnce({ status: 200, data: detail() });
    renderDetail();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("could not be loaded");
    expect(alert.textContent).toContain("req-9");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Shift summary")).toBeDefined();
  });

  test("back returns to the list with its filters", async () => {
    renderDetail(SHIFT_1, { list: "?kind=forced" });
    await screen.findByText("Shift summary");
    const back = screen.getByRole("link", { name: /Back to shift closes/ });
    expect(back.getAttribute("href")).toBe("/shift-closes?kind=forced");
  });

  test("no active tenant: no request is issued", async () => {
    activeContext.mockReturnValue(ctx("owner", null));
    renderDetail();
    expect(await screen.findByText(/select a tenant to view shift closes/i)).toBeDefined();
    expect(consoleGetShiftClose).not.toHaveBeenCalled();
  });
  test("RT-961: the v3 detail template: the cash ledger is end-aligned and the variance anchored", async () => {
    renderDetail();
    await screen.findByText("Shift summary");
    expectBackLinkFirst();
    expectPanels([
      "Shift summary",
      "Variance approval",
      "Cash movements",
      "Returns refunded in cash",
    ]);
    for (const label of [
      "Opening float",
      "Cash sales",
      "Cash refunds",
      "Pay-ins",
      "Pay-outs",
      "Expected cash",
      "Counted cash",
    ]) {
      expectMoney(field(label));
    }
    // Expected and counted are the results the variance compares; the variance is the total.
    for (const label of ["Expected cash", "Counted cash"]) {
      expect(field(label).closest(".field-row")?.classList.contains("field-row--result")).toBe(
        true,
      );
    }
    // RT-1015: the cash reconciliation is the receipt card; the variance is its figure.
    const receipt = screen.getByRole("region", { name: "Cash reconciliation" });
    expect(receipt.classList.contains("receipt-card")).toBe(true);
    expect(within(receipt).getByRole("heading", { level: 2 }).textContent).toBe(
      "Cash reconciliation",
    );
    expect(receipt.contains(variance())).toBe(true);
    const movements = within(screen.getByRole("region", { name: "Cash movements" }));
    expectNumericColumn(movements.getByRole("table"), "Amount");
    // Machine ids stay mono.
    expect(field("Shift ID").classList.contains("field-row__value--mono")).toBe(true);
  });

  test("RT-974: the close kind is a status in the page header, not a summary row", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ closeKind: "forced", forcedReason: "Cashier left the shift open" }),
    });
    renderDetail();
    await screen.findByText("Shift summary");
    expect(headerStatus("Close kind").textContent).toBe("Close kind: Forced close");
    expect(screen.queryByText("Close kind", { selector: "dt" })).toBeNull();
  });

  test("RT-1015: the six sections carry their index badges in reading order, beside the title", async () => {
    renderDetail();
    await screen.findByText("Shift summary");
    const badges = [...document.querySelectorAll(".section-index")];
    expect(badges.map((b) => b.textContent)).toEqual(["01", "02", "03", "04", "05", "06"]);
    for (const badge of badges) expect(badge.getAttribute("aria-hidden")).toBe("true");
    const order = [
      "Shift summary",
      "Cash reconciliation",
      "Cash movements",
      "Void cash",
      "Variance approval",
      "Returns refunded in cash",
    ];
    const titles = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual(order);
  });

  describe("RTV-101: void cash", () => {
    const SALE = "0190f000-0000-7000-8000-0000000000e1";
    const VOID = "0190f000-0000-7000-8000-0000000000e2";
    const APPROVAL = "0190f000-0000-7000-8000-0000000000e3";
    const payout = {
      kind: "payout",
      amount: "50.0000",
      saleId: SALE,
      voidRef: VOID,
      outcome: "claimed",
      saleExternalId: null,
      reason: null,
      paidAt: null,
      approvalId: null,
      approvedByUserId: null,
      requestedByUserId: null,
      findings: [],
    };
    const exception = {
      ...payout,
      kind: "exception",
      amount: "12.5000",
      saleId: null,
      voidRef: null,
      outcome: null,
      saleExternalId: "2026-10-07-0042",
      reason: "void_refused",
      paidAt: "2026-10-07T12:00:00Z",
      approvalId: APPROVAL,
      approvedByUserId: USER_B,
      requestedByUserId: USER_C,
      findings: ["sale_unknown", "approver_unverified"],
    };
    const show = async (over: Record<string, unknown>): Promise<HTMLElement> => {
      consoleGetShiftClose.mockResolvedValue({ status: 200, data: detail(over) });
      renderDetail();
      return screen.findByRole("region", { name: "Void cash" });
    };

    test.each([
      ["an older till", { voidCashReported: false, voidCashToCheck: false, voidCashLines: [] }],
      ["an older API", {}],
    ])("%s: unknown, never none", async (_label, over) => {
      const section = await show(over);
      expect(section.textContent).toContain("Unknown: the POS terminal did not report void cash");
      expect(screen.queryByText("Void cash to check")).toBeNull();
    });

    test("a till that reported none says none", async () => {
      const section = await show({
        voidCashReported: true,
        voidCashToCheck: false,
        voidCashLines: [],
      });
      expect(section.textContent).toContain("reported no cash handed back for voided sales");
    });

    test("a payout whose void the server does not find shows the void's id as a void's, with no link", async () => {
      const section = await show({
        voidCashReported: true,
        voidCashToCheck: true,
        voidCashLines: [
          { ...payout, saleId: null, outcome: "unresolved", findings: ["void_missing"] },
        ],
      });
      expect(within(section).getAllByRole("cell")[1].textContent).toBe(`Void ${VOID}`);
      expect(within(section).queryByRole("link")).toBeNull();
      expect(headerStatus("Void cash").textContent).toContain("Void cash to check");
    });

    test("the approver and the requester are named", async () => {
      const APPROVER = "0190f000-0000-7000-8000-0000000000f1";
      const REQUESTER = "0190f000-0000-7000-8000-0000000000f2";
      knownNames.set(APPROVER, "Mona Hassan").set(REQUESTER, "Omar Adel");
      const section = await show({
        voidCashReported: true,
        voidCashToCheck: true,
        voidCashLines: [{ ...exception, approvedByUserId: APPROVER, requestedByUserId: REQUESTER }],
      });
      knownNames.clear();
      expect(within(section).getByText("Mona Hassan")).toBeDefined();
      expect(within(section).getByText("Omar Adel")).toBeDefined();
    });

    test("each line shows its sale, amount, reason, people and what the server found", async () => {
      const section = await show({
        voidCashReported: true,
        voidCashToCheck: true,
        voidCashLines: [
          payout,
          { ...payout, outcome: "unresolved" },
          exception,
          { ...exception, reason: "later_code", findings: ["later_code"] },
        ],
      });
      expect(screen.getByText("Void cash to check")).toBeDefined();
      const cells = within(section)
        .getAllByRole("row")
        .slice(1)
        .map((r) =>
          within(r)
            .getAllByRole("cell")
            .map((c) => c.textContent),
        );
      expect(cells[0]).toEqual([
        "Paid against a void",
        SALE,
        "50.00 EGP",
        "",
        "",
        "",
        "",
        "Nothing to report",
      ]);
      expect(cells[1][7]).toBe("Not accepted when the close was recorded");
      expect(cells[2].slice(0, 4)).toEqual([
        "Manager approval, not confirmed",
        "2026-10-07-0042",
        "12.50 EGP",
        "The server refused the void",
      ]);
      // 12:00Z in Dubai (+4).
      expect(cells[2][4]).toContain("16:00");
      expect([cells[2][5], cells[2][6]]).toEqual([USER_B, USER_C]);
      expect(cells[2][7]).toBe(
        "The sale is not in this storeThe approver is not an active manager of the store now",
      );
      // A code this build does not know is worded, never shown raw.
      expect([cells[3][3], cells[3][7]]).toEqual(["Unknown reason", "Unknown finding"]);
      expect(
        within(section)
          .getAllByRole("link")
          .map((a) => a.getAttribute("href")),
      ).toEqual([`/sales/${SALE}`, `/sales/${SALE}`]);
    });
  });

  test("RT-1015: the receipt card shows the served variance and every ledger figure as served", async () => {
    consoleGetShiftClose.mockResolvedValue({
      status: 200,
      data: detail({ currencyCode: "USD", variance: "-40.0000", countedCash: "2810.0000" }),
    });
    renderDetail();
    await screen.findByText("Cash reconciliation");
    const receipt = screen.getByRole("region", { name: "Cash reconciliation" });
    expect(receipt.tagName).toBe("SECTION");
    expect(within(receipt).getByText("-40.00 USD")).toBeDefined();
    expect(within(receipt).getByText("Short")).toBeDefined();
    expect(within(receipt).getByText("Variance (counted − expected)")).toBeDefined();
    const ledger = [
      ["Opening float", "500.00 USD"],
      ["Cash sales", "2,500.00 USD"],
      ["Cash refunds", "100.00 USD"],
      ["Pay-ins", "0.00 USD"],
      ["Pay-outs", "50.00 USD"],
      ["Expected cash", "2,850.00 USD"],
      ["Counted cash", "2,810.00 USD"],
    ];
    for (const [label, value] of ledger) {
      expect(within(field(label)).getByText(value)).toBeDefined();
      expect(receipt.contains(field(label))).toBe(true);
    }
    // The perforation and the sign marks are decoration only.
    expect(receipt.querySelector(".receipt-card__perf")?.getAttribute("aria-hidden")).toBe("true");
    for (const sign of receipt.querySelectorAll(".shift-sign")) {
      expect(sign.getAttribute("aria-hidden")).toBe("true");
    }
  });

  test("RT-1015: the time bar sits under the header with its text equivalent", async () => {
    renderDetail();
    await screen.findByText("Shift summary");
    await waitFor(() => expect(readStore).toHaveBeenCalled());
    const bar = screen.getByRole("img", { name: /^Opened .*, closed .*, recorded on the server / });
    expect(bar.closest(".shift-timebar")).not.toBeNull();
    expect(screen.getByText("Shift duration")).toBeDefined();
  });

  test("RT-1015: a missing close is the 404 empty state in a panel, not a banner", async () => {
    consoleGetShiftClose.mockResolvedValue(failure(404));
    renderDetail();
    const message = await screen.findByText("This shift close is not available.");
    expect(message.closest(".section-panel")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
