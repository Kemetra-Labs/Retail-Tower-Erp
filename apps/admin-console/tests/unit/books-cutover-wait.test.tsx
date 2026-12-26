import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-92: what a books start date means on the opening balances page, against
 * mocked contract answers (`console-books-cutover.openapi.yaml` 1.5.0-draft).
 *
 * - the wait, its figures, and nothing at all without a start date or with an
 *   older server;
 * - what is unmet keeps the send off; the check of ERPNext for a first opening;
 * - the date is the recorded one; the goods on the way are confirmed one by one
 *   and named in the body; a new stock file asks again;
 * - the refusal with everything that stopped it;
 * - every refused part offered again with one press.
 */
const getCutover = vi.fn();
const submitBatch = vi.fn();
const offerAll = vi.fn();
const getOlder = vi.fn();
vi.mock("@/lib/books-cutover-queries", () => ({
  consoleGetBooksCutover: (...a: unknown[]) => getCutover(...a),
  consoleSubmitBooksCutoverBatch: (...a: unknown[]) => submitBatch(...a),
  consoleOfferOpeningPartsAgain: (...a: unknown[]) => offerAll(...a),
  consoleGetOlderPurchases: (...a: unknown[]) => getOlder(...a),
}));
const getReading = vi.fn();
const requestReading = vi.fn();
vi.mock("@/lib/purchasing-queries", () => ({
  getBalanceReading: (...a: unknown[]) => getReading(...a),
  requestBalanceReading: (...a: unknown[]) => requestReading(...a),
}));
vi.mock("@/lib/erp-posting-repair-queries", () => ({ repairPosting: vi.fn() }));
vi.mock("@/lib/people-queries", () => ({
  consoleListPeopleNames: async () => ({ status: 200, data: { items: [] } }),
}));
vi.mock("@/lib/catalog-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/catalog-queries")>()),
  consoleGetCatalogProduct: async () => ({ status: 200, data: { summary: { name: "Tea" } } }),
}));
vi.mock("@/lib/rf2-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rf2-queries")>()),
  listStores: async () => ({ status: 200, data: [{ id: STORE, code: "S1", name: "Downtown" }] }),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { BooksCutoverPage } from "@/books-cutover/BooksCutoverPage";
import {
  classifyOfferAll,
  isOver,
  lookHelps,
  reasonKey,
  waitsOnServer,
} from "@/books-cutover/openingRecovery";
import { daysSinceStart, preconditionDetailsOf, unmetKey } from "@/books-cutover/openingWait";
import { setLocale } from "@/i18n/locale";
import type { BooksCutover, BooksOpeningWait } from "@/lib/books-cutover-queries";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";

const TENANT = "0190f000-0000-7000-8000-0000000000a1";
const STORE = "0190f000-0000-7000-8000-0000000000b1";
const GONE_STORE = "0190f000-0000-7000-8000-0000000000b2";
const PRODUCT = "0190f000-0000-7000-8000-0000000000e1";
const BATCH = "0190f000-0000-7000-8000-0000000000d1";
const T1 = "0190f000-0000-7000-8000-0000000000c1";
const T2 = "0190f000-0000-7000-8000-0000000000c2";
const ASKED = "2026-05-02T09:05:00.000Z";

const transfer = (transferId: string) => ({
  transferId,
  sourceStoreId: GONE_STORE,
  destinationStoreId: STORE,
  dispatchedAt: "2026-04-30T18:00:00.000Z",
  lines: [{ productId: PRODUCT, unit: "Nos", quantity: "3" }],
});
const NONE_OLDER = { startDate: "2026-05-01", invoices: [], receivedNotBilled: "0" };
const INVOICE = "0190f000-0000-7000-8000-0000000000f1";
const SUPPLIER = "0190f000-0000-7000-8000-0000000000f2";
const older = {
  startDate: "2026-05-01",
  invoices: [
    {
      invoiceId: INVOICE,
      supplierId: SUPPLIER,
      supplierName: "Nile Trading",
      supplierInvoiceNumber: "INV-7",
      invoiceDate: "2026-04-02",
      dueDate: "2026-05-02",
      outstandingAmount: "60.00",
    },
  ],
  receivedNotBilled: "40.00",
};
const wait: BooksOpeningWait = {
  startDate: "2026-05-01",
  since: "2026-04-20T08:00:00.000Z",
  waiting: true,
  waitingCount: 7,
  closedCount: 0,
  returnsOfOlderSalesCount: 0,
  unmet: [],
  transfersOnTheWay: [],
  documentsBeforeStartCount: 0,
  documentsBeforeStart: [],
};

function first(over: Partial<BooksOpeningWait> | null | undefined): BooksCutover {
  return {
    tenantId: TENANT,
    status: "not_started",
    cutoverDate: null,
    latestBatchId: null,
    submittedAt: null,
    submittedByUserId: null,
    failureCode: null,
    preCutoverSalesCount: 0,
    stores: [],
    recovery: null,
    ...(over === undefined ? {} : { wait: over === null ? null : { ...wait, ...over } }),
  } as BooksCutover;
}
const failedPart = (workItemRef: string, failureCode = "books_not_empty") => ({
  workItemRef,
  kind: "opening_stock",
  storeId: STORE,
  failureCode,
});
function refused(over: object = {}): BooksCutover {
  return {
    ...first({}),
    status: "failed",
    latestBatchId: BATCH,
    cutoverDate: "2026-05-01",
    failureCode: "books_not_empty",
    recovery: {
      blockedBy: null,
      lookedAt: ASKED,
      lastChangedAt: "2026-05-02T09:00:00.000Z",
      keptPartCount: 0,
      gonePartCount: 0,
      documentCount: 0,
      documents: [],
      failedPartCount: 2,
      failedParts: [failedPart(T1), failedPart(T2)],
      ...over,
    },
  } as BooksCutover;
}
const reading = (requestedAt: string | null) => ({
  status: 200,
  data: { usable: false, readingAt: null, problem: "never_read", requestedAt },
});

let client: QueryClient;
function renderPage(cutover: BooksCutover): void {
  getCutover.mockResolvedValue({ status: 200, data: cutover });
  client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BooksCutoverPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const panel = async () => await screen.findByTestId("books-cutover-wait");

function pick(label: RegExp, content: string, name = "file.csv"): void {
  fireEvent.change(screen.getByLabelText(label), {
    target: { files: [new File([content], name, { type: "text/csv" })] },
  });
}
const pickStock = () =>
  pick(
    /^Opening stock/,
    `store_id,product_id,quantity,unit,unit_cost\n${STORE},${PRODUCT},4,Nos,25`,
  );
async function fill(): Promise<void> {
  await screen.findByTestId("books-cutover-form");
  pickStock();
  pick(/^Opening Trial Balance/, "account,debit,credit\nCapital Stock,,100");
  fireEvent.change(screen.getByLabelText(/^Accountant's name/), { target: { value: "Lab" } });
  fireEvent.change(screen.getByLabelText(/^Signed on/), { target: { value: "2026-05-02" } });
  pick(/^Signed file/, "abc", "signed.pdf");
  await waitFor(() =>
    expect(screen.getByTestId("books-cutover-balance").textContent).toBe("The batch balances."),
  );
  await new Promise((r) => setTimeout(r, 50));
}
const send = () => fireEvent.click(button("Send the opening balances"));

beforeEach(() => {
  for (const f of [getCutover, submitBatch, offerAll, getOlder, getReading, requestReading])
    f.mockReset();
  getOlder.mockResolvedValue({ status: 200, data: NONE_OLDER });
  resetRateLimit();
  getReading.mockResolvedValue(reading(null));
  activeContext.mockReturnValue({
    context: { active_tenant: { id: TENANT }, active_role_code: "owner" },
  });
});
afterEach(cleanup);

describe("the wait", () => {
  test("said with since when, how much waits, and what was closed as history", async () => {
    renderPage(first({ closedCount: 12, returnsOfOlderSalesCount: 1 }));
    const text = (await panel()).textContent;
    expect(text).toContain("Nothing goes to ERPNext until the opening is in");
    expect(text).toContain("it is not a broken connection");
    expect(text).toMatch(/Books start date: 2026-05-01 \(\d+ days ago\)/);
    expect(text).toContain("Waiting since");
    expect(text).toContain("7 documents are waiting.");
    // The closed count holds both; the return is not in the opening balances.
    expect(text).toContain("11 documents from before the start are never sent");
    expect(text).toContain("1 return or void made after the start");
    expect(text).toContain("is not in the opening balances");
    expect(text).toContain("they are closed when the opening is sent");
  });

  test("over: what was closed stays, nothing is said to wait", async () => {
    renderPage({ ...first({ waiting: false, waitingCount: 0, closedCount: 3 }), status: "posted" });
    const text = (await panel()).textContent;
    expect(text).toContain("The opening is in");
    expect(text).toContain("3 documents from before the start");
    expect(text).not.toContain("waiting");
    expect(text).not.toContain("days ago");
  });

  test.each([
    ["no start date", null],
    ["an older server", undefined],
  ])("%s: no panel, and the date is the owner's to choose", async (_, over) => {
    renderPage(first(over));
    await screen.findByTestId("books-cutover-form");
    expect(screen.queryByTestId("books-cutover-wait")).toBeNull();
    expect((screen.getByLabelText(/^Cutover date/) as HTMLInputElement).readOnly).toBe(false);
    expect(getReading).not.toHaveBeenCalled();
  });

  test("documents ERPNext holds from before the start, with what to do", async () => {
    renderPage(
      first({
        documentsBeforeStartCount: 60,
        documentsBeforeStart: [
          { doctype: "Sales Invoice", name: "SINV-1", kind: "sale_post", storeId: STORE },
          { doctype: "Payment Entry", name: "PE-1", kind: "supplier_payment", storeId: null },
        ],
      }),
    );
    const rows = within(await screen.findByTestId("books-cutover-old-documents")).getAllByRole(
      "row",
    );
    expect(rows[1]?.textContent).toContain("Sales Invoice SINV-1");
    await waitFor(() => expect(rows[1]?.textContent).toContain("Downtown"));
    expect(rows[2]?.textContent).toContain("—");
    expect((await panel()).textContent).toContain("Cancel them in ERPNext");
    expect(screen.getByText("Showing the first 2 of 60.")).toBeTruthy();
  });

  test("days since the start", () => {
    expect(daysSinceStart("2026-05-01", "2026-05-04")).toBe(3);
    expect(daysSinceStart("2026-05-01", "2026-05-01")).toBe(0);
    expect(daysSinceStart("2026-05-09", "2026-05-01")).toBe(0);
  });
});

describe("what is unmet", () => {
  test("is listed and keeps the send off, and the page reads again by itself", async () => {
    const cutover = first({ unmet: ["store_unmapped", "sale_effects_on"] });
    renderPage(cutover);
    const items = within(await screen.findByTestId("books-cutover-unmet")).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual([
      "A store has no warehouse in ERPNext. Link it on the links page.",
      expect.stringContaining("Sales already change stock"),
    ]);
    expect(button("Send the opening balances").disabled).toBe(true);
    expect(screen.getByTestId("books-cutover-blocked").textContent).toMatch(/conditions above/);
    expect(waitsOnServer(cutover)).toBe(true);
    expect(waitsOnServer(first({}))).toBe(false);
  });

  test("a code this version does not know still has words", () => {
    expect(unmetKey("something_new")).toBe("booksCutover.unmet.other");
  });

  test("the check of ERPNext answers what only it can answer", async () => {
    renderPage(first({ unmet: ["erp_history_unknown"] }));
    await panel();
    requestReading.mockResolvedValue({ ...reading(ASKED), status: 202 });
    getReading.mockResolvedValue(reading(ASKED));
    fireEvent.click(button("Check ERPNext"));
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
    getCutover.mockResolvedValue({ status: 200, data: first({}) });
    getReading.mockResolvedValue(reading(null));
    await act(() => client.refetchQueries({ queryKey: ["books-look"] }));
    await waitFor(() => expect(button("Send the opening balances").disabled).toBe(false));
    expect(screen.queryByText(/without an answer that counts/)).toBeNull();
  });

  test("a check that leaves the question open is said", async () => {
    getReading.mockResolvedValue(reading(ASKED));
    renderPage(first({ unmet: ["fiscal_year_unknown"] }));
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
    getReading.mockResolvedValue(reading(null));
    await act(() => client.refetchQueries({ queryKey: ["books-look"] }));
    expect(await screen.findByText(/without an answer that counts/)).toBeTruthy();
  });

  test("no check while it is unclear which site would answer", () => {
    expect(lookHelps(first({ unmet: ["connector_not_single", "erp_history_unknown"] }))).toBe(
      false,
    );
    expect(lookHelps(first({}))).toBe(true);
    expect(lookHelps(first(null))).toBe(false);
  });
});

describe("sending with a start date", () => {
  test("the recorded date is sent, and each transfer is confirmed and named", async () => {
    renderPage(first({ transfersOnTheWay: [transfer(T1), transfer(T2)] }));
    await fill();
    const date = screen.getByLabelText(/^Cutover date/) as HTMLInputElement;
    expect([date.value, date.readOnly]).toEqual(["2026-05-01", true]);
    const goods = screen.getByTestId("books-cutover-goods");
    // The sending store was deleted since: its id is shown.
    expect(goods.textContent).toContain(`From ${GONE_STORE} to Downtown`);
    await waitFor(() => expect(goods.textContent).toContain("Tea: 3 Nos"));
    const boxes = () => within(goods).getAllByRole("checkbox") as HTMLInputElement[];
    fireEvent.click(boxes()[0] as HTMLInputElement);
    send();
    expect(screen.getByTestId("books-cutover-blockers").textContent).toContain(
      "Confirm all the goods",
    );
    expect(submitBatch).not.toHaveBeenCalled();
    fireEvent.click(boxes()[1] as HTMLInputElement);
    // Another stock file may leave the goods out: they are asked about again.
    pickStock();
    await waitFor(() => expect(boxes().map((b) => b.checked)).toEqual([false, false]));
    await screen.findByTestId("books-cutover-stock-read");
    for (const box of boxes()) fireEvent.click(box);
    submitBatch.mockResolvedValue({ status: 201, data: first({}) });
    send();
    await waitFor(() => expect(submitBatch).toHaveBeenCalledTimes(1));
    expect(submitBatch.mock.calls[0]?.[1]).toMatchObject({
      cutoverDate: "2026-05-01",
      countedTransfers: [T1, T2],
    });
  });

  test("goods that changed since are confirmed again", async () => {
    renderPage(first({ transfersOnTheWay: [transfer(T1)] }));
    await fill();
    const box = () => screen.getByRole("checkbox") as HTMLInputElement;
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    const lines = [{ productId: PRODUCT, unit: "Nos", quantity: "1" }];
    getCutover.mockResolvedValue({
      status: 200,
      data: first({ transfersOnTheWay: [{ ...transfer(T1), lines }] }),
    });
    await act(() => client.refetchQueries());
    await waitFor(() => expect(screen.getByText("1", { selector: "bdi" })).toBeTruthy());
    expect(box().checked).toBe(false);
    send();
    expect(screen.getByTestId("books-cutover-blockers").textContent).toContain(
      "Confirm all the goods",
    );
    expect(submitBatch).not.toHaveBeenCalled();
  });

  test("without goods on the way the field is left out", async () => {
    renderPage(first({}));
    await fill();
    submitBatch.mockResolvedValue({ status: 201, data: first({}) });
    send();
    await waitFor(() => expect(submitBatch).toHaveBeenCalledTimes(1));
    expect(submitBatch.mock.calls[0]?.[1]).not.toHaveProperty("countedTransfers");
  });

  test("a refusal lists everything that stopped it", async () => {
    renderPage(first({}));
    await fill();
    submitBatch.mockResolvedValue({
      status: 409,
      error: {
        error: {
          code: "opening_preconditions_unmet",
          request_id: "req-9",
          details: {
            unmet: ["fiscal_year_missing", "transfers_on_the_way"],
            fiscalYearMissingDays: ["2024-03-01", "2024-04-01"],
            transfersOnTheWay: [],
            shortStock: [{ storeId: STORE, productId: PRODUCT, onTheWay: "9", opening: "4" }],
          },
        },
      },
    });
    send();
    const details = await screen.findByTestId("books-cutover-unmet-details");
    expect(screen.getByText(/conditions are not met/)).toBeTruthy();
    expect(details.textContent).toContain("ERPNext has no fiscal year");
    expect(details.textContent).toContain("2024-03-01, 2024-04-01");
    const row = within(screen.getByTestId("books-cutover-short")).getAllByRole("row")[1];
    await waitFor(() => expect(row?.textContent).toBe("DowntownTea94"));
    // Another session's opening went in: the old refusal goes.
    getCutover.mockResolvedValue({
      status: 200,
      data: { ...first({}), status: "posting", latestBatchId: BATCH },
    });
    await act(() => client.refetchQueries());
    await waitFor(() => expect(screen.queryByTestId("books-cutover-unmet-details")).toBeNull());
    expect(screen.queryByText(/conditions are not met/)).toBeNull();
  });

  test("details of another shape are not trusted", () => {
    const error = (details: unknown) => ({ error: { code: "x", details } });
    expect(preconditionDetailsOf(error({ unmet: [] }))).toBeUndefined();
    expect(preconditionDetailsOf(error(null))).toBeUndefined();
    expect(preconditionDetailsOf(undefined)).toBeUndefined();
  });

  test("tenant_admin: the goods to read, nothing to confirm or ask", async () => {
    activeContext.mockReturnValue({
      context: { active_tenant: { id: TENANT }, active_role_code: "tenant_admin" },
    });
    renderPage(first({ transfersOnTheWay: [transfer(T1)], unmet: ["erp_history_unknown"] }));
    const goods = await screen.findByTestId("books-cutover-goods");
    expect(within(goods).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check ERPNext" })).toBeNull();
    expect(getReading).not.toHaveBeenCalled();
  });
});

describe("purchases from before the start", () => {
  /** Stock of 100 is exactly what the older invoice (60) and goods not billed (40) owe. */
  async function fillWithOlder(): Promise<void> {
    await screen.findByTestId("books-cutover-older");
    pickStock();
    fireEvent.change(screen.getByLabelText(/^Accountant's name/), { target: { value: "Lab" } });
    fireEvent.change(screen.getByLabelText(/^Signed on/), { target: { value: "2026-05-02" } });
    pick(/^Signed file/, "abc", "signed.pdf");
    await waitFor(() =>
      expect(screen.getByTestId("books-cutover-balance").textContent).toBe("The batch balances."),
    );
    await new Promise((r) => setTimeout(r, 50));
  }

  test("listed, added to the batch, and confirmed before the send", async () => {
    getOlder.mockResolvedValue({ status: 200, data: older });
    renderPage(first({}));
    await fillWithOlder();
    const list = screen.getByTestId("books-cutover-older");
    expect(list.textContent).toContain("Nile Trading");
    expect(list.textContent).toContain("INV-7");
    expect(screen.queryByTestId("books-cutover-nothing")).toBeNull();
    send();
    expect(screen.getByTestId("books-cutover-blockers").textContent).toContain(
      "Confirm the amounts still open",
    );
    expect(submitBatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("books-cutover-older-confirm"));
    submitBatch.mockResolvedValue({ status: 201, data: first({}) });
    send();
    await waitFor(() => expect(submitBatch).toHaveBeenCalledTimes(1));
    expect(submitBatch.mock.calls[0]?.[1]).toMatchObject({
      receivedNotBilled: "40.00",
      payables: [
        {
          partyId: SUPPLIER,
          legacyInvoiceNumber: "INV-7",
          postingDate: "2026-04-02",
          dueDate: "2026-05-02",
          outstandingAmount: "60.00",
          purchaseInvoiceId: INVOICE,
        },
      ],
    });
  });

  test("the payables file may not repeat one of them", async () => {
    getOlder.mockResolvedValue({ status: 200, data: older });
    renderPage(first({}));
    await fillWithOlder();
    pick(
      /^Payables/,
      `party_id,invoice_number,posting_date,due_date,outstanding_amount\n${SUPPLIER},INV-7,2026-04-02,2026-05-02,60`,
    );
    await screen.findByTestId("books-cutover-payables-read");
    fireEvent.click(screen.getByTestId("books-cutover-older-confirm"));
    send();
    expect(screen.getByTestId("books-cutover-older").textContent).toContain(
      "Remove them from the file: INV-7",
    );
    expect(submitBatch).not.toHaveBeenCalled();
  });

  test("a list that could not be read keeps the send back", async () => {
    getOlder.mockResolvedValue({ status: 500 });
    renderPage(first({}));
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    send();
    expect(screen.getByTestId("books-cutover-blockers").textContent).toContain("not loaded yet");
    expect(submitBatch).not.toHaveBeenCalled();
  });

  test("nothing at all to open: said once, sent with no lines", async () => {
    renderPage(first({}));
    fireEvent.click(await screen.findByTestId("books-cutover-nothing"));
    fireEvent.change(screen.getByLabelText(/^Accountant's name/), { target: { value: "Lab" } });
    fireEvent.change(screen.getByLabelText(/^Signed on/), { target: { value: "2026-05-02" } });
    pick(/^Signed file/, "abc", "signed.pdf");
    await new Promise((r) => setTimeout(r, 50));
    submitBatch.mockResolvedValue({ status: 201, data: first({}) });
    send();
    await waitFor(() => expect(submitBatch).toHaveBeenCalledTimes(1));
    expect(submitBatch.mock.calls[0]?.[1]).toMatchObject({
      nothingToOpen: true,
      stock: [],
      receivables: [],
      payables: [],
      journalLines: [],
    });
  });

  test("not offered once a file is chosen, or without a start date", async () => {
    renderPage(first({}));
    await screen.findByTestId("books-cutover-nothing");
    pickStock();
    await waitFor(() => expect(screen.queryByTestId("books-cutover-nothing")).toBeNull());
    cleanup();
    renderPage(first(null));
    await screen.findByTestId("books-cutover-form");
    expect(screen.queryByTestId("books-cutover-nothing")).toBeNull();
  });
});

describe("every refused part again", () => {
  const all = "Send every refused part again";

  test("one press with the batch and a key; the answer stays on screen", async () => {
    renderPage(refused());
    expect((await screen.findAllByText(/not part of this opening/)).length).toBe(2);
    const waiting = refused({ blockedBy: "parts_waiting", failedPartCount: 0, failedParts: [] });
    offerAll.mockResolvedValue({ status: 200, data: waiting });
    getCutover.mockResolvedValue({ status: 200, data: waiting });
    fireEvent.click(button(all));
    fireEvent.click(button(all));
    expect(await screen.findByText(/The refused parts were sent again/)).toBeTruthy();
    expect(offerAll).toHaveBeenCalledTimes(1);
    expect(offerAll.mock.calls[0]?.slice(0, 2)).toEqual([TENANT, BATCH]);
    expect(offerAll.mock.calls[0]?.[2]).toMatch(/^[\x21-\x7E]{16,128}$/);
    await waitFor(() => expect(screen.queryByRole("button", { name: all })).toBeNull());
  });

  test("no answer: said, and the next press keeps the key", async () => {
    renderPage(refused());
    await screen.findByTestId("books-cutover-recovery");
    offerAll.mockRejectedValue(new Error("network"));
    fireEvent.click(button(all));
    expect(await screen.findByText(/Sending them again is safe/)).toBeTruthy();
    fireEvent.click(button(all));
    await waitFor(() => expect(offerAll).toHaveBeenCalledTimes(2));
    expect(offerAll.mock.calls[1]?.[2]).toBe(offerAll.mock.calls[0]?.[2]);
  });

  test("not offered for one part, without a part to offer, or by an older server", async () => {
    const { wait: _, ...older } = refused();
    for (const cutover of [
      refused({ failedPartCount: 1, failedParts: [failedPart(T1)] }),
      refused({ failedParts: [failedPart(T1, "stock_part_cancelled")] }),
      older as BooksCutover,
    ]) {
      renderPage(cutover);
      await screen.findByTestId("books-cutover-failed-parts");
      expect(screen.queryByRole("button", { name: all })).toBeNull();
      cleanup();
    }
  });

  test("the answers", () => {
    const kind = (status: number, body: object) => classifyOfferAll({ status, ...body }).kind;
    expect(kind(200, { data: { ...refused(), status: "posting" } })).toBe("queued");
    expect(kind(200, { data: refused() })).toBe("unchanged");
    const changed = { error: { code: "books_cutover_changed_concurrently" } };
    expect(kind(409, { error: changed })).toBe("stillFailing");
    expect(kind(409, { error: { error: { code: "idempotency_key_conflict" } } })).toBe("rejected");
    expect(kind(503, {})).toBe("failed");
    expect(reasonKey("books_not_empty")).toBe("booksCutover.reason.booksNotEmpty");
  });

  test("its answer ends once the parts no longer wait", () => {
    const sent = {
      workItemRef: null,
      batchId: BATCH,
      lastChangedAt: "2026-05-02T09:00:00.000Z",
      answer: { kind: "queued" },
    } as const;
    const later = { lastChangedAt: "2026-05-02T09:10:00.000Z" };
    expect(isOver(sent, refused({ ...later, blockedBy: "parts_waiting" }))).toBe(false);
    expect(isOver(sent, refused({ ...later, blockedBy: "look_needed" }))).toBe(true);
  });
});

test("Arabic copy", async () => {
  setLocale("ar");
  try {
    renderPage(first({ unmet: ["start_day_not_begun"], closedCount: 2 }));
    const text = (await panel()).textContent;
    expect(text).toContain("لا يصل شيء إلى ERPNext قبل دخول الأرصدة الافتتاحية");
    expect(text).toContain("7 مستندات تنتظر.");
    expect(text).toContain("مستندان من قبل تاريخ البدء لن يُرسلا");
  } finally {
    setLocale("en");
  }
});
