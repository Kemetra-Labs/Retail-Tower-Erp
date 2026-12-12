import { RecordPanel } from "@/next/sales/RecordPanel";
import { salesCopyFor } from "@/next/sales/copy";
import { receiptHref, targetHref } from "@/next/today/RecordPanel";
import { todayCopyFor } from "@/next/today/copy";
import { fixFirstOf } from "@/sales-core/postingFailureLogic";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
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
    ["unmapped_account", "mapping"],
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
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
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
          reconciliationDocumentRef: null,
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
vi.mock("@/sales-core/usePostingRepair", () => ({
  usePostingRepair: () => ({
    outcome: undefined,
    pending: undefined,
    canRetry: false,
    confirm: async () => {},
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
});

function mount(): void {
  render(
    <MemoryRouter>
      <RecordPanel
        c={salesCopyFor("en")}
        scope={{ tenantId: "t1", tenantName: "T", activeStoreId: STORE, role: "owner" }}
        sys
        saleRef={SALE}
        storeId={STORE}
        allowed={new Set()}
        onClose={() => {}}
      />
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
    mount();
    const link = screen.getByRole("link", { name: new RegExp(c.fixMappingLink) });
    expect(link.getAttribute("href")).toBe("/next/books/links");
    expect(link.className).toMatch(/d-btn--primary/);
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
