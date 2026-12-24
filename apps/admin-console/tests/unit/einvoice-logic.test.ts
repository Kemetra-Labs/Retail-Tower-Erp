import {
  type InvoiceLine,
  amountsFrom,
  codesToFind,
  readInvoice,
  supplierByTaxNumber,
} from "@/lib/einvoiceLogic";
import type { Supplier } from "@/lib/purchasing-queries";
import { describe, expect, test } from "vitest";
import { eInvoice, eInvoiceLine } from "./einvoice-fixtures";

/** RTV-115 the tax authority's invoice file, read into facts or refused with a reason. */

const read = (file: unknown) => readInvoice(typeof file === "string" ? file : JSON.stringify(file));
const invoiceOf = (file: unknown) => {
  const r = read(file);
  if (!r.ok) throw new Error(r.why);
  return r.invoice;
};
const firstLine = (over: Record<string, unknown>) =>
  invoiceOf(eInvoice({ invoiceLines: [eInvoiceLine(over)] })).lines[0] as InvoiceLine;

describe("readInvoice", () => {
  test("reads the invoice's facts and its lines", () => {
    expect(invoiceOf(eInvoice())).toEqual({
      number: "INV-77",
      issuerName: "Nile Foods",
      taxNumber: "123456789",
      date: "2026-12-20",
      extraDiscount: false,
      itemsDiscount: false,
      otherTax: false,
      lines: [
        {
          number: 1,
          description: "زيت زيتون 1 لتر",
          code: "6221234567890",
          codeType: "GS1",
          unit: "EA",
          quantity: "10",
          cost: "55.5",
        },
      ],
    });
  });

  test("reads the portal's wrapper, the document as text or as an object, and a byte order mark", () => {
    const doc = eInvoice();
    const files = [
      { status: "Valid", document: JSON.stringify(doc) },
      { status: "Submitted", document: doc },
      { documents: [doc] },
      `\uFEFF${JSON.stringify(doc)}`,
      { ...doc, internalID: undefined, internalId: "INV-77" },
    ];
    for (const file of files) expect(invoiceOf(file).number).toBe("INV-77");
  });

  test.each([
    ["plain text", "hello", "notInvoice"],
    ["another JSON file", { a: 1 }, "notInvoice"],
    ["a list", [eInvoice()], "notInvoice"],
    ["an XML document in the wrapper", { document: "<document/>" }, "notInvoice"],
    ["no lines", eInvoice({ invoiceLines: [] }), "notInvoice"],
    ["a damaged line", eInvoice({ invoiceLines: [eInvoiceLine(), null] }), "notInvoice"],
    ["an export invoice", eInvoice({ documentType: "EI" }), "notInvoice"],
    ["two documents", { documents: [eInvoice(), eInvoice()] }, "several"],
    ["a credit note", eInvoice({ documentType: "C" }), "note"],
    ["a debit note", eInvoice({ documentType: "d" }), "note"],
    ["a cancelled invoice", { status: "Cancelled", document: eInvoice() }, "status"],
    ["a rejected invoice", { status: "Rejected", document: eInvoice() }, "status"],
    ["an invalid invoice", { status: "Invalid", document: eInvoice() }, "status"],
    [
      "one line in dollars",
      eInvoice({
        invoiceLines: [eInvoiceLine(), eInvoiceLine({ unitValue: { currencySold: "USD" } })],
      }),
      "currency",
    ],
  ])("refuses %s", (_name, file, why) => {
    expect(read(file)).toEqual({ ok: false, why });
  });

  test("points out what the unit costs leave out, and only that", () => {
    const tax = (taxType: string, amount: number) =>
      invoiceOf(eInvoice({ invoiceLines: [eInvoiceLine({ taxableItems: [{ taxType, amount }] })] }))
        .otherTax;
    expect(tax("T1", 77.7)).toBe(false);
    expect(tax("T4", 5)).toBe(false);
    expect(tax("T2", 0)).toBe(false);
    expect(tax("T2", 8)).toBe(true);
    expect(invoiceOf(eInvoice({ extraDiscountAmount: 3 })).extraDiscount).toBe(true);
    expect(
      invoiceOf(eInvoice({ invoiceLines: [eInvoiceLine({ itemsDiscount: 1 })] })).itemsDiscount,
    ).toBe(true);
  });

  test("the cost is the net total over the quantity, to 6 decimals, half up", () => {
    expect(firstLine({ quantity: 3, netTotal: 100 }).cost).toBe("33.333333");
    expect(firstLine({ quantity: 3, netTotal: 200 }).cost).toBe("66.666667");
    expect(firstLine({ quantity: 0.1, netTotal: 0.3 }).cost).toBe("3");
    expect(firstLine({ quantity: 5, netTotal: 0 }).cost).toBe("0");
    expect(firstLine({ quantity: 1.23456, netTotal: 1.23456 }).quantity).toBe("1.23456");
  });

  test("a number it cannot use is left empty, never guessed", () => {
    for (const quantity of [undefined, "10", -1, 0, 1e14]) {
      expect(firstLine({ quantity })).toMatchObject({ quantity: "", cost: "" });
    }
    expect(firstLine({ netTotal: undefined })).toMatchObject({ quantity: "10", cost: "" });
    expect(invoiceOf(eInvoice({ issuer: { type: "P", id: "", name: "x" } })).taxNumber).toBe("");
  });
});

describe("codesToFind", () => {
  test.each([
    ["GS1", "6221234567890", ["6221234567890"]],
    ["GS1", "06221234567890", ["06221234567890", "6221234567890"]],
    ["GS1", "16221234567897", ["16221234567897"]],
    ["GS1", "0012345678905", ["0012345678905", "012345678905"]],
    ["GS1", "012345678905", ["012345678905", "0012345678905"]],
    ["GS1", "123", []],
    ["GS1", "ABCDEFGH", []],
    ["EGS", "EG-123456789-77", ["EG-123456789-77"]],
    ["EGS", "", []],
    ["", "6221234567890", []],
  ] as const)("%s %s", (codeType, code, codes) => {
    expect(codesToFind({ codeType, code })).toEqual(codes);
  });
});

test("only single pieces fill in the quantity and the cost", () => {
  const line = firstLine({});
  expect(amountsFrom(line)).toEqual({ quantity: "10", unitCost: "55.5" });
  expect(amountsFrom({ ...line, unit: "CT" })).toEqual({ quantity: "", unitCost: "" });
  expect(amountsFrom({ ...line, quantity: "1.23456" })).toEqual({ quantity: "", unitCost: "" });
});

test("a supplier is matched only when exactly one active one has the tax number", () => {
  const s = (supplierId: string, taxRegistrationNumber: string | null, active = true) =>
    ({ supplierId, taxRegistrationNumber, active }) as Supplier;
  expect(supplierByTaxNumber([s("a", "123456789"), s("b", null)], "123456789")?.supplierId).toBe(
    "a",
  );
  expect(supplierByTaxNumber([s("a", "123456789", false)], "123456789")).toBeUndefined();
  expect(
    supplierByTaxNumber([s("a", "123456789"), s("b", "123456789")], "123456789"),
  ).toBeUndefined();
  expect(supplierByTaxNumber([s("a", "")], "")).toBeUndefined();
});
