/**
 * apps/api/test/erpnext-connector/contract/supplier-balance-feed.contract.spec.ts
 *
 * RTV-42 — structural and instance conformance of `packages/contracts/openapi/erpnext-connector/supplier-balance-feed.yaml`
 * (loaded with an explicit `dir`: the production loader is non-recursive). It proves what a schema can carry: two
 * served connectorBearer operations, one wanted reading at a time, a strict report with exact-decimal non-zero
 * amounts and Retail Tower keys, typed failures, and no tenant id. Load-only: no app boot, no HTTP, no Docker.
 */
import "reflect-metadata";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { load as parseYaml } from "js-yaml";

import { SupplierBalanceReportSchema } from "../../../src/erp-sync/erpnext-supplier-balance/dto/supplier-balance.dto";
import { loadOpenApiContracts } from "../../../src/openapi/loader";
import { CONTRACTS_DIR, yamlFiles } from "../../_helpers/openapi-routes";

type Node = Record<string, unknown>;

const BASE = "/api/connector/v1/erpnext/supplier-balance-requests";
const REF = "0190f5a4-1111-7aaa-8bbb-000000000001";
const SUPPLIER = "0190f5a4-2222-7aaa-8bbb-000000000002";

let doc: Node;
let request: ValidateFunction;
let list: ValidateFunction;
let report: ValidateFunction;
let recorded: ValidateFunction;

const asNode = (value: unknown): Node => (value ?? {}) as Node;
const pull = (): Node => asNode(asNode(asNode(doc.paths)[BASE]).get);
const submit = (): Node => asNode(asNode(asNode(doc.paths)[`${BASE}/{requestRef}/report`]).post);

beforeAll(() => {
  const found = loadOpenApiContracts({ dir: resolve(CONTRACTS_DIR, "erpnext-connector") }).find((c) => c.id === "supplier-balance-feed");
  if (!found) throw new Error("supplier-balance-feed not found by the production loader");
  doc = found.document as Node;
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...doc, $id: "balance-feed" });
  const c = (schema: string): ValidateFunction => ajv.compile({ $ref: `balance-feed#/components/schemas/${schema}` });
  request = c("SupplierBalanceRequest");
  list = c("SupplierBalanceRequestList");
  report = c("SupplierBalanceReport");
  recorded = c("RecordedSupplierBalanceReport");
});

describe("RTV-42 supplier balance feed — operations", () => {
  it("is a 3.1 draft with exactly the pull and the report, both served", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(asNode(doc.info).version).toBe("1.3.0-draft");
    expect(Object.keys(asNode(doc.paths))).toEqual([BASE, `${BASE}/{requestRef}/report`]);
    expect([pull().operationId, submit().operationId]).toEqual(["supplierBalancePullRequests", "supplierBalanceSubmitReport"]);
    for (const op of [pull(), submit()]) {
      expect(op["x-runtime-status"]).toBeUndefined();
      expect(op["x-runtime-note"]).toBeUndefined();
      expect(op.security).toEqual([{ connectorBearer: [] }]);
    }
  });

  it("introduces operationIds that no other contract uses", () => {
    const ids = yamlFiles(CONTRACTS_DIR).flatMap((file) =>
      Object.values(asNode(asNode(parseYaml(readFileSync(file, "utf8"))).paths)).flatMap((item) =>
        Object.values(asNode(item)).map((op) => asNode(op).operationId),
      ),
    );
    for (const id of ["supplierBalancePullRequests", "supplierBalanceSubmitReport"]) {
      expect(ids.filter((other) => other === id)).toEqual([id]);
    }
  });

  it("requires Idempotency-Key on the report and refuses a settled, oversized or foreign one", () => {
    expect(submit()["x-idempotency"]).toBe("required");
    expect(submit().parameters).toEqual([
      { $ref: "#/components/parameters/RequestRef" },
      { $ref: "#/components/parameters/IdempotencyKey" },
    ]);
    const key = asNode(asNode(asNode(doc.components).parameters).IdempotencyKey);
    expect(key).toMatchObject({ name: "Idempotency-Key", in: "header", required: true });
    expect(new RegExp(String(asNode(key.schema).pattern)).test(`supbal-${REF}`)).toBe(true);
    expect(Object.keys(asNode(submit().responses)).sort()).toEqual(["200", "201", "400", "401", "403", "404", "409", "413", "425", "500", "503"]);
  });
});

describe("RTV-42 supplier balance feed — instances", () => {
  const wanted = {
    requestRef: REF,
    requestedAt: "2026-12-23T18:00:00Z",
    expiresAt: "2026-12-23T18:05:00Z",
    currencyCode: "EGP",
    maxRows: 10000,
  };
  const invoice = {
    sourceSystem: "retail-tower",
    externalId: `supplier_invoice:${REF}`,
    documentName: "ACC-PINV-2026-00001",
    outstandingAmount: "99.75",
  };
  const completed = {
    outcome: "completed",
    currencyCode: "EGP",
    readAt: "2026-12-23T18:00:30Z",
    openDocuments: [invoice, { ...invoice, externalId: `supplier_return:${REF}`, outstandingAmount: "-19.95" }],
    cancelledDocuments: [
      { sourceSystem: "retail-tower", externalId: `supplier_invoice:${SUPPLIER}`, documentName: "ACC-PINV-2026-00002" },
    ],
    suppliers: [{ supplierRef: SUPPLIER, ledgerBalance: "129.80" }],
  };
  const withDoc = (change: Node): unknown => ({ ...completed, openDocuments: [{ ...invoice, ...change }] });

  it("offers none or one wanted reading, within the row cap", () => {
    expect(list({ items: [] })).toBe(true);
    expect(list({ items: [wanted] })).toBe(true);
    expect(list({ items: [wanted, wanted] })).toBe(false);
    expect(request({ ...wanted, maxRows: 10001 })).toBe(false);
    expect(request({ ...wanted, tenantId: REF })).toBe(false);
  });

  it("accepts a full and an empty reading", () => {
    expect(report(completed)).toBe(true);
    expect(report({ ...completed, openDocuments: [], cancelledDocuments: [], suppliers: [] })).toBe(true);
  });

  it("refuses a float or zero balance, a foreign key, a missing list and a tenant id", () => {
    expect(report(withDoc({ outstandingAmount: 99.75 }))).toBe(false);
    for (const zero of ["0", "0.00", "-0.000"]) expect([zero, report(withDoc({ outstandingAmount: zero }))]).toEqual([zero, false]);
    expect(report(withDoc({ outstandingAmount: "0.01" }))).toBe(true);
    expect(report(withDoc({ externalId: `goods_receipt:${REF}` }))).toBe(false);
    // Opening payables also carry a Retail Tower key; they belong in the supplier's total, not in the lists.
    expect(report(withDoc({ externalId: `opening_ledger:${REF}#payable:${SUPPLIER}` }))).toBe(false);
    const { cancelledDocuments: _c, ...partial } = completed;
    expect(report(partial)).toBe(false);
    expect(report({ ...completed, tenant_id: REF })).toBe(false);
  });

  it("takes the largest reading a Connector sends", () => {
    const id = (i: number): string => `${i.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
    const openDocuments = Array.from({ length: 10_000 }, (_, i) => ({
      ...invoice,
      externalId: `supplier_invoice:${id(i)}`,
      documentName: `ACC-PINV-${i}`,
    }));
    const openingDocuments = Array.from({ length: 5_000 }, (_, i) => ({
      externalId: `opening_stock:${id(i)}`,
      doctype: "Stock Reconciliation",
      name: `MAT-RECO-${i}`,
      state: "submitted",
    }));
    const largest = { ...completed, openDocuments, cancelledDocuments: [], openingDocuments };
    expect(SupplierBalanceReportSchema.safeParse(largest).success).toBe(true);
  });

  it("refuses a list over its cap with one issue, whatever it holds", () => {
    const over = { ...completed, openDocuments: Array.from({ length: 10_001 }, () => ({})) };
    const parsed = SupplierBalanceReportSchema.safeParse(over);
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => [issue.code, issue.path])).toEqual([
      ["too_big", ["openDocuments"]],
    ]);
  });

  it("types a failure, and leaves an offline Connector to Backend-Core", () => {
    const failed = { outcome: "failed", failureCode: "read_failed", observedAt: "2026-12-23T18:00:30Z" };
    expect(report(failed)).toBe(true);
    expect(report({ ...failed, failureCode: "result_too_large" })).toBe(true);
    expect(report({ ...failed, failureCode: "connector_offline" })).toBe(false);
    expect(report({ ...failed, openDocuments: [] })).toBe(false);
  });

  it("RTV-87: may ask for the books, and takes them whole on either outcome", () => {
    expect(request({ ...wanted, includeBooks: true })).toBe(true);
    const books = { history: "none", fiscalYears: [{ startDate: "2027-01-01", endDate: "2027-12-31" }] };
    const failed = { outcome: "failed", failureCode: "read_failed", observedAt: "2026-12-23T18:00:30Z" };
    for (const base of [completed, failed]) {
      expect(report({ ...base, books })).toBe(true);
      expect(report({ ...base, books: { history: "present", fiscalYears: [] } })).toBe(true);
      expect(report({ ...base, books: { history: "none" } })).toBe(false);
      expect(report({ ...base, books: { ...books, history: "unknown" } })).toBe(false);
      expect(report({ ...base, books: { ...books, fiscalYears: Array(101).fill(books.fiscalYears[0]) } })).toBe(false);
      expect(report({ ...base, books: { ...books, company: "Shop" } })).toBe(false);
    }
  });

  it("RTV-90: may ask for the opening documents, and takes every one of them on either outcome", () => {
    expect(request({ ...wanted, openingSourceSystem: "retail-tower" })).toBe(true);
    const doc = { externalId: `opening_stock:${REF}`, doctype: "Stock Reconciliation", name: "MAT-RECO-1", state: "submitted" };
    const row = (tail: string) => ({ ...doc, externalId: `opening_ledger:${REF}${tail}` });
    const failed = { outcome: "failed", failureCode: "read_failed", observedAt: "2026-12-23T18:00:30Z" };
    for (const base of [{ ...completed, openDocuments: [] }, failed]) {
      const list = (openingDocuments: unknown): [boolean, boolean] => [
        report({ ...base, openingDocuments }),
        SupplierBalanceReportSchema.safeParse({ ...base, openingDocuments }).success,
      ];
      for (const good of [[], [doc], [row("#journal"), row(`#receivable:${SUPPLIER}`), row(`#payable:${SUPPLIER}`)]]) {
        expect(list(good)).toEqual([true, true]);
      }
      const bad = [
        [row("")],
        [row("#journal:1")],
        [{ ...doc, externalId: `supplier_invoice:${REF}` }],
        [{ ...doc, state: "cancelled" }],
        [{ ...doc, doctype: "Customer" }],
        [{ ...doc, party: "Shop" }],
        Array(5001).fill(doc),
        null,
      ];
      for (const wrong of bad) expect(list(wrong)).toEqual([false, false]);
    }
  });

  it("says whether a recorded report became the current reading", () => {
    const answer = { requestRef: REF, outcome: "completed", applied: false, recordedAt: "2026-12-23T18:06:00Z" };
    expect(recorded(answer)).toBe(true);
    const { applied: _a, ...silent } = answer;
    expect(recorded(silent)).toBe(false);
  });
});
