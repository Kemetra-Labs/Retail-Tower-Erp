/**
 * apps/api/test/books-cutover/books-cutover.contract.spec.ts
 *
 * RT-1701 (W10 RT-1684 slice I-a) — structural and instance conformance of
 * the opening balance contracts:
 *
 *   * `packages/contracts/openapi/console-books-cutover.openapi.yaml`
 *     (1.0.0-draft contract only; 1.1.0-draft served by RT-1702 behind the lab tenant allowlist; 1.2.0-draft adds the
 *     books start date, RTV-81)
 *   * the `opening_stock` / `opening_ledger` kinds of
 *     `packages/contracts/openapi/erpnext-connector/posting-feed.yaml`,
 *     reserved in 1.20.0-draft and adopted on `PostingWorkItem` in
 *     1.21.0-draft (RT-1703, W10 RT-1684 slice I-b)
 *
 * Load-only: no app boot, no HTTP, no Docker.
 */
import "reflect-metadata";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { load as parseYaml } from "js-yaml";

import { BOOKS_START_UNMET_CODES } from "../../src/books-cutover/books-start.conditions";
import { OPENING_UNMET_CODES } from "../../src/books-cutover/books-opening.conditions";
import { loadOpenApiContracts } from "../../src/openapi/loader";
import { CONTRACTS_DIR, yamlFiles } from "../_helpers/openapi-routes";

type Node = Record<string, unknown>;

const CONSOLE_ID = "console-books-cutover.openapi";
const FEED_ID = "posting-feed";
const CONSOLE_OPS = [
  "consoleGetBooksCutover",
  "consoleGetOlderPurchases",
  "consoleSubmitBooksCutoverBatch",
  "consoleOfferOpeningPartsAgain",
  "consoleGetBooksStart",
  "consoleSetBooksStart",
] as const;
const RESERVED = [
  "OpeningStockWorkItem",
  "OpeningStockPosting",
  "OpeningStockLine",
  "OpeningQuantity",
  "OpeningLedgerWorkItem",
  "OpeningLedgerPosting",
  "OpeningInvoiceRow",
  "OpeningJournalLine",
  "OpeningAccountantSignOff",
] as const;
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const U1 = "0190f5a4-1111-7aaa-8bbb-000000000001";
const U2 = "0190f5a4-2222-7aaa-8bbb-000000000002";
const U3 = "0190f5a4-3333-7aaa-8bbb-000000000003";
const SHA = "a".repeat(64);

let consoleDoc: Node;
let feedDoc: Node;

const asNode = (value: unknown): Node => (value ?? {}) as Node;

function ops(doc: Node): Array<{ path: string; method: string; op: Node }> {
  return Object.entries(asNode(doc.paths)).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const op = asNode(item)[method];
      return op === undefined ? [] : [{ path, method, op: asNode(op) }];
    }),
  );
}

beforeAll(() => {
  const top = loadOpenApiContracts().find((c) => c.id === CONSOLE_ID);
  const feed = loadOpenApiContracts({ dir: resolve(CONTRACTS_DIR, "erpnext-connector") }).find(
    (c) => c.id === FEED_ID,
  );
  if (!top || !feed) throw new Error("RT-1701 contracts not found by the production loader");
  consoleDoc = top.document as Node;
  feedDoc = feed.document as Node;
});

describe("RT-1701 books cutover console contract — structure", () => {
  it("is an OpenAPI 3.1 draft citing the lab-only owner decision", () => {
    expect(consoleDoc.openapi).toBe("3.1.0");
    const info = asNode(consoleDoc.info);
    expect(info.version).toBe("1.6.0-draft");
    expect(String(info.description)).toContain("RT_BOOKS_CUTOVER_TENANT_ALLOWLIST");
    expect(String(info.description)).toContain("comment 19798");
    expect(String(info.description)).toContain("LAB AND SYNTHETIC TENANTS ONLY");
  });

  it("declares exactly the planned operations, all served since RT-1702 (no contract-only marker)", () => {
    const all = ops(consoleDoc);
    expect(all.map((o) => o.op.operationId).sort()).toEqual([...CONSOLE_OPS].sort());
    for (const { op } of all) {
      expect(op["x-runtime-status"]).toBeUndefined();
      expect(op["x-runtime-note"]).toBeUndefined();
    }
  });

  it("introduces operationIds that no other contract uses", () => {
    const counts = new Map<string, number>();
    for (const file of yamlFiles(CONTRACTS_DIR)) {
      for (const { op } of ops(asNode(parseYaml(readFileSync(file, "utf8"))))) {
        const id = op.operationId;
        if (typeof id === "string") counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    for (const id of CONSOLE_OPS) expect([id, counts.get(id)]).toEqual([id, 1]);
  });

  it("is cookieAuth only, with the non-disclosing 404 and the console 429 on every operation", () => {
    for (const { op } of ops(consoleDoc)) {
      expect(op.security).toEqual([{ cookieAuth: [] }]);
      const responses = asNode(op.responses);
      expect(asNode(responses["404"]).$ref).toBe("#/components/responses/NotFound");
      expect(asNode(responses["429"]).$ref).toBe("#/components/responses/TooManyRequests");
    }
  });

  it("the submit is idempotent, audited and answers 403, 409, 422 and 425", () => {
    const submit = ops(consoleDoc).find((o) => o.op.operationId === "consoleSubmitBooksCutoverBatch")!;
    expect(submit.method).toBe("post");
    expect(submit.op["x-idempotency"]).toBe("required");
    expect(submit.op["x-audit-action"]).toBe("books_cutover.batch_submitted");
    expect(Object.keys(asNode(submit.op.responses))).toEqual(
      expect.arrayContaining(["201", "400", "401", "403", "404", "409", "422", "425", "429", "500"]),
    );
    const responses = asNode(asNode(consoleDoc.components).responses);
    expect(String(asNode(responses.Conflict).description)).toContain("books_cutover_already_posted");
    expect(String(asNode(responses.Unprocessable).description)).toContain("opening_batch_unbalanced");
    expect(String(asNode(responses.Unprocessable).description)).toContain("opening_connector_not_ready");
    expect(String(asNode(responses.WriteForbidden).description)).toContain("owner_required");
    expect(String(asNode(responses.Conflict).description)).toContain("books_start_mismatch");
  });

  it("RTV-81: setting the start date is idempotent, audited and answers 403, 409, 422 and 425", () => {
    const set = ops(consoleDoc).find((o) => o.op.operationId === "consoleSetBooksStart")!;
    expect(set.method).toBe("put");
    expect(set.op["x-idempotency"]).toBe("required");
    expect(set.op["x-audit-action"]).toBe("books_start.recorded");
    expect(Object.keys(asNode(set.op.responses))).toEqual(
      expect.arrayContaining(["200", "400", "401", "403", "404", "409", "422", "425", "429", "500"]),
    );
  });

  it("RTV-81: names exactly the condition codes the runtime reports", () => {
    const code = asNode(asNode(asNode(consoleDoc.components).schemas).BooksStartUnmetCode);
    expect(code.enum).toEqual(BOOKS_START_UNMET_CODES);
  });

  it("RTV-92: names exactly the conditions of the submit, and room for all of them", () => {
    const schemas = asNode(asNode(consoleDoc.components).schemas);
    expect(asNode(schemas.OpeningUnmetCode).enum).toEqual(OPENING_UNMET_CODES);
    for (const name of ["BooksOpeningWait", "OpeningPreconditionDetails"]) {
      expect(asNode(asNode(asNode(schemas[name]).properties).unmet).maxItems).toBe(OPENING_UNMET_CODES.length);
    }
  });

  it("RTV-92: offering the refused parts again is idempotent, audited and has no 422", () => {
    const { method, op } = ops(consoleDoc).find((o) => o.op.operationId === "consoleOfferOpeningPartsAgain")!;
    expect([method, op["x-idempotency"], op["x-audit-action"]]).toEqual(["post", "required", "books_cutover.parts_offered_again"]);
    expect(Object.keys(asNode(op.responses)).sort()).toEqual(["200", "400", "401", "403", "404", "409", "425", "429", "500"]);
  });
});

describe("RT-1701 / RT-1703 posting feed — opening kinds", () => {
  const schemas = (): Node => asNode(asNode(feedDoc.components).schemas);
  const ADOPTED_BODIES: Record<string, [string, string]> = {
    opening_stock: ["openingStock", "OpeningStockPosting"],
    opening_ledger: ["openingLedger", "OpeningLedgerPosting"],
  };

  it("bumps the feed (now 1.28.0-draft, RTV-127) with the RT-1701 and RT-1703 notes and the Connector-first order", () => {
    const info = asNode(feedDoc.info);
    expect(info.version).toBe("1.29.0-draft");
    const text = String(info.description);
    expect(text).toContain("RT-1701 (1.20.0-draft");
    expect(text).toContain("RT-1703 (1.21.0-draft");
    expect(text).toContain("Backend-Core still MUST NOT emit them");
    expect(text).toContain("temporary_opening_not_zero");
    expect(text).toContain("CORRECTIONS TO THE RT-1701 NOTE");
  });

  it("RT-1703 adopts both kinds on PostingWorkItem, one optional body each; only the bodies are referenced", () => {
    for (const name of RESERVED) expect([name, schemas()[name] !== undefined]).toEqual([name, true]);
    const item = asNode(schemas().PostingWorkItem);
    const props = asNode(item.properties);
    for (const [kind, [body, schema]] of Object.entries(ADOPTED_BODIES)) {
      expect(asNode(props.kind).enum).toContain(kind);
      expect(asNode(props[body]).$ref).toBe(`#/components/schemas/${schema}`);
      expect(item.required).not.toContain(body);
    }
    const outside = JSON.stringify([
      feedDoc.paths,
      ...Object.entries(schemas())
        .filter(([name]) => !(RESERVED as readonly string[]).includes(name))
        .map(([, s]) => s),
    ]);
    const referenced = new Set(Object.values(ADOPTED_BODIES).map(([, schema]) => schema));
    for (const name of RESERVED) {
      expect([name, outside.includes(`/schemas/${name}"`)]).toEqual([name, referenced.has(name)]);
    }
  });
});

describe("RT-1701 instances", () => {
  let submit: ValidateFunction;
  let read: ValidateFunction;
  let stockItem: ValidateFunction;
  let ledgerItem: ValidateFunction;
  let journalLine: ValidateFunction;
  let postingItem: ValidateFunction;

  beforeAll(() => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...consoleDoc, $id: "books-cutover" });
    ajv.addSchema({ ...feedDoc, $id: "posting-feed" });
    const c = (id: string, schema: string): ValidateFunction =>
      ajv.compile({ $ref: `${id}#/components/schemas/${schema}` });
    submit = c("books-cutover", "SubmitBooksCutoverBatchRequest");
    read = c("books-cutover", "BooksCutover");
    stockItem = c("posting-feed", "OpeningStockWorkItem");
    ledgerItem = c("posting-feed", "OpeningLedgerWorkItem");
    journalLine = c("posting-feed", "OpeningJournalLine");
    postingItem = c("posting-feed", "PostingWorkItem");
  });

  const batch = {
    expectedBatchId: null,
    cutoverDate: "2027-01-01",
    currencyCode: "EGP",
    stock: [
      {
        storeId: U1,
        lines: [{ productId: U2, quantity: "10", unit: "Nos", unitCost: "12.50", zeroCostConfirmed: false }],
      },
    ],
    receivables: [
      { partyId: U3, legacyInvoiceNumber: "INV-9", postingDate: "2026-12-10", dueDate: "2027-01-10", outstandingAmount: "100.00" },
    ],
    payables: [],
    journalLines: [{ accountRef: "Capital Stock - RT", debit: "0", credit: "225.00" }],
    accountant: { name: "A. Accountant", signedOn: "2026-12-31", fileSha256: SHA },
  };

  it("accepts a well-formed batch and rejects unknown keys, float money and both-sided journal lines", () => {
    expect(submit(batch)).toBe(true);
    expect(submit({ ...batch, tenantId: U1 })).toBe(false);
    expect(submit({ ...batch, journalLines: [{ accountRef: "Cash - RT", debit: 225, credit: "0" }] })).toBe(false);
    expect(submit({ ...batch, journalLines: [{ accountRef: "Cash - RT", debit: "1", credit: "1" }] })).toBe(false);
    expect(submit({ ...batch, journalLines: [{ accountRef: "Cash - RT", debit: "0", credit: "0" }] })).toBe(false);
    expect(submit({ ...batch, accountant: { ...batch.accountant, fileSha256: "x" } })).toBe(false);
  });

  it("the read carries the per-store status and the pre-cutover sales count", () => {
    const value = {
      tenantId: U1,
      status: "posting",
      cutoverDate: "2027-01-01",
      latestBatchId: U2,
      submittedAt: "2027-01-01T08:00:00Z",
      submittedByUserId: U3,
      failureCode: null,
      preCutoverSalesCount: 4,
      stores: [{ storeId: U1, status: "waiting", heldSalesCount: 2, failureCode: null }],
      recovery: null,
      wait: null,
    };
    expect(read(value)).toBe(true);
    const wait = {
      startDate: "2027-01-01",
      since: "2026-12-20T08:00:00Z",
      waiting: true,
      waitingCount: 7,
      closedCount: 2,
      returnsOfOlderSalesCount: 1,
      unmet: ["start_day_not_begun"],
      transfersOnTheWay: [
        { transferId: U1, sourceStoreId: U2, destinationStoreId: U3, dispatchedAt: "2026-12-31T08:00:00Z", lines: [{ productId: U1, unit: "kg", quantity: "2.5" }] },
      ],
      documentsBeforeStartCount: 1,
      documentsBeforeStart: [{ doctype: "Sales Invoice", name: "SINV-1", kind: "sale_post", storeId: U1 }],
    };
    expect(read({ ...value, wait })).toBe(true);
    expect(read({ ...value, wait: { ...wait, unmet: ["maybe"] } })).toBe(false);
    expect(read({ ...value, wait: undefined })).toBe(false);
    expect(read({ ...value, status: "done" })).toBe(false);
    const recovery = {
      blockedBy: "documents_unsettled",
      lookedAt: "2027-01-01T08:00:00Z",
      lastChangedAt: "2027-01-01T07:55:00Z",
      keptPartCount: 1,
      gonePartCount: 0,
      documentCount: 1,
      documents: [{ doctype: "Stock Reconciliation", name: "MAT-RECO-1", state: "draft", storeId: U1, workItemRef: U2 }],
      failedPartCount: 1,
      failedParts: [{ workItemRef: U2, kind: "opening_stock", storeId: U1, failureCode: "uom_mismatch" }],
    };
    expect(read({ ...value, status: "failed", recovery })).toBe(true);
    expect(read({ ...value, recovery: { ...recovery, blockedBy: null, documents: [{ ...recovery.documents[0], workItemRef: null }] } })).toBe(true);
    expect(read({ ...value, recovery: { ...recovery, blockedBy: "maybe" } })).toBe(false);
  });

  it("the opening work items carry their provenance key and exact-decimal money, flat and on PostingWorkItem", () => {
    const stock = {
      workItemRef: U1,
      kind: "opening_stock",
      sourceSystem: "retail-tower",
      externalId: `opening_stock:${U2}`,
      payloadHash: SHA,
      businessDate: "2027-01-01",
      openingStock: {
        batchRef: U3,
        partRef: U2,
        partIndex: 1,
        partCount: 1,
        storeId: U1,
        warehouseRef: { doctype: "Warehouse", name: "Stores - RT" },
        currencyCode: "EGP",
        lines: [
          { lineRef: U1, erpnextItemRef: { doctype: "Item", name: "ITEM-1" }, quantity: "10", unit: "Nos", valuationRate: "12.50" },
        ],
      },
      itemCursor: "c1",
    };
    expect(stockItem(stock)).toBe(true);
    expect(stockItem({ ...stock, externalId: `opening_ledger:${U2}` })).toBe(false);
    expect(postingItem(stock)).toBe(true);
    expect(postingItem({ ...stock, externalId: `opening_ledger:${U2}` })).toBe(false);
    expect(postingItem({ ...stock, openingStock: { ...stock.openingStock, requireEmptyBooks: true } })).toBe(true);
    expect(postingItem({ ...stock, openingStock: { ...stock.openingStock, requireEmptyBooks: false } })).toBe(false);

    const ledger = {
      workItemRef: U2,
      kind: "opening_ledger",
      sourceSystem: "retail-tower",
      externalId: `opening_ledger:${U3}`,
      payloadHash: SHA,
      businessDate: "2027-01-01",
      openingLedger: {
        batchRef: U3,
        currencyCode: "EGP",
        stockParts: [`opening_stock:${U2}`],
        receivables: [
          { rowRef: U1, partyRef: U2, partyName: "Customer", legacyInvoiceNumber: "INV-9", postingDate: "2026-12-10", dueDate: "2027-01-10", outstandingAmount: "100.00" },
        ],
        payables: [],
        journalLines: [{ lineRef: U3, accountRef: "Capital Stock - RT", debit: "0", credit: "225.00" }],
        accountant: { name: "A. Accountant", signedOn: "2026-12-31", fileSha256: SHA },
      },
      itemCursor: "c2",
    };
    expect(ledgerItem(ledger)).toBe(true);
    expect(ledgerItem({ ...ledger, kind: "opening_stock" })).toBe(false);
    expect(postingItem(ledger)).toBe(true);
    expect(postingItem({ ...ledger, openingLedger: { ...ledger.openingLedger, requireEmptyBooks: true } })).toBe(true);
    expect(postingItem({ ...ledger, openingStock: stock.openingStock })).toBe(false);
    expect(postingItem({ ...ledger, kind: "opening_stock" })).toBe(false);
    expect(journalLine({ lineRef: U1, accountRef: "Cash - RT", debit: "5.00", credit: "5.00" })).toBe(false);
  });
});
