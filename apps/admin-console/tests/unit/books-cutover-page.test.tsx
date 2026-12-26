import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1704: the books cutover page against mocked contract answers
 * (`console-books-cutover.openapi.yaml` 1.1.0-draft).
 *
 * - who: owner sends, tenant_admin reads, anyone else and the deployment's
 *   non-disclosing 404 see "not available";
 * - the status: per store with names, pre-cutover sales, statements;
 * - the form: CSV previews name bad rows and the send stays off; a clean,
 *   balanced batch is sent with the read's `expectedBatchId`, zero-cost lines
 *   confirmed, and the signed file's SHA-256;
 * - every outcome: saved, 409, 422, 403, and a retry after no answer that
 *   reuses the Idempotency-Key;
 * - Arabic copy.
 */
const getCutover = vi.fn();
const submitBatch = vi.fn();
vi.mock("@/lib/books-cutover-queries", () => ({
  consoleGetBooksCutover: (...a: unknown[]) => getCutover(...a),
  consoleSubmitBooksCutoverBatch: (...a: unknown[]) => submitBatch(...a),
  consoleGetOlderPurchases: async () => ({ status: 404 }),
}));
const listPeopleNames = vi.fn();
vi.mock("@/lib/people-queries", () => ({
  consoleListPeopleNames: (...a: unknown[]) => listPeopleNames(...a),
}));
const listStores = vi.fn();
vi.mock("@/lib/rf2-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rf2-queries")>()),
  listStores: (...a: unknown[]) => listStores(...a),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { BooksCutoverPage } from "@/books-cutover/BooksCutoverPage";
import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";

const TENANT = "0190f000-0000-7000-8000-0000000000a1";
const STORE = "0190f000-0000-7000-8000-0000000000b1";
const PRODUCT = "0190f000-0000-7000-8000-0000000000e1";
const PRODUCT_2 = "0190f000-0000-7000-8000-0000000000e2";
const OMAR = "0190f000-0000-7000-8000-0000000000c1";
const BATCH = "0190f000-0000-7000-8000-0000000000d1";
const ABC_SHA = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

function ctx(role: string | null) {
  return { context: { active_tenant: { id: TENANT }, active_role_code: role } };
}

const notStarted = {
  tenantId: TENANT,
  status: "not_started",
  cutoverDate: null,
  latestBatchId: null,
  submittedAt: null,
  submittedByUserId: null,
  failureCode: null,
  preCutoverSalesCount: 0,
  stores: [],
};
const submitted = {
  ...notStarted,
  status: "submitted",
  cutoverDate: "2026-05-01",
  latestBatchId: BATCH,
  submittedAt: "2026-05-02T08:00:00Z",
  submittedByUserId: OMAR,
  preCutoverSalesCount: 12,
  stores: [{ storeId: STORE, status: "waiting", heldSalesCount: 3, failureCode: null }],
};
const failed = {
  ...submitted,
  status: "failed",
  failureCode: "temporary_opening_not_zero",
  stores: [{ storeId: STORE, status: "failed", heldSalesCount: 3, failureCode: "uom_mismatch" }],
};

function renderPage(): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <BooksCutoverPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function pick(label: RegExp, content: string, name = "file.csv"): void {
  fireEvent.change(screen.getByLabelText(label), {
    target: { files: [new File([content], name, { type: "text/csv" })] },
  });
}

const STOCK_CSV = [
  "store_id,product_id,quantity,unit,unit_cost",
  `${STORE},${PRODUCT},4,Nos,25`,
  `${STORE},${PRODUCT_2},2,Nos,0`,
].join("\n");
const JOURNAL_CSV = "account,debit,credit\nCapital Stock,,100";

/** A clean, balanced batch: 100 of stock against 100 of capital, one zero-cost line confirmed. */
async function fillBatch(): Promise<void> {
  await screen.findByTestId("books-cutover-form");
  fireEvent.change(screen.getByLabelText(/^Cutover date/), { target: { value: "2026-05-01" } });
  pick(/^Opening stock/, STOCK_CSV);
  pick(/^Opening Trial Balance/, JOURNAL_CSV);
  await waitFor(() =>
    expect(screen.getByTestId("books-cutover-journal-read").textContent).toBe("1 valid row read."),
  );
  await waitFor(() =>
    expect(screen.getByTestId("books-cutover-stock-read").textContent).toBe("2 valid rows read."),
  );
  fireEvent.click(screen.getByTestId("books-cutover-zero-cost"));
  fireEvent.change(screen.getByLabelText(/^Accountant's name/), {
    target: { value: "Lab Accountant" },
  });
  fireEvent.change(screen.getByLabelText(/^Signed on/), { target: { value: "2026-05-02" } });
  pick(/^Signed file/, "abc", "signed.pdf");
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.getByTestId("books-cutover-balance").textContent).toBe("The batch balances.");
}

const send = () =>
  fireEvent.click(screen.getByRole("button", { name: "Send the opening balances" }));

beforeEach(() => {
  getCutover.mockReset();
  submitBatch.mockReset();
  listPeopleNames.mockReset();
  listStores.mockReset();
  activeContext.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx("owner"));
  listPeopleNames.mockResolvedValue({
    status: 200,
    data: { items: [{ user_id: OMAR, display_name: "Omar Nabil" }] },
  });
  listStores.mockResolvedValue({
    status: 200,
    data: [{ id: STORE, code: "S1", name: "Downtown" }],
  });
});

afterEach(cleanup);

describe("who sees the page", () => {
  test.each(["store_manager", "cashier", null])("%s: not available, nothing asked", (role) => {
    activeContext.mockReturnValue(ctx(role));
    renderPage();
    expect(screen.getByText("Opening balances are not available for this tenant.")).toBeTruthy();
    expect(getCutover).not.toHaveBeenCalled();
  });

  test("the non-disclosing 404 (a tenant outside the lab allowlist): not available", async () => {
    getCutover.mockResolvedValue({ status: 404, error: { error: { code: "not_found" } } });
    renderPage();
    expect(
      await screen.findByText("Opening balances are not available for this tenant."),
    ).toBeTruthy();
    expect(screen.queryByTestId("books-cutover-form")).toBeNull();
  });

  test("tenant_admin: the status per store, no form", async () => {
    activeContext.mockReturnValue(ctx("tenant_admin"));
    getCutover.mockResolvedValue({ status: 200, data: submitted });
    renderPage();
    expect((await screen.findByTestId("books-cutover-status")).textContent).toBe(
      "Sent, waiting to post",
    );
    expect(
      screen.getByText("View only. The tenant owner sends the opening balances."),
    ).toBeTruthy();
    expect(screen.getByTestId("books-cutover-pre-sales").textContent).toBe(
      "12, never posted to the accounting system.",
    );
    expect(screen.getByTestId("books-cutover-statements").textContent).toContain("Not opened yet");
    await waitFor(() =>
      expect(screen.getByTestId("books-cutover-stores").textContent).toContain("Downtown"),
    );
    expect(screen.getByTestId("books-cutover-stores").textContent).toContain("Waiting to post");
    expect(screen.queryByTestId("books-cutover-form")).toBeNull();
  });

  test("owner with a batch still posting: wait, no accountant entry yet, no form", async () => {
    getCutover.mockResolvedValue({ status: 200, data: submitted });
    renderPage();
    await screen.findByTestId("books-cutover-status");
    expect(screen.getByText(/Wait until every part is posted/)).toBeTruthy();
    expect(screen.queryByText(/adjusting entry/)).toBeNull();
    expect(screen.queryByTestId("books-cutover-form")).toBeNull();
  });

  test("owner once everything posted: corrections go to the accountant", async () => {
    getCutover.mockResolvedValue({ status: 200, data: { ...submitted, status: "posted" } });
    renderPage();
    expect(await screen.findByText(/adjusting entry the accountant records/)).toBeTruthy();
  });

  test("owner with a failed batch: the refusal codes and a form that replaces it", async () => {
    getCutover.mockResolvedValue({ status: 200, data: failed });
    renderPage();
    expect((await screen.findByTestId("books-cutover-failure")).textContent).toBe(
      "(temporary_opening_not_zero)",
    );
    expect(screen.getByTestId("books-cutover-stores").textContent).toContain("(uom_mismatch)");
    await fillBatch();
    submitBatch.mockResolvedValue({ status: 201, data: { ...submitted, latestBatchId: OMAR } });
    fireEvent.click(screen.getByRole("button", { name: "Send the corrected opening" }));
    await waitFor(() => expect(submitBatch).toHaveBeenCalled());
    expect((submitBatch.mock.calls[0]?.[1] as { expectedBatchId: string }).expectedBatchId).toBe(
      BATCH,
    );
  });
});

describe("the CSV previews", () => {
  test("bad rows are named by line and column, and nothing is sent", async () => {
    getCutover.mockResolvedValue({ status: 200, data: notStarted });
    renderPage();
    await screen.findByTestId("books-cutover-form");
    pick(/^Opening stock/, `store_id,product_id,quantity,unit,unit_cost\nnope,${PRODUCT},0,Nos,1`);
    const field = await screen.findByTestId("books-cutover-stock-field");
    await waitFor(() =>
      expect(field.textContent).toContain("Line 2, column store_id: Not a valid id."),
    );
    expect(field.textContent).toContain(
      "Line 2, column quantity: The quantity must be above zero.",
    );
    send();
    const blockers = screen.getByTestId("books-cutover-blockers").textContent;
    expect(blockers).toContain("Fix the rows named in the files.");
    expect(blockers).toContain("Choose the cutover date");
    expect(blockers).toContain("Enter the accountant's name.");
    expect(submitBatch).not.toHaveBeenCalled();
  });

  test("an unbalanced batch shows the difference and is not sent", async () => {
    getCutover.mockResolvedValue({ status: 200, data: notStarted });
    renderPage();
    await screen.findByTestId("books-cutover-form");
    pick(/^Opening Trial Balance/, "account,debit,credit\nCash,100,");
    await waitFor(() =>
      expect(screen.getByTestId("books-cutover-balance").textContent).toBe(
        "The batch does not balance. Difference: 100.00 EGP",
      ),
    );
    send();
    expect(screen.getByTestId("books-cutover-blockers").textContent).toContain("does not balance");
    expect(submitBatch).not.toHaveBeenCalled();
  });
});

describe("submit outcomes", () => {
  beforeEach(() => getCutover.mockResolvedValue({ status: 200, data: notStarted }));

  test("saved: the contract's body, then the server's status", async () => {
    renderPage();
    await fillBatch();
    submitBatch.mockResolvedValue({ status: 201, data: submitted });
    send();
    expect(await screen.findByText(/The opening balances were sent/)).toBeTruthy();
    const [tenantId, body, key] = submitBatch.mock.calls[0] as [string, unknown, string];
    expect(tenantId).toBe(TENANT);
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
    expect(body).toEqual({
      expectedBatchId: null,
      cutoverDate: "2026-05-01",
      currencyCode: "EGP",
      stock: [
        {
          storeId: STORE,
          lines: [
            {
              productId: PRODUCT,
              quantity: "4",
              unit: "Nos",
              unitCost: "25",
              zeroCostConfirmed: false,
            },
            {
              productId: PRODUCT_2,
              quantity: "2",
              unit: "Nos",
              unitCost: "0",
              zeroCostConfirmed: true,
            },
          ],
        },
      ],
      receivables: [],
      payables: [],
      journalLines: [{ accountRef: "Capital Stock", debit: "0", credit: "100" }],
      accountant: { name: "Lab Accountant", signedOn: "2026-05-02", fileSha256: ABC_SHA },
    });
    expect((await screen.findByTestId("books-cutover-status")).textContent).toBe(
      "Sent, waiting to post",
    );
    expect(screen.queryByTestId("books-cutover-form")).toBeNull();
  });

  test.each([
    [409, "books_cutover_changed_concurrently", /changed in another session/],
    [409, "books_cutover_already_posted", /batch is posted, or part of it is still waiting/],
    [422, "opening_connector_not_ready", /connector does not accept opening balances yet/],
    [422, "opening_store_unmapped", /no warehouse in the accounting system yet/],
    [403, "owner_required", /Only the tenant owner sends the opening balances/],
  ])("%s %s is explained and the status is read again", async (status, code, text) => {
    renderPage();
    await fillBatch();
    submitBatch.mockResolvedValue({ status, error: { error: { code, message: "x" } } });
    send();
    expect(await screen.findByText(text)).toBeTruthy();
    await waitFor(() => expect(getCutover).toHaveBeenCalledTimes(2));
  });

  test("no answer: the retry of the same batch reuses the Idempotency-Key", async () => {
    renderPage();
    await fillBatch();
    submitBatch.mockRejectedValueOnce(new Error("network"));
    send();
    expect(await screen.findByText(/whether the batch was recorded is unknown/)).toBeTruthy();
    submitBatch.mockResolvedValueOnce({ status: 201, data: submitted });
    send();
    await waitFor(() => expect(submitBatch).toHaveBeenCalledTimes(2));
    expect(submitBatch.mock.calls[1]?.[2]).toBe(submitBatch.mock.calls[0]?.[2]);
    expect(await screen.findByText(/The opening balances were sent/)).toBeTruthy();
  });
});

describe("file and read changes", () => {
  beforeEach(() => getCutover.mockResolvedValue({ status: 200, data: notStarted }));

  test("a new stock file needs its zero-cost lines confirmed again", async () => {
    renderPage();
    await fillBatch();
    const box = () => screen.getByTestId("books-cutover-zero-cost") as HTMLInputElement;
    expect(box().checked).toBe(true);
    pick(/^Opening stock/, STOCK_CSV, "again.csv");
    await waitFor(() => expect(box().checked).toBe(false));
  });

  test("a refusal after a lost answer does not hide that the batch may have been recorded", async () => {
    renderPage();
    await fillBatch();
    submitBatch.mockResolvedValueOnce({ status: 408 });
    send();
    expect(await screen.findByText(/whether the batch was recorded is unknown/)).toBeTruthy();
    submitBatch.mockResolvedValueOnce({
      status: 409,
      error: { error: { code: "books_cutover_changed_concurrently", request_id: "req-2" } },
    });
    send();
    expect(await screen.findByText(/changed in another session/)).toBeTruthy();
    expect(screen.getByText(/its files may have been recorded/)).toBeTruthy();
  });

  test("a failed re-read keeps the draft and the retained key", async () => {
    renderPage();
    await fillBatch();
    getCutover.mockResolvedValue({ status: 503, error: { error: { request_id: "req-1" } } });
    submitBatch.mockRejectedValueOnce(new Error("network"));
    send();
    expect(await screen.findByText(/whether the batch was recorded is unknown/)).toBeTruthy();
    await waitFor(() => expect(getCutover).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("books-cutover-form")).toBeTruthy();
    submitBatch.mockResolvedValueOnce({ status: 201, data: submitted });
    send();
    await waitFor(() => expect(submitBatch).toHaveBeenCalledTimes(2));
    expect(submitBatch.mock.calls[1]?.[2]).toBe(submitBatch.mock.calls[0]?.[2]);
  });
});

describe("Arabic (RTL default copy)", () => {
  test("the status and the form read in Arabic", async () => {
    setLocale("ar");
    try {
      getCutover.mockResolvedValue({ status: 200, data: failed });
      renderPage();
      expect((await screen.findByTestId("books-cutover-status")).textContent).toBe(
        "رفضها نظام المحاسبة",
      );
      expect(screen.getByText("الأرصدة الافتتاحية وبدء الدفاتر")).toBeTruthy();
      expect(screen.getByTestId("books-cutover-statements").textContent).toContain("لم تُفتح بعد");
      expect(screen.getByRole("button", { name: "إرسال الأرصدة المصحّحة" })).toBeTruthy();
    } finally {
      setLocale("en");
    }
  });
});
