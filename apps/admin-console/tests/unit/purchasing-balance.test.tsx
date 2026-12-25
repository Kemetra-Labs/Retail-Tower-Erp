import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const listSuppliers = vi.fn();
const listSupplierInvoices = vi.fn();
const listSupplierPayments = vi.fn();
const createSupplierPayment = vi.fn();
const getSupplierBalance = vi.fn();
const getBalanceReading = vi.fn();
const requestBalanceReading = vi.fn();
const repairPosting = vi.fn();
vi.mock("@/lib/erp-posting-repair-queries", () => ({
  IDEMPOTENCY_IN_PROGRESS_STATUS: 425,
  repairPosting: (...a: unknown[]) => repairPosting(...a),
}));
vi.mock("@/lib/purchasing-queries", () => ({
  listSuppliers: (...a: unknown[]) => listSuppliers(...a),
  listSupplierInvoices: (...a: unknown[]) => listSupplierInvoices(...a),
  listSupplierPayments: (...a: unknown[]) => listSupplierPayments(...a),
  createSupplierPayment: (...a: unknown[]) => createSupplierPayment(...a),
  getSupplierBalance: (...a: unknown[]) => getSupplierBalance(...a),
  getBalanceReading: (...a: unknown[]) => getBalanceReading(...a),
  requestBalanceReading: (...a: unknown[]) => requestBalanceReading(...a),
}));

import type { InvoiceBalance } from "@/lib/purchasing-queries";
import { awaitsReading, payHold, shouldAsk } from "@/lib/purchasingBalance";
import { amountsOf, buildPayment, isPositive, leavesCredit } from "@/lib/purchasingLogic";
import { createQueryClient } from "@/lib/query";
import { InvoicesTab, PaymentsTab } from "@/purchasing/routes";

/**
 * RTV-42: amounts owed come from ERPNext's latest reading. The screens say how old it is, ask for a
 * new one, say why an invoice cannot be paid, offer the supplier's credit, and explain a refused
 * payment without ever repeating it.
 */

const T0 = "2026-12-23T10:00:00Z";
const T1 = "2026-12-23T10:30:00Z";
const balance = (over: Partial<InvoiceBalance> = {}): InvoiceBalance => ({
  state: "owed",
  owedAmount: "500.00",
  availableAmount: "500.00",
  creditAmount: "0.00",
  paidNotInErpnextAmount: "0.00",
  blockingReturns: [],
  ...over,
});
const invoice = (n: number, b: InvoiceBalance | undefined, over = {}) => ({
  invoiceId: `inv-${n}`,
  basis: "direct",
  supplierId: "sup-1",
  supplierName: "Delta Foods",
  supplierInvoiceNumber: `INV-${n}`,
  invoiceDate: "2026-12-04",
  dueDate: "2027-01-03",
  recordedAt: T0,
  currencyCode: "EGP",
  vatApplies: false,
  netAmount: "500.00",
  supplierTotal: "500.00",
  lines: [],
  paidAmount: "0.00",
  outstandingAmount: b?.availableAmount ?? "0.00",
  payment: "unpaid",
  posting: { status: "posted" },
  ...(b ? { balance: b } : {}),
  ...over,
});
const reading = (over = {}) => ({
  usable: true,
  readingAt: T0,
  problem: null,
  requestedAt: null,
  ...over,
});
const ok = (data: unknown) => ({ status: 200, data });
const NO_CREDIT = {
  supplierId: "sup-1",
  currencyCode: "EGP",
  reading: reading(),
  erpnext: { balance: "650.00", otherItemsAmount: "150.00" },
  credits: [],
  beforeBooksStart: { owedAmount: "0.00", creditAmount: "0.00", notCalculatedCount: 0 },
};
const RETURN = {
  returnId: "ret-1",
  storeId: "store-a",
  businessDate: "2026-12-10",
  postingStatus: "pending" as const,
};
const SCOPE = {
  tenantId: "t1",
  tenantName: "Northstar Retail",
  userId: "user-1",
  role: "owner",
  activeStoreId: null,
  stores: [
    { id: "store-a", name: "Maadi" },
    { id: "store-b", name: "Zamalek" },
  ],
};

function show(tab: React.ReactNode, client = createQueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={SCOPE} />}>
            <Route index element={tab} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openPayment(): Promise<HTMLElement> {
  show(<PaymentsTab />);
  return startPayment();
}

async function startPayment(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: "Record a payment" }));
  const drawer = await screen.findByRole("dialog");
  await screen.findByRole("option", { name: "Delta Foods" });
  fireEvent.change(within(drawer).getByRole("combobox", { name: /Supplier/ }), {
    target: { value: "sup-1" },
  });
  return drawer;
}
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const confirm = () => fireEvent.click(screen.getByRole("button", { name: "Confirm the payment" }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-12-23T10:00:30Z") });
  listSuppliers.mockResolvedValue(
    ok({ items: [{ supplierId: "sup-1", name: "Delta Foods", active: true }] }),
  );
  listSupplierInvoices.mockResolvedValue(ok({ items: [invoice(1, balance())] }));
  listSupplierPayments.mockResolvedValue(ok({ items: [] }));
  getSupplierBalance.mockResolvedValue(ok(NO_CREDIT));
  getBalanceReading.mockResolvedValue(ok(reading()));
  requestBalanceReading.mockResolvedValue(ok(reading({ requestedAt: T1 })));
});
afterEach(() => vi.useRealTimers());

describe("what can be paid", () => {
  test.each([
    [balance(), undefined],
    [undefined, undefined],
    [balance({ state: "updating", owedAmount: null, availableAmount: null }), "updating"],
    [balance({ state: "not_read", owedAmount: null, availableAmount: null }), "not_read"],
    [balance({ state: "refused", owedAmount: null, availableAmount: null }), "refused"],
    [balance({ state: "cancelled", owedAmount: null, availableAmount: null }), "cancelled"],
    [
      balance({ state: "nothing_owed", owedAmount: "0.00", availableAmount: "0.00" }),
      "nothing_owed",
    ],
    [balance({ availableAmount: "0.00", blockingReturns: [RETURN] }), "returns"],
    [
      balance({
        availableAmount: "0.00",
        blockingReturns: [RETURN, { ...RETURN, postingStatus: "rejected" }],
      }),
      "returnsRefused",
    ],
    [
      balance({ state: "before_books_start", owedAmount: "0.00", availableAmount: "0.00" }),
      "nothing_owed",
    ],
    [balance({ availableAmount: "0.00" }), "nothingLeft"],
    [balance({ state: "before_books_start" }), undefined],
    [balance({ state: "before_books_start", availableAmount: "0.00" }), "beforeBooks"],
    [balance({ state: "before_books_start", owedAmount: null, availableAmount: null }), "vat"],
  ])("case %#: %o", (b, hold) => {
    expect(payHold({ balance: b })).toBe(hold && `purchasing.hold.${hold}`);
  });

  test("only a newer reading helps an invoice being updated, not one with a refused return", () => {
    const waits = (b?: InvoiceBalance) => awaitsReading({ balance: b });
    expect(waits(balance({ state: "updating" }))).toBe(true);
    expect(waits(balance({ blockingReturns: [RETURN] }))).toBe(true);
    expect(waits(balance({ blockingReturns: [{ ...RETURN, postingStatus: "rejected" }] }))).toBe(
      false,
    );
    expect([waits(balance()), waits()]).toEqual([false, false]);
  });

  test("a new reading is asked for after a minute, never while one is awaited", () => {
    const at = Date.parse(T0);
    expect(shouldAsk(reading(), at + 60_000)).toBe(false);
    expect(shouldAsk(reading(), at + 60_001)).toBe(true);
    expect(shouldAsk(reading({ readingAt: null }), at)).toBe(true);
    expect(shouldAsk(reading({ readingAt: null, requestedAt: T0 }), at + 90_000)).toBe(false);
  });
});

describe("the money paid", () => {
  const base = {
    supplierId: "s1",
    businessDate: "2026-12-04",
    method: "bank_transfer" as const,
    storeId: "",
    reference: "",
    note: "",
  };

  test("is the invoices less the credit used", () => {
    const built = buildPayment({
      ...base,
      allocations: { i1: "300.10", i2: "50" },
      credits: { r1: "100.05", r2: "" },
    });
    expect(built.body).toMatchObject({
      amount: "250.05",
      credits: [{ returnId: "r1", amount: "100.05" }],
    });
  });

  test("must stay above zero, and a bad credit is refused on its row", () => {
    const all = buildPayment({ ...base, allocations: { i1: "100" }, credits: { r1: "100" } });
    expect(all.ok).toBe(false);
    expect(all.errors.credits).toBe("purchasing.errors.creditTooMuch");
    expect(all.amount).toBe("0.00");
    const bad = buildPayment({ ...base, allocations: { i1: "100" }, credits: { r1: "x" } });
    expect(bad.allocationErrors).toEqual({ r1: "purchasing.errors.amount" });
  });

  test("unused credit, vanished rows and zero amounts", () => {
    const credit = [{ availableAmount: "30.00" }, { availableAmount: "20.00" }];
    expect(leavesCredit(credit, { a: "30", b: "19.99" })).toBe(true);
    expect(leavesCredit(credit, { a: "30", b: "20" })).toBe(false);
    expect(leavesCredit([], {})).toBe(false);
    expect(amountsOf({ a: "1", b: "2" }, ["b"])).toEqual({ b: "2" });
    expect([isPositive("0.00"), isPositive("-1.00"), isPositive(null), isPositive("0.01")]).toEqual(
      [false, false, false, true],
    );
  });
});

describe("the reading", () => {
  test("a recent one shows its time and asks for nothing", async () => {
    show(<InvoicesTab />);
    expect((await screen.findByText(/Amounts owed come from ERPNext/)).textContent).toMatch(
      /Dec 23, 2026, 10:00 UTC/,
    );
    expect(requestBalanceReading).not.toHaveBeenCalled();
  });

  test("an old one is asked for once; when the new one arrives the invoices are read again", async () => {
    vi.setSystemTime(new Date("2026-12-23T10:30:00Z"));
    getBalanceReading
      .mockResolvedValueOnce(ok(reading({ usable: false, problem: "too_old" })))
      .mockResolvedValueOnce(
        ok(reading({ usable: false, problem: "reading_in_progress", requestedAt: T1 })),
      )
      .mockResolvedValue(ok(reading({ readingAt: T1 })));
    show(<InvoicesTab />);
    expect(await screen.findByText(/A new reading was requested/)).toBeTruthy();
    expect(await screen.findByText(/500\.00/, { selector: "td:nth-child(6) *" })).toBeTruthy();
    listSupplierInvoices.mockResolvedValue(
      ok({ items: [invoice(1, balance({ owedAmount: "200.00", availableAmount: "200.00" }))] }),
    );
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    expect(await screen.findByText(/200\.00/)).toBeTruthy();
    expect(screen.getByText(/10:30 UTC/)).toBeTruthy();
    expect(requestBalanceReading).toHaveBeenCalledTimes(1);
  });

  test("a lasting failure says what is wrong and can be asked again", async () => {
    getBalanceReading.mockResolvedValue(
      ok(reading({ usable: false, problem: "connector_offline" })),
    );
    show(<InvoicesTab />);
    expect(await screen.findByText(/The link to ERPNext did not answer/)).toBeTruthy();
    requestBalanceReading.mockResolvedValue({ status: 503 });
    fireEvent.click(screen.getByRole("button", { name: "Ask ERPNext again" }));
    expect(await screen.findByText(/A new reading could not be requested/)).toBeTruthy();
  });

  test("while an invoice waits for it, a new reading is asked for every minute", async () => {
    listSupplierInvoices.mockResolvedValue(
      ok({
        items: [
          invoice(1, balance({ state: "updating", owedAmount: null, availableAmount: null })),
        ],
      }),
    );
    show(<InvoicesTab />);
    expect(await screen.findByText(/Being updated in ERPNext/)).toBeTruthy();
    expect(requestBalanceReading).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_500));
    expect(requestBalanceReading).toHaveBeenCalledTimes(1);
    listSupplierInvoices.mockResolvedValue(ok({ items: [invoice(1, balance())] }));
    getBalanceReading.mockResolvedValue(ok(reading({ readingAt: "2026-12-23T10:02:00Z" })));
    await act(() => vi.advanceTimersByTimeAsync(60_500));
    expect(await screen.findByText(/500\.00/, { selector: "td:nth-child(6) *" })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(requestBalanceReading).toHaveBeenCalledTimes(1);
  });

  test("an invoice paid in full says nothing about why it cannot be paid", async () => {
    const settled = balance({
      state: "before_books_start",
      owedAmount: "0.00",
      availableAmount: "0.00",
    });
    listSupplierInvoices.mockResolvedValue(
      ok({ items: [invoice(1, settled, { payment: "paid" })] }),
    );
    show(<InvoicesTab />);
    const row = (await screen.findByText("INV-1")).closest("tr") as HTMLElement;
    expect(within(row).getByText("Paid")).toBeTruthy();
    expect(within(row).queryByText(/books started|Nothing is owed/)).toBeNull();
  });

  test("nothing is asked when no invoice is in ERPNext, or for an older server", async () => {
    listSupplierInvoices.mockResolvedValue(
      ok({ items: [invoice(1, balance({ state: "before_books_start" })), invoice(2, undefined)] }),
    );
    show(<InvoicesTab />);
    expect(await screen.findByText("INV-2")).toBeTruthy();
    expect(getBalanceReading).not.toHaveBeenCalled();
  });

  test("the open invoice says what is not known and what the supplier may already have", async () => {
    listSupplierInvoices.mockResolvedValue(
      ok({
        items: [
          invoice(
            1,
            balance({
              state: "refused",
              owedAmount: null,
              availableAmount: null,
              paidNotInErpnextAmount: "75.00",
            }),
          ),
        ],
      }),
    );
    show(<InvoicesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Open invoice INV-1" }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText(/Not known/)).toBeTruthy();
    expect(within(drawer).getByText(/the supplier may already have it/).textContent).toMatch(/75/);
    expect(within(drawer).getByText(/ERPNext did not accept this invoice/)).toBeTruthy();
  });
});

describe("paying", () => {
  test("an invoice that cannot be paid shows why instead of an amount field", async () => {
    listSupplierInvoices.mockResolvedValue(
      ok({
        items: [
          invoice(1, balance({ availableAmount: "300.00" })),
          invoice(2, balance({ availableAmount: "0.00", blockingReturns: [RETURN] })),
        ],
      }),
    );
    const drawer = await openPayment();
    expect(await within(drawer).findByLabelText("Paying now on invoice INV-1")).toBeTruthy();
    expect(within(drawer).getByText(/Can be paid now/).textContent).toMatch(/300/);
    expect(within(drawer).queryByLabelText("Paying now on invoice INV-2")).toBeNull();
    expect(within(drawer).getByText(/counts the returns of/).textContent).toMatch(/2026-12-10/);
    expect((await within(drawer).findByText(/Supplier balance in ERPNext/)).textContent).toMatch(
      /650/,
    );
  });

  test("a refusal for an old balance says why and what next, and never pays by itself", async () => {
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "100");
    createSupplierPayment.mockResolvedValue({
      status: 422,
      error: {
        error: {
          code: "balance_unavailable",
          message: "server words",
          details: { reason: "too_old", lastReadingAt: T0, readingRequested: true },
        },
      },
    });
    getBalanceReading.mockResolvedValue(
      ok(reading({ usable: false, problem: "reading_in_progress", requestedAt: T1 })),
    );
    confirm();
    expect(await screen.findByText(/Nothing was recorded\. A payment needs/)).toBeTruthy();
    expect(await screen.findByText(/A new reading was requested/)).toBeTruthy();
    getBalanceReading.mockResolvedValue(ok(reading({ readingAt: T1 })));
    await act(() => vi.advanceTimersByTimeAsync(5_100));
    expect(await screen.findByText(/New balances arrived from ERPNext/)).toBeTruthy();
    expect(screen.queryByText(/Nothing was recorded\. A payment needs/)).toBeNull();
    expect(createSupplierPayment).toHaveBeenCalledTimes(1);
    createSupplierPayment.mockResolvedValue({ status: 201, data: {} });
    confirm();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const [first, second] = createSupplierPayment.mock.calls;
    expect(second?.[0]).toEqual(first?.[0]);
    expect(second?.[1]).not.toBe(first?.[1]);
  });

  test("a refusal names the invoices and returns in the way", async () => {
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "100");
    createSupplierPayment.mockResolvedValue({
      status: 422,
      error: {
        error: {
          code: "invoice_blocked_by_return",
          details: { invoiceIds: ["inv-1"], returns: [RETURN] },
        },
      },
    });
    confirm();
    expect((await screen.findByText(/^Invoices:/)).textContent).toMatch(/INV-1/);
    expect(screen.getByText(/^Returns not counted yet/).textContent).toMatch(/2026-12-10/);
  });

  test("after an unclear answer the very same payment is sent again, whatever moved since", async () => {
    listSupplierInvoices.mockResolvedValue(
      ok({ items: [invoice(1, balance()), invoice(2, balance())] }),
    );
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "500");
    type("Paying now on invoice INV-2", "100");
    createSupplierPayment.mockResolvedValue({ status: 503 });
    // It was recorded after all: invoice 1 is paid when the list is read again.
    listSupplierInvoices.mockResolvedValue(
      ok({ items: [invoice(1, balance(), { payment: "paid" }), invoice(2, balance())] }),
    );
    confirm();
    expect(await screen.findByText(/No clear answer came back/)).toBeTruthy();
    getBalanceReading.mockResolvedValue(ok(reading({ readingAt: T1 })));
    await act(() => vi.advanceTimersByTimeAsync(60_500));
    await waitFor(() => expect(screen.queryByLabelText("Paying now on invoice INV-1")).toBeNull());
    // Nothing can be edited into a different payment meanwhile.
    expect(screen.getByLabelText("Paying now on invoice INV-2").matches(":disabled")).toBe(true);
    expect(screen.getByText(/Payment amount/).textContent).toMatch(/600/);
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(2));
    const [first, second] = createSupplierPayment.mock.calls;
    expect(second).toEqual(first);
  });

  test("only a conclusive answer frees an unclear payment, not an ended session", async () => {
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "100");
    const answers = [503, 401, 403, 404, 408];
    for (const [i, status] of answers.entries()) {
      createSupplierPayment.mockResolvedValue({ status });
      confirm();
      await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(i + 1));
      expect(await screen.findByText(/may already be recorded/)).toBeTruthy();
      expect(screen.getByLabelText("Paying now on invoice INV-1").matches(":disabled")).toBe(true);
      expect(screen.queryByText(/Nothing was recorded/)).toBeNull();
    }
    createSupplierPayment.mockResolvedValue({
      status: 422,
      error: { error: { code: "over_allocated" } },
    });
    confirm();
    await waitFor(() => expect(screen.queryByText(/may already be recorded/)).toBeNull());
    expect(screen.getByLabelText("Paying now on invoice INV-1").matches(":disabled")).toBe(false);
    const keys = new Set(createSupplierPayment.mock.calls.map((c) => c[1]));
    expect(keys.size).toBe(1);
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(answers.length + 2));
    expect(createSupplierPayment.mock.lastCall?.[1]).not.toBe([...keys][0]);
  });

  test("an unclear payment comes back when the form is opened again, until it is discarded", async () => {
    createSupplierPayment.mockResolvedValue({ status: 503 });
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "100");
    listSupplierPayments.mockClear();
    confirm();
    expect(await screen.findByText(/may already be recorded/)).toBeTruthy();
    await waitFor(() => expect(listSupplierPayments).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Record a payment" }));
    expect(await screen.findByText(/may already be recorded/)).toBeTruthy();
    expect(screen.getByText(/Payment amount/).textContent).toMatch(/100/);
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(2));
    const [first, second] = createSupplierPayment.mock.calls;
    expect(second).toEqual(first);

    fireEvent.click(await screen.findByRole("button", { name: "Discard it" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Record a payment" }));
    await screen.findByRole("dialog");
    expect(screen.queryByText(/may already be recorded/)).toBeNull();
    expect(screen.getByText(/Payment amount/).textContent).toMatch(/0\.00/);
  });

  /** The page is left and opened again while a payment is running, on the same query client. */
  async function remountWhileSending(
    amount: string,
  ): Promise<(answer: { status: number; data?: object }) => void> {
    const client = createQueryClient();
    let answer: (a: { status: number; data?: object }) => void = () => {};
    createSupplierPayment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const first = show(<PaymentsTab />, client);
    await startPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", amount);
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(1));
    first.unmount();
    show(<PaymentsTab />, client);
    fireEvent.click(await screen.findByRole("button", { name: "Record a payment" }));
    await screen.findByRole("dialog");
    return (a) => answer(a);
  }

  test("a form opened again during a send cannot send beside it, and closes when it is recorded", async () => {
    const answer = await remountWhileSending("100");
    await screen.findByLabelText("Paying now on invoice INV-1");
    expect(screen.getByLabelText("Paying now on invoice INV-1").matches(":disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Discard it" })).toBeNull();
    const form = screen.getByRole("dialog").querySelector("form") as HTMLFormElement;
    fireEvent.submit(form);
    expect(createSupplierPayment).toHaveBeenCalledTimes(1);

    await act(async () => answer({ status: 201, data: { paymentId: "pay-1" } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(createSupplierPayment).toHaveBeenCalledTimes(1);
  });

  test("a form opened again during a send shows how that send ended", async () => {
    const answer = await remountWhileSending("100");
    await act(async () => answer({ status: 503 }));
    expect(await screen.findByText(/may already be recorded/)).toBeTruthy();
    createSupplierPayment.mockResolvedValue({ status: 503 });
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(2));
    const [first, second] = createSupplierPayment.mock.calls;
    expect(second).toEqual(first);
  });

  test("a send that never gets an answer becomes unclear and keeps its key", async () => {
    await remountWhileSending("100");
    await act(async () => vi.advanceTimersByTimeAsync(61_000));
    expect(await screen.findByText(/may already be recorded/)).toBeTruthy();
    createSupplierPayment.mockResolvedValue({ status: 425 });
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(2));
    const [first, second] = createSupplierPayment.mock.calls;
    expect(second).toEqual(first);
  });

  test("an answer that arrives after the limit still records the payment and re-reads the list", async () => {
    const answer = await remountWhileSending("100");
    await act(async () => vi.advanceTimersByTimeAsync(61_000));
    expect(await screen.findByText(/may already be recorded/)).toBeTruthy();
    listSupplierPayments.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
    expect(listSupplierPayments).toHaveBeenCalled();
    listSupplierPayments.mockClear();
    await act(async () => answer({ status: 201, data: { paymentId: "pay-1" } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(listSupplierPayments).toHaveBeenCalled());
    expect(createSupplierPayment).toHaveBeenCalledTimes(1);
  });

  test("a refusal that arrived while no form was open says only that the last one was refused", async () => {
    const client = createQueryClient();
    let answer: (a: object) => void = () => {};
    createSupplierPayment.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const first = show(<PaymentsTab />, client);
    await startPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "100");
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(1));
    first.unmount();
    await act(async () => answer({ status: 422, error: { error: { code: "over_allocated" } } }));
    show(<PaymentsTab />, client);
    fireEvent.click(await screen.findByRole("button", { name: "Record a payment" }));
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText(/The last document you sent/)).toBeTruthy();
    expect(within(drawer).queryByText(/outstanding amount/)).toBeNull();
  });

  test("a cash payment that comes back keeps its store after a refusal", async () => {
    createSupplierPayment.mockResolvedValue({ status: 503 });
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    fireEvent.click(screen.getByRole("radio", { name: "Cash from a store" }));
    fireEvent.change(screen.getByRole("combobox", { name: /Store/ }), {
      target: { value: "store-b" },
    });
    type("Paying now on invoice INV-1", "100");
    confirm();
    expect(await screen.findByText(/may already be recorded/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Record a payment" }));
    await screen.findByText(/may already be recorded/);
    createSupplierPayment.mockResolvedValue({
      status: 422,
      error: { error: { code: "over_allocated" } },
    });
    confirm();
    await waitFor(() => expect(screen.queryByText(/may already be recorded/)).toBeNull());
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(3));
    const stores = createSupplierPayment.mock.calls.map(
      (c) => (c[0] as { storeId: string }).storeId,
    );
    expect(stores).toEqual(["store-b", "store-b", "store-b"]);
  });

  test("a yes to leaving credit does not cover credit offered later", async () => {
    const credit = (availableAmount: string) =>
      ok({
        ...NO_CREDIT,
        credits: [{ returnId: "ret-1", businessDate: "2026-12-10", availableAmount }],
      });
    getSupplierBalance.mockResolvedValue(credit("1.00"));
    createSupplierPayment.mockResolvedValue({ status: 422, error: { error: { code: "x" } } });
    await openPayment();
    await screen.findByLabelText(/Use now from the return/);
    type("Paying now on invoice INV-1", "100");
    fireEvent.click(screen.getByRole("checkbox", { name: /Pay without using all/ }));
    getSupplierBalance.mockResolvedValue(credit("400.000000"));
    confirm();
    expect(await screen.findByLabelText(/400\.00 EGP left/)).toBeTruthy();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    confirm();
    expect(createSupplierPayment).toHaveBeenCalledTimes(1);
  });

  test("a refusal for a tenant with nothing in ERPNext asks ERPNext for nothing", async () => {
    listSupplierInvoices.mockResolvedValue(
      ok({ items: [invoice(1, balance({ state: "before_books_start" }))] }),
    );
    createSupplierPayment.mockResolvedValue({
      status: 422,
      error: { error: { code: "over_allocated" } },
    });
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "100");
    confirm();
    expect(await screen.findByText(/above an invoice's outstanding amount/)).toBeTruthy();
    expect(getBalanceReading).not.toHaveBeenCalled();
    expect(requestBalanceReading).not.toHaveBeenCalled();
  });

  test("unused credit is offered, and leaving it takes an explicit yes", async () => {
    getSupplierBalance.mockResolvedValue(
      ok({
        ...NO_CREDIT,
        credits: [{ returnId: "ret-1", businessDate: "2026-12-10", availableAmount: "40.00" }],
      }),
    );
    createSupplierPayment.mockResolvedValue({ status: 422, error: { error: { code: "x" } } });
    await openPayment();
    await screen.findByLabelText("Paying now on invoice INV-1");
    const use = "Use now from the return of 2026-12-10, 40.00 EGP left";
    await screen.findByLabelText(use);
    type("Paying now on invoice INV-1", "100");
    confirm();
    expect(await screen.findByText(/This supplier has unused credit/)).toBeTruthy();
    expect(createSupplierPayment).not.toHaveBeenCalled();
    type(use, "40");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/Payment amount/).textContent).toMatch(/60/);
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(1));
    expect(createSupplierPayment.mock.calls[0]?.[0]).toMatchObject({
      amount: "60.00",
      allocations: [{ invoiceId: "inv-1", amount: "100" }],
      credits: [{ returnId: "ret-1", amount: "40" }],
    });
    type(use, "");
    fireEvent.click(screen.getByRole("checkbox", { name: /Pay without using all/ }));
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Confirm the payment" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(2));
    expect(createSupplierPayment.mock.calls[1]?.[0]).not.toHaveProperty("credits");
  });

  test("an unreadable supplier balance is said, and does not stop the payment", async () => {
    getSupplierBalance.mockResolvedValue({ status: 500 });
    createSupplierPayment.mockResolvedValue({ status: 201, data: {} });
    await openPayment();
    expect(await screen.findByText(/any unused credit is not shown/)).toBeTruthy();
    await screen.findByLabelText("Paying now on invoice INV-1");
    type("Paying now on invoice INV-1", "100");
    confirm();
    await waitFor(() => expect(createSupplierPayment).toHaveBeenCalledTimes(1));
  });
});

describe("send a refused invoice again (RTV-79)", () => {
  test("the open invoice asks first, then sends its handle and says it is pending", async () => {
    const at = (posting: object) => ok({ items: [invoice(1, balance(), { posting })] });
    listSupplierInvoices
      .mockResolvedValueOnce(
        at({ status: "rejected", reason: "closed_period", resendRef: "work-1" }),
      )
      .mockResolvedValue(at({ status: "pending" }));
    repairPosting.mockReset().mockResolvedValue(ok({ outcome: "eligible_again" }));
    show(<InvoicesTab />);
    fireEvent.click(await screen.findByRole("button", { name: "Open invoice INV-1" }));
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(within(drawer).getByRole("button", { name: "Send to ERPNext again" }));
    expect(within(drawer).getByText(/accounting period is closed/)).toBeTruthy();
    expect(repairPosting).not.toHaveBeenCalled();
    fireEvent.click(within(drawer).getByRole("button", { name: "Send again" }));
    expect(await within(drawer).findByText(/Sent again/)).toBeTruthy();
    expect(repairPosting).toHaveBeenCalledTimes(1);
    expect(repairPosting.mock.calls[0]?.[0]).toBe("work-1");
    await waitFor(() =>
      expect(within(drawer).queryByRole("button", { name: "Send to ERPNext again" })).toBeNull(),
    );
    expect(drawer.contains(document.activeElement)).toBe(true);
  });
});
