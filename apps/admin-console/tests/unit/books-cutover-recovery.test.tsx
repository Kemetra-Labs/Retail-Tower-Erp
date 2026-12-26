import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RTV-91: recovering a failed opening batch, against mocked contract answers
 * (`console-books-cutover.openapi.yaml` 1.4.0-draft).
 *
 * - each `blockedBy`: the next step, and a send that stays off with its reason
 *   while the chosen files stay;
 * - the check: asked once with a key, awaited, then the status is read again;
 *   an answer that does not count is said;
 * - the documents and what to do with each; the failed parts and sending one again;
 * - the refusals of a replacement, with the lines that no longer match;
 * - tenant_admin and an older server without `recovery`; Arabic copy.
 */
const getCutover = vi.fn();
const submitBatch = vi.fn();
vi.mock("@/lib/books-cutover-queries", () => ({
  consoleGetBooksCutover: (...a: unknown[]) => getCutover(...a),
  consoleSubmitBooksCutoverBatch: (...a: unknown[]) => submitBatch(...a),
  consoleGetOlderPurchases: async () => ({ status: 404 }),
}));
const getReading = vi.fn();
const requestReading = vi.fn();
vi.mock("@/lib/purchasing-queries", () => ({
  getBalanceReading: (...a: unknown[]) => getReading(...a),
  requestBalanceReading: (...a: unknown[]) => requestReading(...a),
}));
const repairPosting = vi.fn();
vi.mock("@/lib/erp-posting-repair-queries", () => ({
  repairPosting: (...a: unknown[]) => repairPosting(...a),
}));
vi.mock("@/lib/people-queries", () => ({
  consoleListPeopleNames: async () => ({ status: 200, data: { items: [] } }),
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
  classifyPartAnswer,
  documentAdviceKey,
  isOver,
  nextStepKey,
  postedPartDetailsOf,
  reasonKey,
  sendBlockKey,
  waitsOnServer,
} from "@/books-cutover/openingRecovery";
import { setLocale } from "@/i18n/locale";
import type { BooksCutover, BooksCutoverRecovery } from "@/lib/books-cutover-queries";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";

const TENANT = "0190f000-0000-7000-8000-0000000000a1";
const STORE = "0190f000-0000-7000-8000-0000000000b1";
const PRODUCT = "0190f000-0000-7000-8000-0000000000e1";
const BATCH = "0190f000-0000-7000-8000-0000000000d1";
const LEDGER = "0190f000-0000-7000-8000-0000000000f1";
const OTHER = "0190f000-0000-7000-8000-0000000000f2";
const CHANGED = "2026-05-02T09:00:00.000Z";
const EARLY = "2026-05-02T08:59:00.000Z";
const ASKED = "2026-05-02T09:05:00.000Z";

const base: BooksCutoverRecovery = {
  blockedBy: "look_needed",
  lookedAt: null,
  lastChangedAt: CHANGED,
  keptPartCount: 0,
  gonePartCount: 0,
  documentCount: 0,
  documents: [],
  failedPartCount: 1,
  failedParts: [
    {
      workItemRef: LEDGER,
      kind: "opening_ledger",
      storeId: null,
      failureCode: "unmapped_account",
    },
  ],
};
const ready: BooksCutoverRecovery = {
  ...base,
  blockedBy: null,
  lookedAt: ASKED,
  keptPartCount: 2,
  gonePartCount: 1,
};
const journalEntry = {
  doctype: "Journal Entry",
  name: "ACC-JV-1",
  state: "submitted",
  storeId: null,
  workItemRef: LEDGER,
} as const;
const unsettled: BooksCutoverRecovery = {
  ...base,
  blockedBy: "documents_unsettled",
  lookedAt: ASKED,
  documentCount: 60,
  documents: [
    journalEntry,
    {
      doctype: "Stock Reconciliation",
      name: "SR-9",
      state: "draft",
      storeId: STORE,
      workItemRef: null,
    },
  ],
};

function failedWith(recovery?: BooksCutoverRecovery) {
  return {
    tenantId: TENANT,
    status: "failed",
    cutoverDate: "2026-05-01",
    latestBatchId: BATCH,
    submittedAt: "2026-05-02T08:00:00Z",
    submittedByUserId: null,
    failureCode: "unmapped_account",
    preCutoverSalesCount: 0,
    stores: [{ storeId: STORE, status: "posted", heldSalesCount: 0, failureCode: null }],
    ...(recovery ? { recovery } : {}),
  } as BooksCutover;
}
const reading = (requestedAt: string | null) => ({
  status: 200,
  data: { usable: false, readingAt: null, problem: "never_read", requestedAt },
});

let client: QueryClient;
function renderPage(recovery?: BooksCutoverRecovery): void {
  getCutover.mockResolvedValue({ status: 200, data: failedWith(recovery) });
  client = createQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BooksCutoverPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const poll = () => act(() => client.refetchQueries({ queryKey: ["books-look"] }));
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const nextStep = async () => (await screen.findByTestId("books-cutover-next")).textContent;

function pick(label: RegExp, content: string, name = "file.csv"): void {
  fireEvent.change(screen.getByLabelText(label), {
    target: { files: [new File([content], name, { type: "text/csv" })] },
  });
}

async function fillAndSend(): Promise<void> {
  await screen.findByTestId("books-cutover-form");
  fireEvent.change(screen.getByLabelText(/^Cutover date/), { target: { value: "2026-05-01" } });
  pick(
    /^Opening stock/,
    `store_id,product_id,quantity,unit,unit_cost\n${STORE},${PRODUCT},4,Nos,25`,
  );
  pick(/^Opening Trial Balance/, "account,debit,credit\nCapital Stock,,100");
  fireEvent.change(screen.getByLabelText(/^Accountant's name/), { target: { value: "Lab" } });
  fireEvent.change(screen.getByLabelText(/^Signed on/), { target: { value: "2026-05-02" } });
  pick(/^Signed file/, "abc", "signed.pdf");
  await waitFor(() =>
    expect(screen.getByTestId("books-cutover-balance").textContent).toBe("The batch balances."),
  );
  await new Promise((r) => setTimeout(r, 50));
  fireEvent.click(button("Send the corrected opening"));
  await waitFor(() => expect(submitBatch).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  for (const f of [getCutover, submitBatch, getReading, requestReading, repairPosting]) {
    f.mockReset();
  }
  resetRateLimit();
  getReading.mockResolvedValue(reading(null));
  activeContext.mockReturnValue({
    context: { active_tenant: { id: TENANT }, active_role_code: "owner" },
  });
});
afterEach(cleanup);

describe("what stands in the way", () => {
  test.each([
    ["parts_waiting", /^Next step: Wait\. A part is still waiting/, /a part is still waiting/],
    ["connector_not_single", /exactly one active connection/, /which accounting site answers/],
    ["look_needed", /Check the accounting system/, /until the accounting system is checked/],
    ["documents_unsettled", /Deal with the documents/, /until the documents above/],
  ] as const)("%s: the next step, and the send is off with its reason", async (by, next, why) => {
    renderPage({ ...base, blockedBy: by });
    expect(await nextStep()).toMatch(next);
    expect(screen.getByTestId("books-cutover-blocked").textContent).toMatch(why);
    const send = button("Send the corrected opening");
    expect(send.disabled).toBe(true);
    expect(send.getAttribute("aria-describedby")).toBe("books-cutover-blocked");
    // A check is no use while a part waits or while it is unclear which site answers.
    const lookable = by === "look_needed" || by === "documents_unsettled";
    expect(screen.queryByRole("button", { name: "Check ERPNext" }) !== null).toBe(lookable);
  });

  test("nothing: what stays, what goes again, and the send is open", async () => {
    renderPage(ready);
    expect(await nextStep()).toMatch(/can send the corrected opening now/);
    const facts = screen.getByTestId("books-cutover-look-facts").textContent;
    expect(facts).toContain("Checked at");
    expect(facts).toContain("2 posted stock parts stay.");
    expect(facts).toContain("1 posted stock part is no longer in the accounting system.");
    expect(facts).toContain("Otherwise do not cancel it.");
    expect(button("Send the corrected opening").disabled).toBe(false);
    expect(screen.queryByTestId("books-cutover-blocked")).toBeNull();
  });

  test("a reason this version does not know still blocks", () => {
    const unknown = { ...base, blockedBy: "something_new" } as unknown as BooksCutoverRecovery;
    expect(nextStepKey(unknown)).toBe("booksCutover.recovery.next.unknown");
    expect(sendBlockKey(failedWith(unknown))).toBe("booksCutover.recovery.next.unknown");
  });

  test("an older server without `recovery`: no claim, and the send stays open", async () => {
    renderPage();
    await screen.findByTestId("books-cutover-form");
    expect(screen.queryByTestId("books-cutover-recovery")).toBeNull();
    expect(button("Send the corrected opening").disabled).toBe(false);
    expect(getReading).not.toHaveBeenCalled();
  });

  test("the page reads again by itself only while the server or time moves the batch", () => {
    const at = (blockedBy: BooksCutoverRecovery["blockedBy"]) =>
      waitsOnServer(failedWith({ ...base, blockedBy }));
    expect(at("parts_waiting")).toBe(true);
    expect(at("connector_not_single")).toBe(true);
    expect(at("look_needed")).toBe(false);
    expect(at(null)).toBe(false);
    expect(waitsOnServer({ ...failedWith(), status: "posting" })).toBe(true);
    expect(waitsOnServer({ ...failedWith(), status: "posted" })).toBe(false);
  });
});

describe("a page that updates by itself", () => {
  afterEach(() => vi.useRealTimers());

  test("a passing fault does not stop it; a lost session does", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderPage({ ...base, blockedBy: "parts_waiting" });
    await screen.findByTestId("books-cutover-next");
    const reads = () => getCutover.mock.calls.length;
    const wait = () => act(() => vi.advanceTimersByTimeAsync(31_000));
    getCutover.mockResolvedValue({ status: 503 });
    await wait();
    const afterFault = reads();
    expect(afterFault).toBeGreaterThan(1);
    getCutover.mockResolvedValue({ status: 401 });
    await wait();
    expect(reads()).toBe(afterFault + 1);
    await wait();
    expect(reads()).toBe(afterFault + 1);
  });
});

describe("the check of ERPNext", () => {
  test("asked once with a key, awaited, then the status is read again and the send opens", async () => {
    renderPage(base);
    await screen.findByTestId("books-cutover-next");
    requestReading.mockResolvedValue({ ...reading(ASKED), status: 202 });
    getReading.mockResolvedValue(reading(ASKED));
    fireEvent.click(button("Check ERPNext"));
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
    fireEvent.click(button("Check ERPNext"));
    expect(requestReading).toHaveBeenCalledTimes(1);
    expect(requestReading.mock.calls[0]?.[0]).toMatch(/^[\x21-\x7E]{16,128}$/);
    getCutover.mockResolvedValue({ status: 200, data: failedWith(ready) });
    getReading.mockResolvedValue(reading(null));
    await poll();
    await waitFor(() => expect(button("Send the corrected opening").disabled).toBe(false));
    expect(screen.queryByText(/without an answer that counts/)).toBeNull();
    // Once it expires it is needed again, but it did count.
    getCutover.mockResolvedValue({ status: 200, data: failedWith(base) });
    await act(() => client.refetchQueries({ queryKey: ["books-cutover"] }));
    await waitFor(() => expect(button("Send the corrected opening").disabled).toBe(true));
    expect(screen.queryByText(/without an answer that counts/)).toBeNull();
  });

  test("the answer to asking is lost but the check ran: no failure is left, and a new press has a new key", async () => {
    renderPage(base);
    await screen.findByTestId("books-cutover-next");
    requestReading.mockRejectedValue(new Error("network"));
    getReading.mockResolvedValue(reading(ASKED));
    fireEvent.click(button("Check ERPNext"));
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
    getCutover.mockResolvedValue({ status: 200, data: failedWith(ready) });
    getReading.mockResolvedValue(reading(null));
    await poll();
    await waitFor(() => expect(button("Send the corrected opening").disabled).toBe(false));
    await waitFor(() =>
      expect(
        screen.queryByText(/could not be asked for|whether the check was asked for/),
      ).toBeNull(),
    );
    fireEvent.click(button("Check ERPNext"));
    await waitFor(() => expect(requestReading).toHaveBeenCalledTimes(2));
    expect(requestReading.mock.calls[1]?.[0]).not.toBe(requestReading.mock.calls[0]?.[0]);
  });

  test("the wait for a check stops after a read that keeps failing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getReading.mockResolvedValue(reading(ASKED));
      renderPage(base);
      expect(await screen.findByText(/^Checking\./)).toBeTruthy();
      getReading.mockReset();
      getReading.mockResolvedValue({ status: 503 });
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(await screen.findByText(/Whether the check ended could not be read/)).toBeTruthy();
      // One read and its two retries, then none.
      expect(getReading).toHaveBeenCalledTimes(3);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(getReading).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a check that ended without an answer that counts is said", async () => {
    getReading.mockResolvedValue(reading(ASKED));
    renderPage(base);
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
    getReading.mockResolvedValue(reading(null));
    await poll();
    expect(await screen.findByText(/without an answer that counts/)).toBeTruthy();
    // A check from another session counts since.
    getCutover.mockResolvedValue({ status: 200, data: failedWith(ready) });
    await act(() => client.refetchQueries({ queryKey: ["books-cutover"] }));
    await waitFor(() => expect(screen.queryByText(/without an answer that counts/)).toBeNull());
  });

  test("pressed again before the status was read: the end of the old check does not hide the new failure", async () => {
    getReading.mockResolvedValue(reading(ASKED));
    renderPage(base);
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
    let answer: (res: unknown) => void = () => undefined;
    getCutover.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    getReading.mockResolvedValue(reading(null));
    await poll();
    requestReading.mockResolvedValue({ status: 503 });
    await waitFor(() => expect(button("Check ERPNext").getAttribute("aria-busy")).not.toBe("true"));
    fireEvent.click(button("Check ERPNext"));
    expect(await screen.findByText(/whether the check was asked for is unknown/)).toBeTruthy();
    await act(async () => answer({ status: 200, data: failedWith(base) }));
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.getByText(/whether the check was asked for is unknown/)).toBeTruthy();
  });

  test("a check whose end cannot be read stops waiting, and can be asked for again", async () => {
    getReading.mockResolvedValue(reading(ASKED));
    renderPage(base);
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
    getReading.mockResolvedValue({ status: 401 });
    await poll();
    expect(await screen.findByText(/Whether the check ended could not be read/)).toBeTruthy();
    requestReading.mockResolvedValue({ ...reading(ASKED), status: 202 });
    getReading.mockResolvedValue(reading(ASKED));
    fireEvent.click(button("Check ERPNext"));
    expect(await screen.findByText(/^Checking\./)).toBeTruthy();
  });

  test("a check asked for before the last change will not count, and that is said", async () => {
    getReading.mockResolvedValue(reading(EARLY));
    renderPage(base);
    expect(await screen.findByText(/before the last change, so it will not count/)).toBeTruthy();
  });

  test("no answer: it can be asked for again, with the same key", async () => {
    renderPage(base);
    await screen.findByTestId("books-cutover-next");
    requestReading.mockRejectedValue(new Error("network"));
    fireEvent.click(button("Check ERPNext"));
    expect(await screen.findByText(/whether the check was asked for is unknown/)).toBeTruthy();
    fireEvent.click(button("Check ERPNext"));
    await waitFor(() => expect(requestReading).toHaveBeenCalledTimes(2));
    expect(requestReading.mock.calls[1]?.[0]).toBe(requestReading.mock.calls[0]?.[0]);
  });
});

describe("the documents to deal with", () => {
  test("each with its state and what to do, and how many are not shown", async () => {
    renderPage(unsettled);
    const rows = within(await screen.findByTestId("books-cutover-documents")).getAllByRole("row");
    expect(rows[1]?.textContent).toContain("Journal Entry ACC-JV-1");
    expect(rows[1]?.textContent).toContain(
      "cancel every document of that part in ERPNext, not only this one.",
    );
    expect(rows[2]?.textContent).toContain("Draft");
    expect(rows[2]?.textContent).toContain("Delete it in ERPNext.");
    expect(screen.getByText("Showing the first 2 of 60.")).toBeTruthy();
  });

  test("a part is offered again only when it failed, or when not every failed part is listed", () => {
    expect(documentAdviceKey(journalEntry, unsettled)).toBe(
      "booksCutover.document.advice.submittedLedger",
    );
    const stock = { ...journalEntry, doctype: "Stock Reconciliation" } as const;
    expect(documentAdviceKey(stock, unsettled)).toBe("booksCutover.document.advice.submitted");
    expect(documentAdviceKey({ ...stock, state: "draft" }, unsettled)).toBe(
      "booksCutover.document.advice.draft",
    );
    const second = { ...journalEntry, workItemRef: OTHER };
    expect(documentAdviceKey(second, unsettled)).toBe(
      "booksCutover.document.advice.submittedLeftover",
    );
    expect(documentAdviceKey(second, { ...unsettled, failedPartCount: 51 })).toBe(
      "booksCutover.document.advice.submittedLedger",
    );
    expect(documentAdviceKey({ ...journalEntry, state: "in_progress" }, unsettled)).toBe(
      "booksCutover.document.advice.wait",
    );
    expect(documentAdviceKey({ ...journalEntry, state: "draft" }, unsettled)).toBe(
      "booksCutover.document.advice.draftLedger",
    );
  });

  test("once posted stock is gone the ledger cannot be finished, so its documents go", () => {
    const gone = { ...unsettled, gonePartCount: 1 };
    expect(documentAdviceKey(journalEntry, gone)).toBe(
      "booksCutover.document.advice.submittedLeftover",
    );
    const [part] = unsettled.failedParts;
    const refused = {
      ...unsettled,
      failedParts: part ? [{ ...part, failureCode: "stock_part_cancelled" }] : [],
    };
    expect(documentAdviceKey({ ...journalEntry, state: "draft" }, refused)).toBe(
      "booksCutover.document.advice.draftLeftover",
    );
    // Another store's stock document does not depend on it.
    const stock = {
      ...journalEntry,
      doctype: "Stock Reconciliation",
      storeId: STORE,
      workItemRef: OTHER,
    } as const;
    const stockFailed = {
      ...gone,
      failedParts: part ? [{ ...part, workItemRef: OTHER, storeId: STORE }] : [],
    };
    expect(documentAdviceKey(stock, stockFailed)).toBe("booksCutover.document.advice.submitted");
  });
});

describe("sending one part again", () => {
  const sendPart = /^Send this part again/;

  test("the reason in words with its code; the answer stays after the batch moves on", async () => {
    renderPage(base);
    const parts = await screen.findByTestId("books-cutover-failed-parts");
    expect(parts.textContent).toContain(
      "An account is missing, disabled or a group. (unmapped_account)",
    );
    repairPosting.mockResolvedValue({ status: 201, data: { outcome: "eligible_again" } });
    getCutover.mockResolvedValue({
      status: 200,
      data: { ...failedWith(), status: "posting", failureCode: null, recovery: null },
    });
    const send = button(sendPart);
    fireEvent.click(send);
    fireEvent.click(send);
    expect(await screen.findByText(/^The part was sent again/)).toBeTruthy();
    expect(repairPosting).toHaveBeenCalledTimes(1);
    expect(repairPosting.mock.calls[0]?.[0]).toBe(LEDGER);
    await waitFor(() => expect(screen.queryByTestId("books-cutover-recovery")).toBeNull());
    expect(screen.getByText(/^The part was sent again/)).toBeTruthy();
  });

  test("refused again: the files are still there, the old notice is gone, and a new press has a new key", async () => {
    renderPage(base);
    await screen.findByTestId("books-cutover-failed-parts");
    pick(
      /^Opening stock/,
      `store_id,product_id,quantity,unit,unit_cost\n${STORE},${PRODUCT},4,Nos,25`,
    );
    await screen.findByTestId("books-cutover-stock-read");
    // The answer is lost, though the part was sent.
    repairPosting.mockRejectedValue(new Error("network"));
    getCutover.mockResolvedValue({
      status: 200,
      data: { ...failedWith(), status: "posting", failureCode: null, recovery: null },
    });
    const send = button(sendPart);
    send.focus();
    fireEvent.click(send);
    await waitFor(() => expect(screen.queryByTestId("books-cutover-recovery")).toBeNull());
    // The pressed button is gone, so the status heading holds the focus; the form waits out of sight.
    await waitFor(() => expect(document.activeElement?.id).toBe("books-cutover-status-title"));
    expect(screen.queryByRole("button", { name: "Send the corrected opening" })).toBeNull();

    getCutover.mockResolvedValue({
      status: 200,
      data: failedWith({ ...base, lastChangedAt: ASKED }),
    });
    await act(() => client.refetchQueries({ queryKey: ["books-cutover"] }));
    await screen.findByTestId("books-cutover-failed-parts");
    expect(screen.getByTestId("books-cutover-stock-read").textContent).toBe("1 valid row read.");
    repairPosting.mockResolvedValue({ status: 201, data: { outcome: "eligible_again" } });
    fireEvent.click(button(sendPart));
    expect(await screen.findByText(/^The part was sent again/)).toBeTruthy();
    expect(repairPosting.mock.calls[1]?.[1]).not.toBe(repairPosting.mock.calls[0]?.[1]);

    getCutover.mockResolvedValue({
      status: 200,
      data: failedWith({ ...base, lastChangedAt: "2026-05-02T10:00:00.000Z" }),
    });
    await act(() => client.refetchQueries({ queryKey: ["books-cutover"] }));
    await waitFor(() => expect(screen.queryByText(/^The part was sent again/)).toBeNull());
  });

  test("a cancelled stock document: only the whole opening helps, so there is no resend", async () => {
    const [part] = base.failedParts;
    renderPage({
      ...base,
      failedParts: part ? [{ ...part, failureCode: "stock_part_cancelled" }] : [],
    });
    const parts = await screen.findByTestId("books-cutover-failed-parts");
    expect(parts.textContent).toContain("Send the whole corrected opening, even if");
    expect(screen.queryByRole("button", { name: sendPart })).toBeNull();
  });

  test("a stock part is gone: the ledger cannot be sent again, a refused stock part can", async () => {
    const stock = {
      workItemRef: OTHER,
      kind: "opening_stock",
      storeId: STORE,
      failureCode: "unmapped_item",
    } as const;
    renderPage({ ...ready, failedPartCount: 2, failedParts: [...base.failedParts, stock] });
    await screen.findByTestId("books-cutover-failed-parts");
    const sends = screen.getAllByRole("button", { name: sendPart });
    expect(sends.map((b) => b.id)).toEqual([`send-${OTHER}`]);
  });

  test("the waiting notice is over once everything has posted", () => {
    const sent = {
      workItemRef: OTHER,
      batchId: BATCH,
      lastChangedAt: CHANGED,
      answer: { kind: "queued" },
    } as const;
    expect(isOver(sent, failedWith(base))).toBe(false);
    expect(isOver(sent, { ...failedWith(), status: "posting" })).toBe(false);
    expect(isOver(sent, { ...failedWith(), status: "posted" })).toBe(true);
    const later = { ...base, lastChangedAt: ASKED };
    // Another part is still refused: this one waits, then has posted.
    expect(isOver(sent, failedWith({ ...later, blockedBy: "parts_waiting" }))).toBe(false);
    expect(isOver(sent, failedWith(later))).toBe(true);
    const unknown = { ...sent, answer: { kind: "failed" } } as const;
    expect(isOver(unknown, { ...failedWith(), status: "posted" })).toBe(true);
    expect(isOver(unknown, failedWith(later))).toBe(true);
    const unchanged = { ...sent, answer: { kind: "unchanged" } } as const;
    expect(isOver(unchanged, failedWith(later))).toBe(false);
    expect(isOver(unchanged, { ...failedWith(later), latestBatchId: OTHER })).toBe(true);
    // "This opening was replaced" stays beside the new batch until that one failed itself.
    const replaced = { ...sent, answer: { kind: "stillFailing" } } as const;
    expect(isOver(replaced, { ...failedWith(), latestBatchId: OTHER })).toBe(false);
    expect(isOver(replaced, { ...failedWith(base), latestBatchId: OTHER })).toBe(true);
    expect(isOver(replaced, failedWith(base))).toBe(false);
  });

  test("replaced in another session: that is said beside the new batch", async () => {
    renderPage(base);
    await screen.findByTestId("books-cutover-failed-parts");
    repairPosting.mockResolvedValue({ status: 201, data: { outcome: "still_failing" } });
    getCutover.mockResolvedValue({
      status: 200,
      data: { ...failedWith(), status: "submitted", latestBatchId: OTHER, recovery: null },
    });
    fireEvent.click(button(sendPart));
    await waitFor(() => expect(screen.queryByTestId("books-cutover-recovery")).toBeNull());
    expect(screen.getByText(/this opening was replaced/)).toBeTruthy();
  });

  test("no answer: unknown, and the retry reuses the key", async () => {
    renderPage(base);
    await screen.findByTestId("books-cutover-failed-parts");
    repairPosting.mockRejectedValue(new Error("network"));
    fireEvent.click(button(sendPart));
    expect(await screen.findByText(/whether the part was sent again is unknown/)).toBeTruthy();
    fireEvent.click(button(sendPart));
    await waitFor(() => expect(repairPosting).toHaveBeenCalledTimes(2));
    expect(repairPosting.mock.calls[1]?.[1]).toBe(repairPosting.mock.calls[0]?.[1]);
  });

  test("a refusal after a lost answer does not hide that the part may have been sent", async () => {
    renderPage(base);
    await screen.findByTestId("books-cutover-failed-parts");
    repairPosting.mockResolvedValueOnce({ status: 504 });
    fireEvent.click(button(sendPart));
    expect(await screen.findByText(/whether the part was sent again is unknown/)).toBeTruthy();
    expect(screen.queryByText(/may have been sent/)).toBeNull();
    repairPosting.mockResolvedValueOnce({ status: 403 });
    fireEvent.click(button(sendPart));
    expect(await screen.findByText(/The server refused to send this part again/)).toBeTruthy();
    expect(screen.getByText(/may have been sent/)).toBeTruthy();
    repairPosting.mockResolvedValueOnce({ status: 201, data: { outcome: "eligible_again" } });
    fireEvent.click(button(sendPart));
    await waitFor(() => expect(screen.queryByText(/may have been sent/)).toBeNull());
  });

  test.each([
    [{ status: 200, data: { outcome: "no_op_echo" } }, "unchanged"],
    [{ status: 201, data: { outcome: "still_failing" } }, "stillFailing"],
    [{ status: 201, data: { outcome: "new_word" } }, "failed"],
    [{ status: 201 }, "failed"],
    [{ status: 404 }, "unavailable"],
    [{ status: 429, retryAfter: 3 }, "rateLimited"],
    [{ status: 403, error: { error: { code: "forbidden" } } }, "rejected"],
    [{ status: 503 }, "failed"],
    [{ status: 408 }, "failed"],
  ])("%j is %s", (res, kind) => expect(classifyPartAnswer(res).kind).toBe(kind));

  test("an unknown or absent code has the general reason", () => {
    expect(reasonKey("brand_new_code")).toBe("booksCutover.reason.other");
    expect(reasonKey("constructor")).toBe("booksCutover.reason.other");
    expect(reasonKey(null)).toBe("booksCutover.reason.other");
    expect(reasonKey("not_submitted")).toBe("booksCutover.reason.notSubmitted");
  });
});

describe("a replacement the server refuses", () => {
  test.each([
    [409, "opening_look_needed", /check of the accounting system no longer counts/],
    [409, "opening_documents_unsettled", /still holds documents/],
    [409, "books_start_mismatch", /not the books start date recorded/],
    [422, "opening_item_repeated", /lead to the same item/],
  ])("%s %s is explained; the files stay", async (status, code, text) => {
    renderPage(ready);
    submitBatch.mockResolvedValue({ status, error: { error: { code, message: "x" } } });
    await fillAndSend();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.getByTestId("books-cutover-stock-read").textContent).toBe("1 valid row read.");
  });

  test("changed posted lines are listed as posted and as sent", async () => {
    renderPage(ready);
    const line = {
      storeId: STORE,
      warehouseRef: "Stores - RT",
      erpnextItemRef: "ITEM-1",
      posted: { quantity: "4", unit: "Nos", unitCost: "24" },
      sent: { quantity: "4", unit: "Nos", unitCost: "25" },
    };
    const details = {
      cutoverDate: "2026-05-01",
      currencyCode: "EGP",
      changedLineCount: 3,
      changedLines: [line, { ...line, erpnextItemRef: "ITEM-2", sent: null }],
    };
    submitBatch.mockResolvedValue({
      status: 409,
      error: { error: { code: "opening_posted_part_changed", message: "x", details } },
    });
    await fillAndSend();
    const shown = (await screen.findByTestId("books-cutover-changed-lines")).textContent;
    expect(shown).toContain("2026-05-01 · EGP");
    expect(shown).toContain("4 Nos × 24");
    expect(shown).toContain("4 Nos × 25");
    expect(shown).toContain("No line for this item");
    expect(shown).toContain("Showing the first 2 of 3.");
  });

  test("details of another shape are not shown", () => {
    expect(postedPartDetailsOf({ error: { code: "x" } })).toBeUndefined();
    expect(postedPartDetailsOf({ error: { details: { cutoverDate: 1 } } })).toBeUndefined();
    expect(postedPartDetailsOf("a proxy page")).toBeUndefined();
  });
});

describe("who and which language", () => {
  test("tenant_admin: the same facts, nothing to press, nothing asked", async () => {
    activeContext.mockReturnValue({
      context: { active_tenant: { id: TENANT }, active_role_code: "tenant_admin" },
    });
    renderPage(unsettled);
    expect(await screen.findByTestId("books-cutover-documents")).toBeTruthy();
    expect(screen.getByTestId("books-cutover-failed-parts")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(getReading).not.toHaveBeenCalled();
  });

  test("Arabic", async () => {
    setLocale("ar");
    try {
      renderPage(unsettled);
      expect(await nextStep()).toContain("عالج المستندات المذكورة أدناه في ERPNext");
      expect(button("فحص ERPNext")).toBeTruthy();
      expect(screen.getByTestId("books-cutover-documents").textContent).toContain("مسودة");
    } finally {
      setLocale("en");
    }
  });
});
