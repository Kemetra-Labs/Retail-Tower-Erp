import { setLocale } from "@/i18n/locale";
import { resetRateLimit } from "@/lib/rate-limit";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  ALEX,
  BATCH_A,
  CAIRO,
  LOC_MAIN,
  ME,
  MOVE,
  OIL,
  R1,
  SAMI,
  listOf,
  requestLine,
  writeOff,
} from "./write-off-fixtures";
import { LIST, STORES, mount, where } from "./write-off-harness";

/** RTV-30 Stock > Write-offs: the waiting list, one request, and approve, reject or cancel. */
/** Platform staff have no membership role of their own. */
let role: string | null = "owner";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: role === null },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({
  usePeopleNames: () => new Map([[SAMI, "Sami"]]),
}));

const api = vi.hoisted(() => ({
  listWriteOffRequests: vi.fn(),
  getWriteOffRequest: vi.fn(),
  createWriteOffRequest: vi.fn(),
  approveWriteOffRequest: vi.fn(),
  rejectWriteOffRequest: vi.fn(),
  cancelWriteOffRequest: vi.fn(),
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
const refused = (status: number, code: string) => ({
  status,
  error: { error: { code, message: "server words", request_id: "req-1" } },
});
const DETAIL = `${LIST}/${CAIRO}/${R1}`;
const keyOf = (call: unknown[]) => call[call.length - 2] as string;
const heading = () => screen.getByRole("heading", { level: 2 });
const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const inDialog = () => within(screen.getByRole("dialog"));
const inConfirm = () => within(screen.getByRole("alertdialog"));

beforeEach(() => {
  setLocale("en");
  resetRateLimit();
  role = "owner";
  for (const fn of [...Object.values(api), ...Object.values(stock)]) fn.mockReset();
  api.listWriteOffRequests.mockResolvedValue(ok(listOf([writeOff()])));
  api.getWriteOffRequest.mockResolvedValue(ok(writeOff()));
  stock.getOnHand.mockResolvedValue(
    ok({
      storeId: CAIRO,
      productId: OIL,
      quantity: "10.0000",
      stockingUnit: "kg",
      negativeBalance: false,
      sellableQuantity: "10.0000",
      statusQuantities: [],
    }),
  );
  stock.listStockLocations.mockResolvedValue(
    ok({
      items: [
        {
          id: LOC_MAIN,
          storeId: CAIRO,
          code: "MAIN",
          name: "Main",
          kind: "primary",
          isActive: true,
        },
      ],
    }),
  );
});

afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("the waiting list", () => {
  test("asks for the waiting ones and shows each with its store, products and person", async () => {
    mount(LIST);
    const list = await screen.findByRole("list", { name: "Write-offs" });
    expect(api.listWriteOffRequests.mock.calls[0]?.[0]).toMatchObject({ state: "pending" });
    const link = within(list).getAllByRole("link")[0] as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(DETAIL);
    expect(within(list).getByText("Olive oil")).toBeTruthy();
    expect(within(list).getByText("Broken bottles")).toBeTruthy();
    expect(within(list).getByText("Value not known")).toBeTruthy();
    expect(within(list).getByText("Sami")).toBeTruthy();
    expect(screen.getByText("1 request waiting")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Write-offs" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  test("three products show, the rest on request; a block and an overlap are said", async () => {
    const lines = [1, 2, 3, 4, 5].map((n) =>
      requestLine({ lineNo: n, productName: `Product ${n}` }),
    );
    api.listWriteOffRequests.mockResolvedValue(
      ok(
        listOf(
          [
            writeOff({
              lines,
              blocks: [{ lineNo: 1, cause: "moved" }],
              overlaps: [
                {
                  lineNo: 1,
                  id: MOVE,
                  kind: "move",
                  committed: true,
                  quantity: "1",
                  at: "2026-12-21T00:00:00Z",
                },
              ],
            }),
          ],
          { blockedCount: 1, ownExpiredCount: 2 },
        ),
      ),
    );
    mount(LIST);
    expect(await screen.findByText("Product 3")).toBeTruthy();
    expect(screen.queryByText("Product 4")).toBeNull();
    await click("+2 products");
    expect(screen.getByText("Product 5")).toBeTruthy();
    expect(screen.getByText("Cannot be approved")).toBeTruthy();
    expect(screen.getByText("This may already be counted")).toBeTruthy();
    expect(screen.getByRole("link", { name: "2 of yours have expired" })).toBeTruthy();
  });

  test("the state and 'only what I can approve' go to the server and the address", async () => {
    mount(LIST);
    await screen.findByRole("list", { name: "Write-offs" });
    fireEvent.click(screen.getByLabelText("Only what I can approve"));
    await waitFor(() => expect(where()).toBe(`${LIST}?mine=approve`));
    await waitFor(() =>
      expect(api.listWriteOffRequests.mock.calls.at(-1)?.[0]).toMatchObject({ canApprove: true }),
    );
    fireEvent.change(screen.getByLabelText("Show"), { target: { value: "approved" } });
    await waitFor(() => expect(where()).toBe(`${LIST}?state=approved`));
    await waitFor(() =>
      expect(api.listWriteOffRequests.mock.calls.at(-1)?.[0]).toEqual(
        expect.not.objectContaining({ canApprove: true }),
      ),
    );
  });

  test("the counts are still there after opening a request and coming back", async () => {
    mount(LIST);
    const list = await screen.findByRole("list", { name: "Write-offs" });
    expect(screen.getByText("1 request waiting")).toBeTruthy();
    fireEvent.click(within(list).getAllByRole("link")[0] as HTMLElement);
    await screen.findByRole("link", { name: "Back to write-offs" });
    fireEvent.click(screen.getByRole("link", { name: "Back to write-offs" }));
    await screen.findByRole("list", { name: "Write-offs" });
    expect(screen.getByText("1 request waiting")).toBeTruthy();
  });

  test("platform staff get no approve filter and are told who approves", async () => {
    role = null;
    mount(LIST);
    await screen.findByRole("list", { name: "Write-offs" });
    expect(screen.queryByLabelText("Only what I can approve")).toBeNull();
    expect(screen.getByText(/The business approves/)).toBeTruthy();
  });

  test("a failed read is said with its request id and can be tried again, never 'empty'", async () => {
    api.listWriteOffRequests.mockResolvedValueOnce(refused(503, "unavailable"));
    mount(LIST);
    expect(await screen.findByText("Write-offs could not be read.")).toBeTruthy();
    expect(screen.queryByText("Nothing is waiting.")).toBeNull();
    await click("Read again");
    expect(await screen.findByRole("list", { name: "Write-offs" })).toBeTruthy();
  });

  test("nothing waiting is said once the read says so", async () => {
    api.listWriteOffRequests.mockResolvedValue(ok(listOf([])));
    mount(LIST);
    expect(await screen.findByText("Nothing is waiting.")).toBeTruthy();
  });
});

describe("one request", () => {
  test("says stock is unchanged, with the lines, on hand and the buttons", async () => {
    mount(DETAIL);
    expect(
      await screen.findByText("Waiting for approval. Stock has not changed yet."),
    ).toBeTruthy();
    expect(await screen.findByText("Primary location")).toBeTruthy();
    expect(await screen.findByText("10 kg")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to write-offs" })).toBeTruthy();
  });

  test("on hand that cannot be read is said, never zero", async () => {
    stock.getOnHand.mockResolvedValue(refused(503, "unavailable"));
    mount(DETAIL);
    expect(await screen.findByText("On hand could not be read.")).toBeTruthy();
    expect(screen.queryByText(/^0 kg$/)).toBeNull();
  });

  test("a request that is not there says so", async () => {
    api.getWriteOffRequest.mockResolvedValue(refused(404, "not_found"));
    mount(DETAIL);
    expect(await screen.findByText("This write-off is not available")).toBeTruthy();
  });

  test("the recorder alone in the shop is told the ways out", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(
        writeOff({
          createdBy: ME,
          callerMayApprove: false,
          callerRefusal: "own_request",
          someoneElseCanApprove: false,
        }),
      ),
    );
    mount(DETAIL, ["/inventory", "/next/network/team"]);
    expect(await screen.findByText("No one else in this store can approve it.")).toBeTruthy();
    expect(screen.getByText(/because the value is not known/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Change the write-off rule" })).toBeTruthy();
    expect(screen.getByText(/does not release this request/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Cancel request" })).toBeTruthy();
  });

  test("an expired one offers the recorder send again and close", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(writeOff({ state: "expired", createdBy: ME, callerMayApprove: false })),
    );
    mount(DETAIL);
    const again = await screen.findByRole("link", { name: "Send again" });
    expect(again.getAttribute("href")).toContain(`replaces=${CAIRO}:${R1}`);
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  test("a deleted store offers no approval", async () => {
    const gone = "0190f000-0000-7000-8000-0000000007ff";
    api.getWriteOffRequest.mockResolvedValue(ok(writeOff({ storeId: gone })));
    mount(`${LIST}/${gone}/${R1}`);
    expect(await screen.findByText("This store was deleted.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
  });
});

describe("a batch with less recorded than the write-off takes (RTV-77)", () => {
  const WARNING =
    "This takes out more of this batch than is recorded here. Approving leaves it below zero.";
  const batchRequest = (recordedBatchQuantity: string) =>
    writeOff({
      lines: [
        requestLine({ trackingIdentityId: BATCH_A, trackingCode: "LOT-7", recordedBatchQuantity }),
      ],
    });

  test("the approver sees the recorded figure, the warning, and can still approve", async () => {
    api.getWriteOffRequest.mockResolvedValue(ok(batchRequest("1.0000")));
    mount(DETAIL);
    expect(await screen.findByText("Recorded for this batch here")).toBeTruthy();
    expect(screen.getByText("1 kg")).toBeTruthy();
    expect(screen.getByText(WARNING)).toBeTruthy();
    await click("Approve");
    expect(inConfirm().getByText(WARNING)).toBeTruthy();
    expect(inConfirm().getByRole("button", { name: "Approve" })).toHaveProperty("disabled", false);
  });

  test("enough recorded: the figure without a warning", async () => {
    api.getWriteOffRequest.mockResolvedValue(ok(batchRequest("40.0000")));
    mount(DETAIL);
    expect(await screen.findByText("40 kg")).toBeTruthy();
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});

describe("deciding", () => {
  const approved = () => writeOff({ state: "approved", decidedBy: ME, callerMayApprove: false });

  test("approve sends once on a double click and shows the new state", async () => {
    api.approveWriteOffRequest.mockImplementation(async () => {
      api.getWriteOffRequest.mockResolvedValue(ok(approved()));
      return ok(approved());
    });
    mount(DETAIL);
    await click("Approve");
    const confirm = inConfirm().getByRole("button", { name: "Approve" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(heading().textContent).toBe("Approved and taken off stock."));
    expect(api.approveWriteOffRequest).toHaveBeenCalledTimes(1);
    expect(api.approveWriteOffRequest.mock.calls[0]?.slice(0, 2)).toEqual([
      { storeId: CAIRO, requestId: R1 },
      [],
    ]);
    expect(document.activeElement).toBe(heading());
  });

  test("a move that may already count the loss needs a tick, and only its id is sent", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(
        writeOff({
          overlaps: [
            {
              lineNo: 1,
              id: MOVE,
              kind: "move",
              committed: true,
              quantity: "1",
              at: "2026-12-21T00:00:00Z",
            },
            {
              lineNo: 1,
              id: ALEX,
              kind: "write_off",
              committed: false,
              quantity: "1",
              at: "2026-12-21T00:00:00Z",
            },
          ],
        }),
      ),
    );
    api.approveWriteOffRequest.mockResolvedValue(ok(approved()));
    mount(DETAIL);
    await click("Approve");
    const confirm = inConfirm().getByRole("button", { name: "Approve" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(inConfirm().getByRole("checkbox"));
    fireEvent.click(confirm);
    await waitFor(() => expect(api.approveWriteOffRequest).toHaveBeenCalledTimes(1));
    expect(api.approveWriteOffRequest.mock.calls[0]?.[1]).toEqual([MOVE]);
  });

  test("a lost answer is said, and approving again reuses the key", async () => {
    api.approveWriteOffRequest.mockRejectedValueOnce(new Error("offline"));
    mount(DETAIL);
    await click("Approve");
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/We do not know if this was saved/)).toBeTruthy();
    api.approveWriteOffRequest.mockResolvedValue(ok(approved()));
    await click("Approve");
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.approveWriteOffRequest).toHaveBeenCalledTimes(2));
    const [first, second] = api.approveWriteOffRequest.mock.calls;
    expect(keyOf(first as unknown[])).toBe(keyOf(second as unknown[]));
  });

  test("someone else decided first: said, with the request id", async () => {
    api.approveWriteOffRequest.mockImplementation(async () => {
      api.getWriteOffRequest.mockResolvedValue(
        ok(writeOff({ state: "rejected", decidedBy: SAMI, callerMayApprove: false })),
      );
      return refused(409, "write_off_request_not_pending");
    });
    mount(DETAIL);
    await click("Approve");
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("This request is no longer waiting. req-1")).toBeTruthy();
    await waitFor(() => expect(heading().textContent).toBe("Rejected. Stock has not changed."));
  });

  test("a lost answer re-reads the request, so a saved approval is shown", async () => {
    api.approveWriteOffRequest.mockImplementation(async () => {
      api.getWriteOffRequest.mockResolvedValue(ok(approved()));
      return refused(503, "unavailable");
    });
    mount(DETAIL);
    await click("Approve");
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(heading().textContent).toBe("Approved and taken off stock."));
    expect(screen.queryByText(/We do not know/)).toBeNull();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  test("an earlier refusal does not stay under a later decision", async () => {
    api.approveWriteOffRequest.mockResolvedValue(refused(409, "adjustment_superseded"));
    api.rejectWriteOffRequest.mockImplementation(async () => {
      const done = writeOff({ state: "rejected", decidedBy: ME, callerMayApprove: false });
      api.getWriteOffRequest.mockResolvedValue(ok(done));
      return ok(done);
    });
    mount(DETAIL);
    await click("Approve");
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/could be taken off twice/)).toBeTruthy();
    await click("Reject");
    fireEvent.change(inDialog().getByLabelText(/^Why you reject it/), {
      target: { value: "Found it" },
    });
    fireEvent.click(inDialog().getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(heading().textContent).toBe("Rejected. Stock has not changed."));
    expect(screen.queryByText(/could be taken off twice/)).toBeNull();
  });

  test("goods with no product are not offered to be recorded again", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(
        writeOff({
          state: "expired",
          createdBy: ME,
          callerMayApprove: false,
          lines: [requestLine({ tenantProductRef: null, productName: null })],
        }),
      ),
    );
    mount(DETAIL);
    expect(await screen.findByText(/goods with no product, which this form/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Send again" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  test("reject needs a reason", async () => {
    api.rejectWriteOffRequest.mockResolvedValue(ok(writeOff({ state: "rejected", decidedBy: ME })));
    mount(DETAIL);
    await click("Reject");
    fireEvent.click(inDialog().getByRole("button", { name: "Reject" }));
    expect(await inDialog().findByText("Say why.")).toBeTruthy();
    expect(api.rejectWriteOffRequest).not.toHaveBeenCalled();
    fireEvent.change(inDialog().getByLabelText(/^Why you reject it/), {
      target: { value: " Found it " },
    });
    fireEvent.click(inDialog().getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(api.rejectWriteOffRequest).toHaveBeenCalledTimes(1));
    expect(api.rejectWriteOffRequest.mock.calls[0]?.[1]).toBe("Found it");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("cancel may go without a reason", async () => {
    api.getWriteOffRequest.mockResolvedValue(
      ok(writeOff({ createdBy: ME, callerMayApprove: false, callerRefusal: "own_request" })),
    );
    api.cancelWriteOffRequest.mockResolvedValue(ok(writeOff({ state: "cancelled" })));
    mount(DETAIL);
    await click("Cancel request");
    fireEvent.click(inDialog().getByRole("button", { name: "Cancel request" }));
    await waitFor(() => expect(api.cancelWriteOffRequest).toHaveBeenCalledTimes(1));
    expect(api.cancelWriteOffRequest.mock.calls[0]?.[1]).toBeNull();
  });
});

test("Arabic: the list reads in Arabic", async () => {
  setLocale("ar");
  mount(LIST);
  expect(await screen.findByRole("list", { name: "طلبات الشطب" })).toBeTruthy();
  expect(screen.getByText("بانتظار الموافقة: طلب واحد")).toBeTruthy();
});

describe("what stays on screen after an answer", () => {
  const approve = async () => {
    mount(DETAIL);
    await click("Approve");
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
  };

  test("a saved approval stays shown when the re-read then fails", async () => {
    api.approveWriteOffRequest.mockImplementation(async () => {
      api.getWriteOffRequest.mockResolvedValue(refused(500, "internal"));
      return ok(writeOff({ state: "approved", decidedBy: ME, callerMayApprove: false }));
    });
    await approve();
    await waitFor(() => expect(heading().textContent).toBe("Approved and taken off stock."));
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  test("a re-read that withholds the request takes it off the screen", async () => {
    api.approveWriteOffRequest.mockImplementation(async () => {
      api.getWriteOffRequest.mockResolvedValue(refused(404, "not_found"));
      return refused(404, "not_found");
    });
    await approve();
    await waitFor(() => expect(screen.queryByText("Broken bottles")).toBeNull());
  });

  test.each([
    [404, false],
    [500, true],
  ])("a location read answering %s offers a retry: %s", async (status, offered) => {
    stock.listStockLocations.mockResolvedValue(refused(status, "x"));
    mount(DETAIL);
    await screen.findByText("Broken bottles");
    await waitFor(() => expect(stock.listStockLocations).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 30));
    expect(screen.queryByRole("button", { name: "Read again" }) !== null).toBe(offered);
  });
});
