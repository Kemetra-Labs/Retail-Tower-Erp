import {
  type GoodsLineDraft,
  billableCost,
  buildInvoice,
  buildPayment,
  buildReceipt,
  buildReturn,
  buildSupplier,
  canManagePurchasing,
  canUseStorePurchasing,
  checkAmount,
  checkQuantity,
  classifyWrite,
  defaultDueDate,
  expectedTotal,
  isReturnedInFull,
  normalizeDigits,
  postingNotLive,
  sumDecimals,
  tabsFor,
} from "@/lib/purchasingLogic";
import { describe, expect, test } from "vitest";

/**
 * RT-1693: the purchasing pages' access, field checks and request bodies. The Console never computes
 * a cost or an outstanding amount; it checks what was typed and sends it. A payment's amount is the
 * sum of its allocations, so the two cannot disagree.
 */

const line = (over: Partial<GoodsLineDraft> = {}): GoodsLineDraft => ({
  key: "k1",
  productId: "p1",
  productName: "Mineral water",
  quantity: "12",
  unit: "carton",
  unitCost: "45.50",
  ...over,
});

describe("access", () => {
  test("owner and tenant_admin see all five tabs; a store_manager sees suppliers, receipts and returns", () => {
    expect(tabsFor("owner")).toEqual(["suppliers", "receipts", "invoices", "payments", "returns"]);
    expect(tabsFor("tenant_admin")).toHaveLength(5);
    expect(tabsFor("store_manager")).toEqual(["suppliers", "receipts", "returns"]);
    for (const role of ["store_staff", "cashier", null, undefined]) {
      expect(tabsFor(role)).toEqual([]);
      expect(canUseStorePurchasing(role)).toBe(false);
    }
    expect(canManagePurchasing("store_manager")).toBe(false);
  });

  test("the cost notice shows while any document's posting is not live", () => {
    expect(postingNotLive([{ posting: { status: "posted" } }])).toBe(false);
    expect(
      postingNotLive([{ posting: { status: "posted" } }, { posting: { status: "not_enabled" } }]),
    ).toBe(true);
    expect(postingNotLive([])).toBe(false);
  });
});

describe("field checks", () => {
  test("Arabic-Indic and Persian digits and the Arabic decimal separator are read as ASCII", () => {
    expect(normalizeDigits(" ١٢٣٫٥٠ ")).toBe("123.50");
    expect(normalizeDigits("۴۵")).toBe("45");
  });

  test("amounts: up to six decimals, zero only where allowed", () => {
    expect(checkAmount("", false)).toBe("purchasing.errors.required");
    expect(checkAmount("12.5", true)).toBeUndefined();
    expect(checkAmount("0", false)).toBeUndefined();
    expect(checkAmount("0.00", true)).toBe("purchasing.errors.positive");
    expect(checkAmount("1.1234567", false)).toBe("purchasing.errors.amount");
    expect(checkAmount("-3", false)).toBe("purchasing.errors.amount");
    expect(checkAmount("1e3", false)).toBe("purchasing.errors.amount");
  });

  test("quantities: positive, at most four decimals", () => {
    expect(checkQuantity("2.5")).toBeUndefined();
    expect(checkQuantity("0")).toBe("purchasing.errors.quantity");
    expect(checkQuantity("1.12345")).toBe("purchasing.errors.quantity");
  });

  test("an exact decimal sum, never a float", () => {
    expect(sumDecimals(["0.1", "0.2"])).toBe("0.30");
    expect(sumDecimals(["100", "250.125"])).toBe("350.125");
    expect(sumDecimals([])).toBe("0.00");
  });

  test("the due date is the invoice date plus the supplier's terms", () => {
    expect(defaultDueDate("2026-12-20", 30)).toBe("2027-01-19");
    expect(defaultDueDate("2026-12-20", null)).toBe("2026-12-20");
    expect(defaultDueDate("", 30)).toBe("");
  });
});

describe("suppliers", () => {
  const empty = {
    name: "",
    taxRegistrationNumber: "",
    phone: "",
    defaultPaymentTermsDays: "",
    note: "",
  };

  test("a name is required; a TRN is nine digits; terms are 0 to 365 days", () => {
    const built = buildSupplier({
      ...empty,
      taxRegistrationNumber: "12345",
      defaultPaymentTermsDays: "400",
    });
    expect(built.ok).toBe(false);
    if (built.ok) return;
    expect(built.errors).toEqual({
      name: "purchasing.errors.required",
      taxRegistrationNumber: "purchasing.errors.trn",
      defaultPaymentTermsDays: "purchasing.errors.terms",
    });
  });

  test("an empty optional field is sent as null, so an edit can clear it", () => {
    const built = buildSupplier({
      ...empty,
      name: " Delta Foods ",
      taxRegistrationNumber: "١٢٣٤٥٦٧٨٩",
    });
    expect(built).toEqual({
      ok: true,
      body: {
        name: "Delta Foods",
        taxRegistrationNumber: "123456789",
        phone: null,
        defaultPaymentTermsDays: null,
      },
    });
  });
});

describe("goods receipts", () => {
  test("a receipt needs a supplier, a date and at least one valid line", () => {
    const built = buildReceipt({
      supplierId: "",
      businessDate: "",
      supplierDeliveryNote: "",
      note: "",
      lines: [],
    });
    expect(built.ok).toBe(false);
    expect(built.errors).toEqual({
      supplierId: "purchasing.errors.required",
      businessDate: "purchasing.errors.required",
      lines: "purchasing.errors.noLines",
    });
  });

  test("line errors are keyed by the line", () => {
    const built = buildReceipt({
      supplierId: "s1",
      businessDate: "2026-12-04",
      supplierDeliveryNote: "",
      note: "",
      lines: [line({ key: "a", quantity: "0", unit: " " })],
    });
    expect(built.ok).toBe(false);
    expect(built.lineErrors).toEqual({
      a: {
        quantity: "purchasing.errors.quantity",
        unit: "purchasing.errors.required",
        unitCost: undefined,
      },
    });
  });

  test("the body carries the product ref, quantity, unit and cost; the server computes the totals", () => {
    const built = buildReceipt({
      supplierId: "s1",
      businessDate: "2026-12-04",
      supplierDeliveryNote: " DN-77 ",
      note: "",
      lines: [line()],
    });
    expect(built.body).toEqual({
      supplierId: "s1",
      businessDate: "2026-12-04",
      supplierDeliveryNote: "DN-77",
      lines: [
        { tenantProductRef: "p1", quantity: "12", stockingUnit: "carton", unitCost: "45.50" },
      ],
    });
  });
});

describe("supplier invoices", () => {
  const base = {
    supplierId: "s1",
    supplierInvoiceNumber: "INV-9",
    invoiceDate: "2026-12-04",
    dueDate: "2027-01-03",
    supplierTotal: "546.00",
    receiptIds: ["r1"],
    storeId: "",
    lines: [],
    note: "",
  };

  test("a receipts invoice sends the receipts and never claims VAT", () => {
    const built = buildInvoice({ basis: "receipts", ...base });
    expect(built.body).toEqual({
      basis: "receipts",
      supplierId: "s1",
      supplierInvoiceNumber: "INV-9",
      invoiceDate: "2026-12-04",
      dueDate: "2027-01-03",
      vatApplies: false,
      supplierTotal: "546.00",
      receiptIds: ["r1"],
    });
  });

  test("a direct invoice needs a store and lines; a due date before the invoice date is refused", () => {
    const built = buildInvoice({ basis: "direct", ...base, dueDate: "2026-12-01" });
    expect(built.ok).toBe(false);
    expect(built.errors).toEqual({
      dueDate: "purchasing.errors.dueBeforeInvoice",
      storeId: "purchasing.errors.required",
      lines: "purchasing.errors.noLines",
    });
  });

  test("a receipts invoice with no receipt chosen is refused", () => {
    expect(buildInvoice({ basis: "receipts", ...base, receiptIds: [] }).errors.receiptIds).toBe(
      "purchasing.errors.noReceipts",
    );
  });
});

describe("supplier payments", () => {
  const base = {
    supplierId: "s1",
    businessDate: "2026-12-04",
    method: "bank_transfer" as const,
    storeId: "",
    reference: "",
    note: "",
  };

  test("the amount is the exact sum of the allocations, and empty rows are left out", () => {
    const built = buildPayment({ ...base, allocations: { i1: "300.10", i2: "", i3: "45.9" } });
    expect(built.ok).toBe(true);
    expect(built.body).toEqual({
      supplierId: "s1",
      businessDate: "2026-12-04",
      method: "bank_transfer",
      amount: "346.00",
      allocations: [
        { invoiceId: "i1", amount: "300.10" },
        { invoiceId: "i3", amount: "45.9" },
      ],
    });
  });

  test("cash needs a store; a zero allocation is refused; nothing chosen is refused", () => {
    const cash = buildPayment({ ...base, method: "cash", allocations: { i1: "0" } });
    expect(cash.ok).toBe(false);
    expect(cash.errors.storeId).toBe("purchasing.errors.required");
    expect(cash.allocationErrors).toEqual({ i1: "purchasing.errors.positive" });
    expect(buildPayment({ ...base, allocations: {} }).errors.allocations).toBe(
      "purchasing.errors.noAllocations",
    );
  });

  test("a cash payment carries its store", () => {
    const built = buildPayment({
      ...base,
      method: "cash",
      storeId: "st1",
      allocations: { i1: "10" },
    });
    expect(built.body?.storeId).toBe("st1");
  });
});

describe("returns to a supplier", () => {
  test("a return names the receipt, a reason and the lines with a quantity", () => {
    const built = buildReturn({
      receiptId: "r1",
      businessDate: "2026-12-04",
      reason: "damaged",
      goodsLeft: true,
      note: "",
      quantities: { l1: "2", l2: "" },
    });
    expect(built.body).toEqual({
      receiptId: "r1",
      businessDate: "2026-12-04",
      reason: "damaged",
      goodsLeft: true,
      lines: [{ receiptLineRef: "l1", quantity: "2" }],
    });
  });

  test("no reason or no line is refused", () => {
    const built = buildReturn({
      receiptId: "r1",
      businessDate: "2026-12-04",
      reason: "",
      goodsLeft: false,
      note: "",
      quantities: {},
    });
    expect(built.ok).toBe(false);
    expect(built.errors).toEqual({
      reason: "purchasing.errors.required",
      lines: "purchasing.errors.noLines",
    });
  });
});

describe("write outcomes", () => {
  test("an unclear answer keeps the key so a retry replays; a known code shows its own copy", () => {
    expect(classifyWrite(201, undefined)).toEqual({ kind: "ok" });
    for (const status of [425, 429, 500, 503]) {
      expect(classifyWrite(status, undefined, "req-1")).toEqual({
        kind: "retryable",
        messageKey: "purchasing.errors.retry",
        requestId: "req-1",
      });
    }
    expect(classifyWrite(422, "over_allocated", "req-2")).toEqual({
      kind: "refused",
      messageKey: "purchasing.errors.over_allocated",
      requestId: "req-2",
    });
    expect(classifyWrite(409, "version_conflict")).toMatchObject({
      messageKey: "purchasing.errors.version_conflict",
    });
    expect(classifyWrite(401, undefined)).toMatchObject({
      messageKey: "purchasing.errors.session",
    });
    expect(classifyWrite(422, "something_new")).toMatchObject({
      messageKey: "purchasing.errors.generic",
    });
  });
});

describe("entered total (RT-1759)", () => {
  test("rounds each line half up to 2 decimals, then sums, as the server does; Arabic digits", () => {
    // 0.30 + 3.33 (3.3333325 rounds down) = 3.63, not 3.6333325.
    expect(
      expectedTotal([
        { quantity: "3", unitCost: "0.1" },
        { quantity: "٢٫5", unitCost: "1.333333" },
      ]),
    ).toBe("3.63");
    // Per-line rounding changes the sum: 3 × 0.333333 → 1.00 and 1 × 0.005 → 0.01 (unrounded 1.004999).
    expect(
      expectedTotal([
        { quantity: "3", unitCost: "0.333333" },
        { quantity: "1", unitCost: "0.005" },
      ]),
    ).toBe("1.01");
    expect(expectedTotal([{ quantity: "0.0001", unitCost: "0.000001" }])).toBe("0.00");
    expect(expectedTotal([{ quantity: "1", unitCost: "0" }])).toBe("0.00");
    expect(expectedTotal([])).toBe("0.00");
  });

  test("is unknown while a line is not valid", () => {
    expect(expectedTotal([{ quantity: "", unitCost: "1" }])).toBeNull();
    expect(expectedTotal([{ quantity: "1", unitCost: "1.1234567" }])).toBeNull();
  });
});

describe("RTV-80 what an invoice bills of a receipt", () => {
  const receipt = (status: string, returned: string) => ({
    posting: { status },
    totalCost: "10.50",
    lines: [{ quantity: "2.0000", returnedQuantity: returned, unitCost: "5.250000" }],
  });

  test("takes off what was returned once the receipt went to ERPNext", () => {
    expect(billableCost(receipt("posted", "0.0000"))).toBe("10.50");
    expect(billableCost(receipt("posted", "1.0000"))).toBe("5.25");
    expect(billableCost(receipt("posted", "2.0000"))).toBe("0.00");
    expect(isReturnedInFull(receipt("posted", "2.0000"))).toBe(true);
    expect(isReturnedInFull(receipt("posted", "1.5000"))).toBe(false);
  });

  test("bills in full a receipt recorded while posting was off", () => {
    expect(billableCost(receipt("not_enabled", "1.0000"))).toBe("10.50");
    expect(isReturnedInFull(receipt("not_enabled", "2.0000"))).toBe(false);
  });
});
