import { setLocale } from "@/i18n/locale";
import { transfers as transfersAr } from "@/i18n/messages/ar/transfers";
import { transfers as transfersEn } from "@/i18n/messages/en/transfers";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { purchasingKeys } from "@/lib/usePurchasing";
import { writeOffLimitCopyFor } from "@/next/org/writeOffLimitCopy";
import { writeOffsCopyFor } from "@/next/stock/writeOffsCopy";
import { todayCopyFor } from "@/next/today/copy";
import { invalidateAfterWrite } from "@/stock-core/useWriteOffs";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CAIRO,
  ME,
  MOVE,
  R1,
  R_NEW,
  SAMI,
  TRANSFER,
  listOf,
  returnRequest,
  shortCloseRequest,
  writeOff,
} from "./write-off-fixtures";
import { LIST, STORES, mount } from "./write-off-harness";

/**
 * RTV-46: a return to a supplier and a transfer closed short wait in the same list as the
 * write-offs. Each says what it is, what approving it does, and never offers the write-off form.
 */
let role = "owner";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
const NADIA = "0190f000-0000-7000-8000-0000000000a3";
vi.mock("@/lib/usePeopleNames", () => ({
  usePeopleNames: (ids: (string | null)[]) =>
    new Map(
      [
        [SAMI, "Sami"],
        [NADIA, "Nadia"],
      ].filter(([id]) => ids.includes(id as string)) as [string, string][],
    ),
}));

const api = vi.hoisted(() => ({
  listWriteOffRequests: vi.fn(),
  getWriteOffRequest: vi.fn(),
  approveWriteOffRequest: vi.fn(),
  rejectWriteOffRequest: vi.fn(),
}));
vi.mock("@/lib/write-off-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/write-off-queries")>()),
  ...api,
}));
const stock = vi.hoisted(() => ({ getOnHand: vi.fn(), listStockLocations: vi.fn() }));
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  ...stock,
}));
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: async () => ({ status: 200, data: STORES }),
}));

const ok = <T,>(data: T, status = 200) => ({ status, data });
const DETAIL = `${LIST}/${CAIRO}/${R1}`;
const click = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const inConfirm = () => within(screen.getByRole("alertdialog"));
const AGAIN = "Once it is approved, stock goes down again. Count the product after the approval.";
const COUNTED = {
  lineNo: 1,
  id: MOVE,
  kind: "count",
  committed: true,
  quantity: null,
  at: "2026-12-21T00:00:00Z",
};
/** The value beside a label on the request's page. */
const fact = (label: string) => screen.getByText(label, { selector: "dt" }).parentElement;

async function open(request: unknown): Promise<void> {
  api.getWriteOffRequest.mockResolvedValue(ok(request));
  mount(DETAIL);
  await screen.findByRole("heading", { level: 2 });
  await screen.findByText("Request", { selector: "dt" });
}

beforeEach(() => {
  setLocale("en");
  resetRateLimit();
  role = "owner";
  for (const fn of [...Object.values(api), ...Object.values(stock)]) fn.mockReset();
  stock.getOnHand.mockResolvedValue(
    ok({ quantity: "10.0000", stockingUnit: "kg", sellableQuantity: "10.0000" }),
  );
  stock.listStockLocations.mockResolvedValue(ok({ items: [] }));
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("in the waiting list", () => {
  test("each row says what it is, and why", async () => {
    api.listWriteOffRequests.mockResolvedValue(
      ok(listOf([writeOff(), returnRequest({ id: R_NEW }), shortCloseRequest({ id: TRANSFER })])),
    );
    mount(LIST);
    const list = within(await screen.findByRole("list", { name: "Write-offs" }));
    expect(list.getByText("Write-off")).toBeTruthy();
    expect(list.getByText("Return to a supplier")).toBeTruthy();
    expect(list.getByText("Transfer closed short")).toBeTruthy();
    expect(list.getByText("Nile Foods")).toBeTruthy();
    expect(list.getByText("Fell off the van")).toBeTruthy();
    // A return's and a short close's lines have no time of loss of their own.
    expect(list.getAllByText("Time of loss")).toHaveLength(1);
  });

  test("the facts an approver needs are in the row, before it is ticked", async () => {
    api.listWriteOffRequests.mockResolvedValue(
      ok(listOf([returnRequest(), shortCloseRequest({ id: R_NEW }, { receivedBy: [NADIA] })])),
    );
    mount(LIST);
    await screen.findByRole("list", { name: "Write-offs" });
    expect(fact("Cost, excluding VAT")?.textContent).toMatch(/100\.00/);
    expect(fact("Goods when it was asked")?.textContent).toContain("Still in the store");
    expect(fact("From store")?.textContent).toContain("Alexandria");
    expect(fact("Dispatched by")?.textContent).toContain("Sami");
    expect(fact("Received by")?.textContent).toContain("Nadia");
  });

  test("approving several says a counted return lowers stock again", async () => {
    api.listWriteOffRequests.mockResolvedValue(
      ok(listOf([returnRequest({ overlaps: [COUNTED] }), shortCloseRequest({ id: R_NEW })])),
    );
    mount(LIST);
    // Its own words, not "may already be counted".
    expect(await screen.findByText("Stock may already be without these goods")).toBeTruthy();
    await click("Select all shown (2)");
    await click("Approve selected (2)");
    expect(inConfirm().getByText("Each takes effect as soon as it is approved.")).toBeTruthy();
    expect(inConfirm().getByText(AGAIN)).toBeTruthy();
    expect(inConfirm().getByLabelText("I checked these. This return is separate.")).toBeTruthy();
  });

  test("two kinds approved together keep their names in the results", async () => {
    api.listWriteOffRequests.mockResolvedValue(
      ok(listOf([returnRequest(), shortCloseRequest({ id: R_NEW })])),
    );
    api.approveWriteOffRequest.mockImplementation(async (at: { requestId: string }) =>
      at.requestId === R1
        ? ok(returnRequest({ state: "approved" }))
        : { status: 409, error: { error: { code: "transfer_changed", message: "server words" } } },
    );
    mount(LIST);
    await click("Select all shown (2)");
    await click("Approve selected (2)");
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    const results = within(await screen.findByRole("region", { name: "Approval results" }));
    await waitFor(() => expect(api.approveWriteOffRequest).toHaveBeenCalledTimes(2));
    expect(await results.findByText(/Return to a supplier/)).toBeTruthy();
    expect(results.getByText(/Transfer closed short/)).toBeTruthy();
    expect(await results.findByText("Cannot be approved")).toBeTruthy();
  });
});

describe("a return to a supplier", () => {
  test("shows the supplier, the cost and where the goods are, then approves as a return", async () => {
    await open(returnRequest());
    expect(fact("Request")?.textContent).toContain("Return to a supplier");
    expect(fact("Supplier")?.textContent).toContain("Nile Foods");
    expect(fact("Cost, excluding VAT")?.textContent).toMatch(/100\.00/);
    expect(fact("Goods when it was asked")?.textContent).toContain("Still in the store");
    expect(screen.getByText("The return is dated on the day it is approved.")).toBeTruthy();
    expect(await screen.findByText("10 kg")).toBeTruthy();
    api.approveWriteOffRequest.mockImplementation(async () => {
      const done = returnRequest(
        { state: "approved", decidedBy: ME, callerMayApprove: false, callerMayReject: false },
        { returnId: "0190f000-0000-7000-8000-00000000c009" },
      );
      api.getWriteOffRequest.mockResolvedValue(ok(done));
      return ok(done);
    });
    await click("Approve");
    expect(inConfirm().getByText("Approve this return to the supplier?")).toBeTruthy();
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    expect(
      await screen.findByRole("heading", {
        name: "Approved. The return is recorded and taken off stock.",
      }),
    ).toBeTruthy();
    expect(screen.getByText(/still in the store, hand them to the supplier now/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open returns" }).getAttribute("href")).toContain(
      `store=${CAIRO}`,
    );
  });

  test("one counted since says stock goes down again, before the tick", async () => {
    await open(returnRequest({ overlaps: [COUNTED] }));
    expect(
      screen.getByRole("heading", { name: "Stock may already be without these goods" }),
    ).toBeTruthy();
    await click("Approve");
    expect(inConfirm().getByText(AGAIN)).toBeTruthy();
    expect(inConfirm().queryByText(/separate loss/)).toBeNull();
    const approve = inConfirm().getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(inConfirm().getByLabelText("I checked these. This return is separate."));
    expect(approve.disabled).toBe(false);
  });

  test("goods the supplier already has keep the given date; a billed receipt is said", async () => {
    await open(returnRequest({}, { goodsLeft: true, invoiceId: R_NEW }));
    expect(fact("Goods when it was asked")?.textContent).toContain("Already with the supplier");
    expect(screen.queryByText("The return is dated on the day it is approved.")).toBeNull();
    expect(screen.getByText(/invoice already bills this goods receipt/)).toBeTruthy();
  });

  test("one that is no longer possible says why and can only be rejected", async () => {
    await open(returnRequest({ blocks: [{ lineNo: null, cause: "return_no_longer_possible" }] }));
    const why = screen.getByText(/This return is not possible now/).textContent;
    for (const cause of [/inactive/, /not in ERPNext yet/, /switched off/, /left to return/])
      expect(why).toMatch(cause);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
  });

  test("an expired one is started again under Purchasing, not from this form", async () => {
    await open(returnRequest({ state: "expired", createdBy: ME, callerMayApprove: false }));
    expect(screen.getByText(/record the return again under Purchasing/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Send again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });
});

describe("a transfer closed short", () => {
  test("shows the route, who sent it and who received some, with no stock on hand", async () => {
    await open(shortCloseRequest({}, { receivedBy: [NADIA] }));
    expect(fact("From store")?.textContent).toContain("Alexandria");
    expect(fact("To store")?.textContent).toContain("Cairo Festival");
    expect(fact("Dispatched by")?.textContent).toContain("Sami");
    expect(fact("Received by")?.textContent).toContain("Nadia");
    expect(screen.getByRole("link", { name: "Open transfer" }).getAttribute("href")).toBe(
      `/next/stock/transfers/${TRANSFER}`,
    );
    expect(stock.getOnHand).not.toHaveBeenCalled();
    await click("Approve");
    expect(inConfirm().getByText(/written off as a loss/)).toBeTruthy();
  });

  test("whoever dispatched it is told so, and may still reject it", async () => {
    const mine = {
      callerMayApprove: false,
      callerRefusal: "dispatched_transfer",
      someoneElseCanApprove: false,
    };
    await open(shortCloseRequest(mine, { dispatchedBy: ME }));
    expect(screen.getByText(/You dispatched this transfer/)).toBeTruthy();
    expect(screen.getByText("No one else in this store can approve it.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
  });

  test("goods that arrived since are said", async () => {
    await open(shortCloseRequest({ blocks: [{ lineNo: null, cause: "transfer_changed" }] }));
    expect(screen.getByText(/Goods arrived after the request/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  test("a deleted destination store does not stop the closing", async () => {
    const gone = "0190f000-0000-7000-8000-0000000007ff";
    api.getWriteOffRequest.mockResolvedValue(
      ok(shortCloseRequest({ storeId: gone }, { destinationStoreId: gone })),
    );
    mount(`${LIST}/${gone}/${R1}`);
    expect(await screen.findByText("This store was deleted.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
  });

  test("a store manager alone is told a person is needed, not another limit", async () => {
    role = "store_manager";
    await open(
      shortCloseRequest({
        createdBy: ME,
        callerMayApprove: false,
        callerMayReject: false,
        callerRefusal: "own_request",
        someoneElseCanApprove: false,
        approvalCause: "needs_owner_or_admin",
      }),
    );
    expect(screen.getByText("An owner or admin must approve it.")).toBeTruthy();
    expect(screen.getByText("No one else in this store can approve it.")).toBeTruthy();
    expect(screen.queryByText(/does not release this request/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel request" })).toBeTruthy();
  });
});

test("a pasted copy link of another kind opens an empty form", async () => {
  api.listWriteOffRequests.mockResolvedValue(ok(listOf([])));
  api.getWriteOffRequest.mockResolvedValue(ok(returnRequest({ state: "rejected" })));
  mount(`${LIST}?panel=writeoff-new&copy=${CAIRO}:${R1}`);
  await waitFor(() => expect(api.getWriteOffRequest).toHaveBeenCalled());
  const sheet = within(await screen.findByRole("dialog"));
  expect(sheet.queryByText("Olive oil")).toBeNull();
});

test("Arabic: a return and a short close read in Arabic", async () => {
  setLocale("ar");
  api.listWriteOffRequests.mockResolvedValue(
    ok(listOf([returnRequest(), shortCloseRequest({ id: R_NEW })])),
  );
  mount(LIST);
  expect(await screen.findByText("إرجاع إلى مورّد")).toBeTruthy();
  expect(screen.getByText("إغلاق تحويل مع كمية ناقصة")).toBeTruthy();
  cleanup();
  await openCounted();
  expect(screen.getByText(/ينقص المخزون مرة أخرى/)).toBeTruthy();
});

async function openCounted(): Promise<void> {
  api.getWriteOffRequest.mockResolvedValue(ok(returnRequest({ overlaps: [COUNTED] })));
  mount(DETAIL);
  await screen.findByRole("heading", { name: "قد تكون هذه البضاعة خُصمت من المخزون من قبل" });
}

test("a decision reads returns, balances and transfers again, not only the stock", () => {
  const qc = createQueryClient();
  const invalidate = vi.spyOn(qc, "invalidateQueries");
  invalidateAfterWrite(qc);
  const roots = invalidate.mock.calls.map(([filters]) => filters?.queryKey?.[0]);
  expect(roots).toEqual(expect.arrayContaining(["transfers", "purchasing", "inventory"]));
  expect(purchasingKeys.all("t1")[0]).toBe("purchasing");
});

/** What a shared text must say in each language, now that these requests are not all write-offs. */
test.each([
  ["en", transfersEn, /returned to a supplier or closed short/, /managers of the destination/],
  ["ar", transfersAr, /أرجعه إلى مورّد أو أغلقه كنقص/, /مدير المتجر الوجهة/],
] as const)(
  "%s: the shared texts name returns and short closes too",
  (locale, msgs, kinds, who) => {
    const c = writeOffsCopyFor(locale);
    expect(writeOffLimitCopyFor(locale).amountHint("EGP")).toMatch(kinds);
    expect(msgs["transfers.note.writesAll"]).toMatch(who);
    // The question names the list as its filter does.
    expect(c.discardHeldBody).toContain(c.states.recorded);
    const today = JSON.stringify(todayCopyFor(locale));
    expect(today).not.toMatch(/Write-offs waiting for approval|عمليات شطب تنتظر الموافقة/);
  },
);
