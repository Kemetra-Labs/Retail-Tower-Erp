import { readText } from "@/lib/read-file";
import { afterEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1704: the pure helpers behind the books cutover page — the CSV reader,
 * the per-row checks that mirror `console-books-cutover.openapi.yaml`
 * 1.1.0-draft, the exact balance, the roles and the classifiers of the
 * server's answers.
 */
import {
  booksCutoverViewFor,
  canSubmit,
  classifyRead,
  classifySubmit,
  keepsKey,
  sha256Hex,
} from "@/books-cutover/booksCutoverLogic";
import {
  batchTotals,
  confirmZeroCosts,
  isIsoDate,
  parseCsv,
  parseInvoices,
  parseJournal,
  parseStock,
} from "@/books-cutover/cutoverCsv";

const STORE = "0190f000-0000-7000-8000-0000000000b1";
const PRODUCT = "0190f000-0000-7000-8000-0000000000e1";
const PRODUCT_2 = "0190f000-0000-7000-8000-0000000000e2";
const PARTY = "0190f000-0000-7000-8000-0000000000f1";

describe("parseCsv", () => {
  test("quoted fields, doubled quotes, CRLF, a BOM and blank lines", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n\r\n1,2\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"'],
      ["1", "2"],
    ]);
  });
});

describe("isIsoDate", () => {
  test.each([
    ["2026-05-01", true],
    ["2026-02-30", false],
    ["0000-01-01", false],
    ["01/05/2026", false],
  ])("%s → %s", (value, ok) => expect(isIsoDate(value)).toBe(ok));
});

describe("opening stock", () => {
  test("rows group per store; zero-cost lines are counted for the owner's confirmation", () => {
    const csv = [
      "Store_ID,product_id,quantity,unit,unit_cost",
      `${STORE},${PRODUCT},4,Nos,25`,
      `${STORE.toUpperCase()},${PRODUCT_2},1.5,Kg,0`,
    ].join("\n");
    const parsed = parseStock(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.zeroCostLines).toBe(1);
    expect(parsed.rows).toEqual([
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
            quantity: "1.5",
            unit: "Kg",
            unitCost: "0",
            zeroCostConfirmed: false,
          },
        ],
      },
    ]);
    expect(confirmZeroCosts(parsed.rows)[0]?.lines.map((l) => l.zeroCostConfirmed)).toEqual([
      false,
      true,
    ]);
  });

  test("every bad cell is named by line and column; a duplicate product is refused", () => {
    const csv = [
      "store_id,product_id,quantity,unit,unit_cost",
      `nope,${PRODUCT},0,,-1`,
      `${STORE},${PRODUCT},1,Nos,1.12345`,
      `${STORE},${PRODUCT},2,Nos,1`,
      `${STORE},${PRODUCT},3,Nos,1`,
    ].join("\n");
    const { errors, rows } = parseStock(csv);
    expect(errors).toEqual([
      { line: 2, column: "store_id", key: "booksCutover.csv.badId" },
      { line: 2, column: "quantity", key: "booksCutover.csv.badQuantity" },
      { line: 2, column: "unit", key: "booksCutover.csv.badUnit" },
      { line: 2, column: "unit_cost", key: "booksCutover.csv.badAmount" },
      { line: 3, column: "unit_cost", key: "booksCutover.csv.badAmount" },
      { line: 5, column: "product_id", key: "booksCutover.csv.duplicateProduct" },
    ]);
    expect(rows[0]?.lines).toHaveLength(1);
  });

  test("a column repeated in the header is refused, whatever its case", () => {
    expect(parseJournal("account,debit,DEBIT,credit\nCash,100,1,").errors).toEqual([
      { line: 1, column: "debit", key: "booksCutover.csv.duplicateColumn" },
    ]);
  });

  test("errors name the physical line, past blank lines and multi-line fields", () => {
    const csv = [
      "store_id,product_id,quantity,unit,unit_cost",
      "",
      `${STORE},${PRODUCT},1,"Nos`,
      `x",1`,
      `${STORE},${PRODUCT_2},0,Nos,1`,
    ].join("\n");
    expect(parseStock(csv).errors).toEqual([
      { line: 5, column: "quantity", key: "booksCutover.csv.badQuantity" },
    ]);
  });

  test("a missing column and an empty file are named", () => {
    expect(parseStock("store_id,product_id,quantity,unit\nx").errors).toEqual([
      { line: 1, column: "unit_cost", key: "booksCutover.csv.missingColumn" },
    ]);
    expect(parseStock("").errors).toEqual([{ line: 1, key: "booksCutover.csv.empty" }]);
    expect(parseStock("store_id,product_id,quantity,unit,unit_cost\n").errors).toEqual([
      { line: 2, key: "booksCutover.csv.empty" },
    ]);
  });
});

const upTo = (cutoverDate: string) => ({ cutoverDate, beforeIt: false });

describe("receivables and payables", () => {
  const header = "party_id,invoice_number,posting_date,due_date,outstanding_amount";

  test("a clean invoice becomes the contract's row", () => {
    const parsed = parseInvoices(
      `${header}\n${PARTY},INV-1,2026-04-01,2026-06-01,150.50`,
      upTo("2026-05-01"),
    );
    expect(parsed).toEqual({
      errors: [],
      rows: [
        {
          partyId: PARTY,
          legacyInvoiceNumber: "INV-1",
          postingDate: "2026-04-01",
          dueDate: "2026-06-01",
          outstandingAmount: "150.50",
        },
      ],
    });
  });

  test("an invoice after the cutover date, a bad date and a zero amount are refused", () => {
    const csv = `${header}\n${PARTY},INV-2,2026-05-02,2026-13-01,0`;
    expect(parseInvoices(csv, upTo("2026-05-01")).errors).toEqual([
      { line: 2, column: "posting_date", key: "booksCutover.csv.afterCutover" },
      { line: 2, column: "due_date", key: "booksCutover.csv.badDate" },
      { line: 2, column: "outstanding_amount", key: "booksCutover.csv.badPositive" },
    ]);
  });
});

describe("opening Trial Balance", () => {
  test("a blank side reads as zero; exactly one side must be above zero", () => {
    const parsed = parseJournal(
      "account,debit,credit\nCash,100,\nCapital,,100\nBoth,1,1\nNone,0,0",
    );
    expect(parsed.rows).toEqual([
      { accountRef: "Cash", debit: "100", credit: "0" },
      { accountRef: "Capital", debit: "0", credit: "100" },
    ]);
    expect(parsed.errors).toEqual([
      { line: 4, column: "debit", key: "booksCutover.csv.oneSide" },
      { line: 5, column: "debit", key: "booksCutover.csv.oneSide" },
    ]);
  });
});

describe("batchTotals", () => {
  test("stock + receivables − payables + debits − credits, exactly", () => {
    const stock = parseStock(
      `store_id,product_id,quantity,unit,unit_cost\n${STORE},${PRODUCT},0.333333,Kg,3`,
    ).rows;
    const invoice = {
      partyId: PARTY,
      legacyInvoiceNumber: "A",
      postingDate: "2026-04-01",
      dueDate: "2026-04-01",
      outstandingAmount: "50",
    };
    const ar = [invoice];
    const ap = [{ ...invoice, outstandingAmount: "20.0001" }];
    const totals = batchTotals(stock, ar, ap, [
      { accountRef: "Capital", debit: "0", credit: "30.9989" },
    ]);
    expect(totals).toEqual({
      stock: "1.0000",
      receivables: "50.0000",
      payables: "20.0001",
      journal: "-30.9989",
      unbilled: "0.0000",
      difference: "0.0010",
      balanced: false,
    });
    // 0.999999 is booked as 1.00 (RTV-91): 1.00 + 50 − 20.0001 − 30.9989 = 0.001.
  });

  test("a balanced batch", () => {
    const totals = batchTotals(
      [],
      [],
      [],
      [
        { accountRef: "Cash", debit: "100", credit: "0" },
        { accountRef: "Capital", debit: "0", credit: "100" },
      ],
    );
    expect(totals.balanced).toBe(true);
    expect(totals.difference).toBe("0.0000");
  });

  // RTV-91: ERPNext books each stock line at 2 decimals, half to even, and the server adds up the same.
  test.each([
    [["0.335,1"], "0.3400"],
    [["0.345,1"], "0.3400"],
    [["0.335,1", "0.335,1"], "0.6800"],
    [["0.345001,1"], "0.3500"],
    [["0.004,1"], "0.0000"],
  ])("stock lines %j are worth %s", (lines, worth) => {
    const rows = lines.map((l, i) => {
      const [quantity, cost] = l.split(",");
      return `${STORE},${i === 0 ? PRODUCT : PRODUCT_2},${quantity},Kg,${cost}`;
    });
    const parsed = parseStock(`store_id,product_id,quantity,unit,unit_cost\n${rows.join("\n")}`);
    expect(batchTotals(parsed.rows, [], [], []).stock).toBe(worth);
  });

  test("a difference in the fourth place still shows", () => {
    const totals = batchTotals([], [], [], [{ accountRef: "Cash", debit: "0.0001", credit: "0" }]);
    expect(totals).toMatchObject({ difference: "0.0001", balanced: false });
  });
});

describe("roles", () => {
  test.each([
    ["owner", "manage"],
    ["tenant_admin", "view"],
    ["store_manager", undefined],
    [null, undefined],
  ])("%s → %s", (role, view) => expect(booksCutoverViewFor(role)).toBe(view));
});

const cutover = (status: string) => ({
  tenantId: STORE,
  status,
  cutoverDate: null,
  latestBatchId: null,
  submittedAt: null,
  submittedByUserId: null,
  failureCode: null,
  preCutoverSalesCount: 0,
  stores: [],
});

describe("classifiers", () => {
  test("read: 404 is unavailable, a bad 200 is an error", () => {
    expect(classifyRead({ status: 404 })).toEqual({ kind: "unavailable" });
    expect(classifyRead({ status: 200, data: {} })).toEqual({
      kind: "error",
      status: 0,
      requestId: undefined,
    });
    expect(classifyRead({ status: 200, data: cutover("not_started") }).kind).toBe("ok");
  });

  test("a batch may be sent when none exists or the latest failed", () => {
    expect(
      ["not_started", "submitted", "posting", "posted", "failed"].filter((s) =>
        canSubmit(cutover(s) as never),
      ),
    ).toEqual(["not_started", "failed"]);
  });

  test.each([
    [{ status: 201, data: cutover("submitted") }, "saved"],
    [{ status: 409, error: { error: { code: "books_cutover_changed_concurrently" } } }, "changed"],
    [{ status: 409, error: { error: { code: "books_cutover_already_posted" } } }, "alreadyPosted"],
    [{ status: 422, error: { error: { code: "opening_connector_not_ready" } } }, "unprocessable"],
    [{ status: 403, error: { error: { code: "owner_required" } } }, "ownerRequired"],
    [{ status: 403, error: { error: { code: "origin_rejected" } } }, "forbidden"],
    [{ status: 400, error: { error: { code: "validation_error" } } }, "rejected"],
    [{ status: 425 }, "inProgress"],
    [{ status: 429, retryAfter: 5 }, "rateLimited"],
    [{ status: 503 }, "failed"],
  ])("submit %o → %s", (res, kind) => expect(classifySubmit(res).kind).toBe(kind));

  test("422 codes map to their own message", () => {
    expect(
      classifySubmit({ status: 422, error: { error: { code: "opening_batch_unbalanced" } } }),
    ).toEqual({
      kind: "unprocessable",
      key: "booksCutover.submit.unbalanced",
      requestId: undefined,
    });
  });

  test("only an unknown outcome keeps the key", () => {
    expect(keepsKey({ kind: "failed" })).toBe(true);
    expect(keepsKey({ kind: "inProgress" })).toBe(true);
    expect(keepsKey({ kind: "rateLimited" })).toBe(true);
    expect(keepsKey({ kind: "changed" })).toBe(false);
  });
});

describe("a file that cannot be read", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("rejects with an Error even when the reader reports none", async () => {
    vi.stubGlobal(
      "FileReader",
      class {
        error = null;
        onerror: (() => void) | null = null;
        readAsText(): void {
          this.onerror?.();
        }
      },
    );
    await expect(readText(new Blob(["x"]))).rejects.toThrow("file read failed");
  });
});

describe("sha256Hex", () => {
  test("the signed file's digest as 64 lower-case hex characters", async () => {
    expect(await sha256Hex(new Blob(["abc"]))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("the Trial Balance's size (RTV-91)", () => {
  const journal = (lines: string[]) =>
    parseJournal(["account,debit,credit", ...lines].join("\n")).errors.map((e) => e.key);
  const pairs = (n: number) => Array.from({ length: n }, (_, i) => [`D${i},1,`, `C${i},,1`]).flat();

  test("100 rows when it balances by itself, else 99", () => {
    expect(journal(pairs(50))).toEqual([]);
    expect(journal([...pairs(49), "Extra,5,"])).toEqual([]);
    expect(journal([...pairs(49), "Extra,5,", "More,5,"])).toEqual([
      "booksCutover.csv.tooManyJournalRows",
    ]);
    expect(journal([...pairs(50), "Extra,5,"])).toEqual(["booksCutover.csv.tooManyJournalRows"]);
  });
});

test("with a books start date an invoice of the start day itself is named; without one it may be (RTV-92)", () => {
  const read = (posting: string, beforeIt: boolean) =>
    parseInvoices(
      `party_id,invoice_number,posting_date,due_date,outstanding_amount\n${PARTY},A,${posting},2026-06-01,5`,
      { cutoverDate: "2026-05-01", beforeIt },
    ).errors;
  const named = [{ line: 2, column: "posting_date", key: "booksCutover.csv.fromStart" }];
  expect(read("2026-05-01", true)).toEqual(named);
  expect(read("2026-05-02", true)).toEqual(named);
  expect(read("2026-04-30", true)).toEqual([]);
  expect(read("2026-05-01", false)).toEqual([]);
});

test("an invoice due before it was issued is named (RTV-90)", () => {
  const file = (due: string) =>
    parseInvoices(
      `party_id,invoice_number,posting_date,due_date,outstanding_amount\n${PARTY},A,2026-04-02,${due},5`,
      upTo("2026-05-01"),
    ).errors;
  expect(file("2026-04-02")).toEqual([]);
  expect(file("2026-04-01")).toEqual([
    { line: 2, column: "due_date", key: "booksCutover.csv.dueBeforePosting" },
  ]);
});
