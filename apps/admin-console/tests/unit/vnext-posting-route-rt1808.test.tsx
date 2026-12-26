import { zonePlace } from "@/lib/timezones";
import { Receipts } from "@/next/sales/Receipts";
import { RecordPanel } from "@/next/sales/RecordPanel";
import { salesCopyFor } from "@/next/sales/copy";
import { receiptHref, targetHref } from "@/next/today/RecordPanel";
import { todayCopyFor } from "@/next/today/copy";
import { OverlayRootProvider } from "@/next/ui";
import { fixFirstOf } from "@/sales-core/postingFailureLogic";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1808 (UX journey council F1, F2, F12): Today's unposted sale opens where ERP rejections are
 * listed, each first record opens its own receipt, the count says its window, and a deterministic
 * rejection offers its fix before any "send again".
 */
const STORE = "0190f000-0000-7000-8000-0000000005a1";
const SALE = "0190f000-0000-7000-8000-0000000007a1";

describe("Today → the failed sale (AC1)", () => {
  test("the posting row opens Books › Sync, never Repair (the capture-sync queue)", () => {
    expect(targetHref("posting", [STORE], "")).toBe(`/next/books/sync?store=${STORE}`);
    expect(targetHref("posting", [], "")).not.toMatch(/repair/);
  });

  test("a first record links to its receipt: store, business day, number, panel open", () => {
    const href = receiptHref({
      saleRef: SALE,
      storeRef: STORE,
      businessDate: "2026-12-10",
      saleNumber: "R-0042",
    });
    const url = new URL(href, "https://x");
    expect(url.pathname).toBe("/next/sales/receipts");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      store: STORE,
      date: "2026-12-10",
      number: "R-0042",
      sel: SALE,
    });
  });

  test("a sale with no number still opens its record panel", () => {
    const url = new URL(
      receiptHref({ saleRef: SALE, storeRef: STORE, businessDate: "2026-12-10", saleNumber: null }),
      "https://x",
    );
    expect(url.searchParams.has("number")).toBe(false);
    expect(url.searchParams.get("sel")).toBe(SALE);
  });
});

describe("count windows (AC2)", () => {
  test.each(["ar", "en"] as const)("%s: Today's posting count names its 30-day window", (l) => {
    const why = todayCopyFor(l).source.posting.why;
    expect(why).toMatch(l === "ar" ? /30 يومًا/ : /last 30 days/);
  });
});

describe("retry gating (AC3)", () => {
  test.each([
    ["validation", "data"],
    ["unmapped_item", "mapping"],
    ["unmapped_store", "mapping"],
    ["unmapped_account", "account"],
    ["closed_period", "period"],
    ["retry_budget_exhausted", null],
    ["other", null],
    [null, null],
    ["toString", null],
  ])("category %s → fix first: %s", (category, fix) => {
    expect(fixFirstOf(category)).toBe(fix);
  });
});

let category: string | null = "validation";
const ROW = {
  saleRef: SALE,
  storeRef: STORE,
  saleNumber: "R-0042",
  businessDate: "2026-12-10",
  occurredAt: "2026-12-10T10:00:00Z",
  device: { label: "Till 1" },
  operator: { displayName: "Mona" },
  currencyCode: "EGP",
  posTotal: "30.0000",
  syncStatus: "synced",
  voided: false,
  returnState: "none",
  erpPostingState: "failed",
};
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleList: () => ({
    rows: [ROW],
    isLoading: false,
    ended: true,
    hasMore: false,
    isFetchingNextPage: false,
    retry: () => {},
    loadMore: () => {},
  }),
  useSaleDetail: () => ({
    isLoading: false,
    retry: () => {},
    detail: {
      summary: {
        saleRef: SALE,
        storeRef: STORE,
        saleNumber: "R-0042",
        businessDate: "2026-12-10",
        occurredAt: "2026-12-10T10:00:00Z",
        device: { label: "Till 1" },
        operator: { displayName: "Mona" },
        currencyCode: "EGP",
        posTotal: "30.0000",
        erpPostingState: "failed",
      },
      storeTimezone: "Africa/Cairo",
      erpPosting: { sale: "failed", reversal: "none" },
      erpPostingFailure: {
        disclosure: "full",
        sale: {
          rejectionCategory: category,
          deadLetteredAt: "2026-12-10T11:00:00Z",
          reason: "TrackedLineRejected",
          reconciliationDocumentRef: { doctype: "Sales Invoice", name: "SINV-0001" },
          repair: { workItemRef: "w-1" },
        },
        reversal: null,
      },
      tenderState: "recorded",
      tenders: [],
      lines: [],
      changeGiven: null,
    },
  }),
}));
let vatPerProduct = "off";
const asked = vi.fn();
const readAgain = vi.fn();
const confirmRepair = vi.fn(async (..._args: unknown[]) => {});
vi.mock("@/sales-core/useVatPerProduct", () => ({
  useVatPerProduct: (_tenant: string, ask: boolean) => {
    asked(ask);
    return { state: ask ? vatPerProduct : "off", retry: readAgain };
  },
}));
vi.mock("@/sales-core/usePostingRepair", () => ({
  usePostingRepair: () => ({
    outcome: undefined,
    pending: undefined,
    canRetry: false,
    confirm: (...args: unknown[]) => confirmRepair(...args),
    retry: async () => {},
    reset: () => {},
  }),
}));

beforeEach(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  category = "validation";
  vatPerProduct = "off";
  asked.mockClear();
  confirmRepair.mockClear();
});

function mount(allowed: ReadonlySet<string> = new Set(), role = "owner"): void {
  render(
    <MemoryRouter>
      <OverlayRootProvider value={document.body}>
        <RecordPanel
          c={salesCopyFor("en")}
          scope={{ tenantId: "t1", tenantName: "T", activeStoreId: STORE, role }}
          sys
          saleRef={SALE}
          storeId={STORE}
          allowed={allowed}
          onClose={() => {}}
        />
      </OverlayRootProvider>
    </MemoryRouter>,
  );
}

const c = salesCopyFor("en");
const sendButton = () =>
  screen
    .getAllByRole("button")
    .find(
      (b) => b.textContent?.includes(c.sendAgain) || b.textContent?.includes(c.sendAgainAfterFix),
    );

describe("receipt panel: read the VAT category again (RTV-135)", () => {
  const LABEL = "Read the VAT category of every product on this sale again";
  const open = () => fireEvent.click(sendButton() as HTMLElement);
  const send = () => fireEvent.click(screen.getByRole("button", { name: c.confirmYes }));

  test("while VAT per product is off the confirmation is as before", () => {
    mount();
    expect(asked).not.toHaveBeenCalledWith(true); // the setting is read only for an open confirmation
    open();
    expect(asked).toHaveBeenLastCalledWith(true);
    expect(screen.queryByRole("checkbox")).toBeNull();
    send();
    expect(confirmRepair).toHaveBeenCalledWith("sale", "w-1", false);
  });

  test("the choice starts unticked, is sent when ticked, and is not kept for the next time", () => {
    vatPerProduct = "on";
    mount();
    open();
    const box = screen.getByRole("checkbox", { name: LABEL }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    send();
    expect(confirmRepair).toHaveBeenLastCalledWith("sale", "w-1", true);
    open();
    expect((screen.getByRole("checkbox", { name: LABEL }) as HTMLInputElement).checked).toBe(false);
    send();
    expect(confirmRepair).toHaveBeenLastCalledWith("sale", "w-1", false);
  });
});

describe("receipt panel: the VAT setting is not known (RTV-135)", () => {
  const openConfirm = () => fireEvent.click(sendButton() as HTMLElement);
  const sendNow = () => screen.getByRole("button", { name: c.confirmYes }) as HTMLButtonElement;

  test("while it is read, nothing can be sent past the choice", () => {
    vatPerProduct = "checking";
    mount();
    openConfirm();
    expect(sendNow().disabled).toBe(true);
  });

  test("when it cannot be read, the person is told and can check again", () => {
    vatPerProduct = "unread";
    mount();
    openConfirm();
    expect(screen.getByText(/Could not check whether the VAT categories/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(readAgain).toHaveBeenCalledTimes(1);
    expect(sendNow().disabled).toBe(false);
  });
});

describe("receipt panel: the first action (AC3)", () => {
  test("a validation rejection says what to fix; send again is secondary and comes after", () => {
    mount();
    expect(screen.getByText(c.fixFirst.data)).toBeTruthy();
    const send = sendButton();
    expect(send?.textContent).toContain(c.sendAgainAfterFix);
    expect(send?.className).not.toMatch(/d-btn--primary/);
    // The fix note precedes the button in reading order.
    const note = screen.getByText(c.fixFirst.data);
    expect(
      note.compareDocumentPosition(send as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("a mapping rejection's first action opens Links", () => {
    category = "unmapped_store";
    mount(new Set(["/erp-connection"]));
    const link = screen.getByRole("link", { name: new RegExp(c.fixMappingLink) });
    expect(link.getAttribute("href")).toBe("/next/books/links");
    expect(link.className).toMatch(/d-btn--primary/);
    expect(sendButton()?.className).not.toMatch(/d-btn--primary/);
  });

  test("Links is not offered to a person the nav model does not give it to", () => {
    category = "unmapped_store";
    mount(new Set());
    expect(screen.getByText(c.fixFirst.mapping)).toBeTruthy();
    expect(screen.queryByRole("link", { name: new RegExp(c.fixMappingLink) })).toBeNull();
  });

  test("a missing ERPNext account is fixed in ERPNext: no Links button, send again secondary", () => {
    category = "unmapped_account";
    mount(new Set(["/erp-connection"]));
    expect(screen.getByText(c.fixFirst.account)).toBeTruthy();
    expect(screen.queryByRole("link", { name: new RegExp(c.fixMappingLink) })).toBeNull();
    expect(sendButton()?.className).not.toMatch(/d-btn--primary/);
  });

  test("a transient rejection keeps send again as the primary action", () => {
    category = "retry_budget_exhausted";
    mount();
    expect(screen.queryByText(c.fixFirst.data)).toBeNull();
    const send = sendButton();
    expect(send?.textContent).toContain(c.sendAgain);
    expect(send?.className).toMatch(/d-btn--primary/);
  });
});

function Where(): React.JSX.Element {
  return <output data-testid="where">{useLocation().search}</output>;
}

describe("Receipts failed-posting banner (AC1)", () => {
  test("narrows the list to the failed receipts on screen, never Repair", () => {
    render(
      <MemoryRouter initialEntries={["/next/sales/receipts?date=2026-12-10"]}>
        <Receipts
          c={c}
          scope={{ tenantId: "t1", tenantName: "T", activeStoreId: STORE, role: "owner" }}
          sys
          stores={[{ id: STORE }]}
          storesState="ready"
          storesRetry={() => {}}
          today="2026-12-10"
          allowed={new Set(["/erp-connection", "/sales-needing-repair"])}
        />
        <Where />
      </MemoryRouter>,
    );
    expect(document.querySelector('a[href*="/next/books/repair"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: c.openQueue }));
    expect(new URLSearchParams(screen.getByTestId("where").textContent ?? "").get("erp")).toBe(
      "failed",
    );
    // Already narrowed: the banner keeps its count but offers nothing more.
    expect(screen.queryByRole("button", { name: c.openQueue })).toBeNull();
  });
});

describe("RT-1812: raw ERP evidence stays folded", () => {
  test("the stored reply sits under Technical detail; the zone is said as a city", () => {
    mount();
    const reply = screen.getByText("TrackedLineRejected");
    const details = reply.closest("details");
    expect(details).toBeTruthy();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe(c.techDetail);
    expect(screen.queryByText("Africa/Cairo")).toBeNull();
    expect(screen.getByText(c.storeTimeIn("Cairo"))).toBeTruthy();
  });

  test("the ERP document row is folded too", () => {
    category = "validation";
    mount();
    expect(screen.getByText(c.document).closest("details")).toBeTruthy();
  });

  test("Arabic says the store's city; an uncurated zone reads its place name", () => {
    const ar = salesCopyFor("ar");
    expect(ar.techDetail).toBe("تفاصيل تقنية");
    expect(ar.storeTimeIn(zonePlace("Africa/Cairo", "ar"))).toBe("بتوقيت المتجر: القاهرة");
    expect(zonePlace("America/Port_of_Spain", "en")).toBe("Port of Spain");
  });
});
