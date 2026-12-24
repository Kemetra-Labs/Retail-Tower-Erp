import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import type { ReorderExplanation } from "@/lib/reorder-suggestions-queries";
import { causeKey, isTrusted, movementKey, reasonKey, rowReasonKey } from "@/lib/stockWhyLogic";
import { StockWhyPanel, WhyButton, type WhyTarget } from "@/next/stock/StockWhyPanel";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-54 the "why this number" panel, over the mocked wrapper: trust first, no days of cover for an
 * untrusted figure, nulls and unknown codes in words, causes never called proven, one read per
 * opening, the error states, focus and the Arabic copy.
 */
const STORE = "11111111-1111-4111-8111-111111111111";
const PRODUCT = "22222222-2222-4222-8222-222222222222";
const TARGET: WhyTarget = {
  storeId: STORE,
  storeName: "Nasr City",
  productId: PRODUCT,
  productName: "Olive oil 1L",
};

vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: "owner",
      memberships: [{ tenant_id: "t1", store_access_kind: "all" }],
    },
  }),
}));
const read = vi.fn();
vi.mock("@/lib/reorder-suggestions-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/reorder-suggestions-queries")>()),
  consoleGetReorderExplanation: (...a: unknown[]) => read(...a),
}));

type Trust = ReorderExplanation["trust"];
const TRUSTED: Trust = {
  state: "trusted",
  reason: null,
  salesLowerStock: true,
  lastCountedAt: "2026-12-10T10:00:00Z",
};

function explanation(over: Partial<ReorderExplanation> = {}): ReorderExplanation {
  return {
    storeId: STORE,
    storeName: "Nasr City",
    storeStatus: "active",
    productId: PRODUCT,
    productName: "Olive oil 1L",
    stockingUnit: "bottle",
    sellableOnHand: "10.0000",
    trust: TRUSTED,
    coverState: "ok",
    daysOfCover: "5.0",
    window: { from: "2026-11-17", to: "2026-12-14" },
    coveredDays: 28,
    unitsSold: "56.0000",
    velocityPerDay: "2.0000",
    velocityMayUnderstate: false,
    unitMismatchLines: 0,
    paceChange: {
      last7Days: { unitsSold: "28.0000", velocityPerDay: "4.0000" },
      previous21Days: { unitsSold: "28.0000", velocityPerDay: "1.3333" },
    },
    movements: [
      { kind: "sold", quantity: "-56.0000", count: 31 },
      { kind: "delivered", quantity: "24.0000", count: 1 },
    ],
    lastDelivery: { at: "2026-11-20T09:00:00Z", quantity: "24.0000", source: "supplier" },
    inboundInTransit: "0.0000",
    askedButUnavailable: { events: 0, quantityRequested: 0 },
    causes: [
      { code: "sold_more_than_received", quantity: "32.0000" },
      { code: "selling_faster", quantity: "18.6667" },
    ],
    asOf: "2026-12-15T10:00:00Z",
    completeness: "received_only",
    gaps: ["terminals_may_hold_unsent_sales"],
    ...over,
  };
}

const untrusted = (reason: Trust["reason"], over: Partial<Trust> = {}): Trust => ({
  ...TRUSTED,
  state: "not_trusted",
  reason,
  ...over,
});

function Host(): React.JSX.Element {
  const [target, setTarget] = useState<WhyTarget | null>(null);
  return (
    <div data-ui="vnext">
      <WhyButton target={TARGET} onOpen={setTarget} />
      {target ? <StockWhyPanel target={target} onClose={() => setTarget(null)} /> : null}
    </div>
  );
}

async function open(data?: ReorderExplanation): Promise<HTMLElement> {
  if (data) read.mockResolvedValue({ status: 200, data });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <OverlayRootProvider value={document.body}>
        <Host />
      </OverlayRootProvider>
    </QueryClientProvider>,
  );
  const button = screen.getByRole("button");
  button.focus();
  fireEvent.click(button);
  const dialog = await screen.findByRole("dialog");
  if (data) await waitFor(() => expect(dialog.querySelector(".d-kv")).toBeTruthy());
  return dialog;
}

/** The value beside a label in the figures. */
function fact(dialog: HTMLElement, label: string): string {
  const dt = [...dialog.querySelectorAll("dt")].find((n) => n.textContent === label);
  return dt?.nextElementSibling?.textContent ?? `no "${label}"`;
}

beforeEach(() => {
  setLocale("en");
  read.mockReset();
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("a trusted figure", () => {
  test("says so first, with the count behind it, then the served figures", async () => {
    const d = await open(explanation());
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(STORE, PRODUCT);
    const note = d.querySelector(".d-note") as HTMLElement;
    expect(note.textContent).toContain("The stock figure can be trusted");
    expect(note.textContent).toContain("Last counted");
    expect(note.compareDocumentPosition(d.querySelector(".d-kv") as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(fact(d, "Recorded stock")).toBe("10 bottle");
    expect(fact(d, "Days of cover")).toBe("5");
    expect(fact(d, "Sold in the period")).toBe("56 bottle");
    expect(fact(d, "Sold per day, last 7 days")).toBe("4");
    expect(fact(d, "Sold per day, the 21 days before")).toBe("1.3333");
    expect(fact(d, "Last delivery")).toMatch(/^24 bottle from a supplier, /);
  });

  test("the causes keep the served order and are never called proven", async () => {
    const d = await open(explanation());
    const lines = [...d.querySelectorAll(".d-lines")][0]?.querySelectorAll("li") ?? [];
    expect([...lines].map((l) => l.textContent)).toEqual([
      "Sold more than was received: 32 bottle more",
      "Selling faster: 18.6667 bottle more in the last 7 days than the earlier pace gives",
    ]);
    expect(within(d).getByText(/Not a proven cause/)).toBeTruthy();
  });

  test("the movements are signed, with their number of entries", async () => {
    const d = await open(explanation());
    const lines = [...d.querySelectorAll(".d-lines")][1]?.querySelectorAll("li") ?? [];
    expect([...lines].map((l) => l.textContent)).toEqual([
      "SoldEntries: 31-56 bottle",
      "Delivered by suppliersEntries: 124 bottle",
    ]);
  });

  test("a shop whose sales do not lower stock is told so even when the figure is trusted", async () => {
    const d = await open(explanation({ trust: { ...TRUSTED, salesLowerStock: false } }));
    expect(within(d).getByText("Sales in this business do not lower recorded stock.")).toBeTruthy();
  });
});

describe("a figure that is not trusted", () => {
  test("no days of cover, the recorded stock still shown, and the reason in words", async () => {
    const d = await open(
      explanation({
        trust: untrusted("never_counted", { lastCountedAt: null }),
        coverState: "unknown",
        daysOfCover: null,
      }),
    );
    const note = within(d).getByRole("alert");
    expect(note.textContent).toContain("Do not rely on this stock figure yet");
    expect(note.textContent).toContain("never been counted");
    expect(fact(d, "Days of cover")).toBe("Not reliable yet");
    expect(fact(d, "Recorded stock")).toBe("10 bottle");
    expect(fact(d, "Last applied count")).toBe("None");
  });

  test("a cover served beside an untrusted figure is still not shown", async () => {
    const d = await open(explanation({ trust: untrusted("sale_held_back") }));
    expect(fact(d, "Days of cover")).toBe("Not reliable yet");
  });

  test("the sales switch is named once, not twice", async () => {
    const d = await open(
      explanation({ trust: untrusted("sales_do_not_lower_stock", { salesLowerStock: false }) }),
    );
    expect(d.textContent?.match(/do not lower recorded stock/g)).toHaveLength(1);
  });

  test("a refused count is not answered with advice to count again (RTV-43 owns that exit)", async () => {
    const d = await open(explanation({ trust: untrusted("last_count_not_applied") }));
    expect(within(d).getByRole("alert").textContent).not.toMatch(/again|recount/i);
  });

  test("a reason this build does not know is still not trusted", async () => {
    const d = await open(
      explanation({ trust: untrusted("a_later_reason" as unknown as Trust["reason"]) }),
    );
    expect(within(d).getByRole("alert").textContent).toContain("does not know yet");
    expect(fact(d, "Days of cover")).toBe("Not reliable yet");
  });
});

describe("codes", () => {
  test("trusted needs both the state and no reason", () => {
    expect(isTrusted(TRUSTED)).toBe(true);
    expect(isTrusted({ ...TRUSTED, reason: "never_counted" })).toBe(false);
    expect(isTrusted(untrusted(null))).toBe(false);
  });

  test("a row says its reason, but not one said above the list or by its own figure", () => {
    expect(rowReasonKey(TRUSTED)).toBeNull();
    expect(rowReasonKey(untrusted("never_counted"))).toBe("stockWhy.reason.neverCounted");
    expect(rowReasonKey(untrusted("sales_do_not_lower_stock"))).toBeNull();
    expect(rowReasonKey(untrusted("stock_below_zero"))).toBeNull();
    expect(rowReasonKey(untrusted(null))).toBe("stockWhy.reason.other");
  });

  test("an inherited name is not a code", () => {
    expect(reasonKey(untrusted("toString" as unknown as Trust["reason"]))).toBe(
      "stockWhy.reason.other",
    );
    expect(causeKey("constructor")).toBeUndefined();
    expect(movementKey("constructor")).toBe("stockWhy.kind.other");
  });
});

describe("gaps in the records", () => {
  test("nulls are words, never 0", async () => {
    const d = await open(
      explanation({
        stockingUnit: null,
        sellableOnHand: null,
        coverState: "unknown",
        daysOfCover: null,
        // The contract's empty period: it starts the day after it ends.
        window: { from: "2026-12-15", to: "2026-12-14" },
        coveredDays: 0,
        unitsSold: "0.0000",
        velocityPerDay: "0.0000",
        paceChange: null,
        movements: [],
        lastDelivery: null,
        causes: [],
      }),
    );
    expect(fact(d, "Recorded stock")).toBe("Unknown");
    expect(fact(d, "Days of cover")).toBe("Unknown: no stock record");
    expect(fact(d, "Sold per day")).toBe("Unknown");
    expect(fact(d, "Sold per day, last 7 days")).toBe('no "Sold per day, last 7 days"');
    expect(fact(d, "Last delivery")).toBe("No delivery on record");
    // An empty period proves nothing about the product: no 0 sold, no causes, no movements.
    expect(fact(d, "Sold in the period")).toBe("No complete day of sales yet");
    expect(d.textContent).not.toContain("What the records show");
    expect(d.textContent).not.toContain("Stock movements in the period");
  });

  test("a short history says how many days it rests on; a full period with nothing in it says so", async () => {
    const d = await open(explanation({ coveredDays: 9, movements: [], causes: [] }));
    expect(fact(d, "Sold in the period")).toBe("56 bottle Days of sales counted: 9 of 28");
    expect(within(d).getByText("No stock movements in this period.")).toBeTruthy();
    expect(
      within(d).getByText("The records show none of the causes this page checks."),
    ).toBeTruthy();
    cleanup();
    expect(fact(await open(explanation()), "Sold in the period")).toBe("56 bottle");
  });

  test("lines in another unit, turned-away customers and a transfer are said", async () => {
    const d = await open(
      explanation({
        unitMismatchLines: 2,
        velocityMayUnderstate: true,
        askedButUnavailable: { events: 3, quantityRequested: 7 },
        lastDelivery: { at: "2026-11-20T09:00:00Z", quantity: "6.0000", source: "transfer" },
        causes: [{ code: "no_delivery", quantity: null }],
      }),
    );
    expect(within(d).getByText("Lines in another unit, not counted: 2")).toBeTruthy();
    expect(within(d).getByText("Demand may be higher than sales")).toBeTruthy();
    expect(fact(d, "Customers turned away")).toBe("3");
    expect(fact(d, "Last delivery")).toMatch(/^6 bottle by transfer, /);
    expect(within(d).getByText("Nothing was received in this period")).toBeTruthy();
  });

  test("a cause this build does not know is left out", async () => {
    const later = { code: "a_later_cause", quantity: "1.0000" };
    const d = await open(
      explanation({ causes: [later as unknown as ReorderExplanation["causes"][number]] }),
    );
    expect(
      within(d).getByText("The records show none of the causes this page checks."),
    ).toBeTruthy();
  });
});

describe("the panel", () => {
  test("a failed read says so with its request id and a retry; no figure is shown", async () => {
    read.mockResolvedValueOnce({
      status: 500,
      error: { error: { code: "internal", message: "x", request_id: "req-1" } },
    });
    const d = await open();
    expect(await within(d).findByText(/Could not load the explanation/)).toBeTruthy();
    expect(within(d).getByText("req-1")).toBeTruthy();
    expect(d.querySelector(".d-kv")).toBeNull();
    read.mockResolvedValueOnce({ status: 200, data: explanation() });
    fireEvent.click(within(d).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(d.querySelector(".d-kv")).toBeTruthy());
  });

  test("a product the store does not carry has no explanation and no retry", async () => {
    read.mockResolvedValueOnce({ status: 404, error: {} });
    const d = await open();
    expect(await within(d).findByText(/There is no explanation/)).toBeTruthy();
    expect(within(d).queryByRole("button", { name: "Try again" })).toBeNull();
  });

  test("Escape closes it and focus returns to the button that opened it", async () => {
    await open(explanation());
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button"));
  });

  test("the button names its product and store; Arabic copy", async () => {
    setLocale("ar");
    const d = await open(explanation({ trust: untrusted("never_counted") }));
    expect(d.textContent).toContain("لا تعتمد على رقم المخزون بعد");
    expect(fact(d, "أيام التغطية")).toBe("لا يُعتمد عليه بعد");
    expect(document.querySelector("[aria-haspopup=dialog]")?.getAttribute("aria-label")).toBe(
      "لماذا؟ Olive oil 1L، Nasr City",
    );
  });
});
