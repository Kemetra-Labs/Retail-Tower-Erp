/**
 * apps/api/test/erpnext-connector/contract/finance-report-feed.contract.spec.ts
 *
 * RT-1658 (W10 I-1) — structural and instance conformance of the two
 * contract-only financial report contracts:
 *
 *   * `packages/contracts/openapi/console-finance-reports.openapi.yaml`
 *   * `packages/contracts/openapi/erpnext-connector/finance-report-feed.yaml`
 *     (loaded with an explicit `dir`: the production loader is non-recursive)
 *
 * It proves the RT-1658 acceptance criteria that a schema can carry: an
 * unknown filter key, a client `company` and an unknown `kind` are rejected;
 * every money field is a decimal string; every operation carries
 * `legalEntityRef`; the shared Trial Balance row shape is identical on both
 * sides. Load-only: no app boot, no HTTP, no Docker. The runtimes are
 * RT-1659 (Backend-Core) and RT-1661 (Connector).
 */
import "reflect-metadata";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { load as parseYaml } from "js-yaml";

import { loadOpenApiContracts } from "../../../src/openapi/loader";
import { CONTRACTS_DIR, yamlFiles } from "../../_helpers/openapi-routes";

type Node = Record<string, unknown>;

const CONSOLE_ID = "console-finance-reports.openapi";
const FEED_ID = "finance-report-feed";

const CONSOLE_OPS = [
  "consoleListFinanceLegalEntities",
  "consoleCreateFinanceReportRequest",
  "consoleGetFinanceReportRequest",
  "consoleGetFinanceReportSnapshot",
  "consoleDownloadFinanceReportCsv",
  "consoleGetFinancePostingBacklog",
] as const;
const FEED_OPS = ["financeReportPullRequests", "financeReportSubmitResult"] as const;

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const LE = "0190f5a4-1111-7aaa-8bbb-000000000001";
const REQ = "0190f5a4-2222-7aaa-8bbb-000000000002";
const STORE = "0190f5a4-3333-7aaa-8bbb-000000000003";

let consoleDoc: Node;
let feedDoc: Node;

function asNode(value: unknown): Node {
  return (value ?? {}) as Node;
}

function ops(doc: Node): Array<{ path: string; method: string; op: Node }> {
  return Object.entries(asNode(doc.paths)).flatMap(([path, item]) =>
    METHODS.flatMap((method) => {
      const op = asNode(item)[method];
      return op === undefined ? [] : [{ path, method, op: asNode(op) }];
    }),
  );
}

function deref(doc: Node, node: unknown): Node {
  const ref = asNode(node).$ref;
  if (typeof ref !== "string") return asNode(node);
  return ref
    .slice(2)
    .split("/")
    .reduce<Node>((acc, key) => asNode(acc[key]), doc);
}

beforeAll(() => {
  const top = loadOpenApiContracts().find((c) => c.id === CONSOLE_ID);
  const feed = loadOpenApiContracts({
    dir: resolve(CONTRACTS_DIR, "erpnext-connector"),
  }).find((c) => c.id === FEED_ID);
  if (!top || !feed) throw new Error("RT-1658 contracts not found by the production loader");
  consoleDoc = top.document as Node;
  feedDoc = feed.document as Node;
});

// ===========================================================================
// 1. Loadability, operations, global operationId uniqueness
// ===========================================================================
describe("RT-1658 finance report contracts — loadability", () => {
  it("are OpenAPI 3.1 drafts", () => {
    for (const doc of [consoleDoc, feedDoc]) {
      expect(doc.openapi).toBe("3.1.0");
      expect(asNode(doc.info).version).toBe("1.0.0-draft");
    }
  });

  it("declare exactly the planned operations, all contract-only with a runtime note", () => {
    const check = (doc: Node, expected: readonly string[]): void => {
      const all = ops(doc);
      expect(all.map((o) => o.op.operationId).sort()).toEqual([...expected].sort());
      for (const { op } of all) {
        expect(op["x-runtime-status"]).toBe("contract-only");
        expect(String(op["x-runtime-note"])).toMatch(/RT-1659/);
      }
    };
    check(consoleDoc, CONSOLE_OPS);
    check(feedDoc, FEED_OPS);
  });

  it("introduce operationIds that no other contract uses", () => {
    const counts = new Map<string, number>();
    for (const file of yamlFiles(CONTRACTS_DIR)) {
      const doc = asNode(parseYaml(readFileSync(file, "utf8")));
      for (const { op } of ops(doc)) {
        const id = op.operationId;
        if (typeof id === "string") counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    for (const id of [...CONSOLE_OPS, ...FEED_OPS]) expect(counts.get(id)).toBe(1);
  });
});

// ===========================================================================
// 2. Security and non-disclosure
// ===========================================================================
describe("RT-1658 finance report contracts — security", () => {
  it("console operations are cookieAuth only, with the non-disclosing 404 and the console 429", () => {
    for (const { op } of ops(consoleDoc)) {
      expect(op.security).toEqual([{ cookieAuth: [] }]);
      const responses = asNode(op.responses);
      expect(asNode(responses["404"]).$ref).toBe("#/components/responses/NotFound");
      expect(asNode(responses["429"]).$ref).toBe("#/components/responses/TooManyRequests");
      expect(responses["403"] === undefined || asNode(responses["403"]).$ref === "#/components/responses/OriginRejected").toBe(true);
    }
  });

  it("feed operations are connectorBearer only and the result report requires Idempotency-Key", () => {
    for (const { op } of ops(feedDoc)) expect(op.security).toEqual([{ connectorBearer: [] }]);
    const report = ops(feedDoc).find((o) => o.op.operationId === "financeReportSubmitResult")!.op;
    expect(report["x-idempotency"]).toBe("required");
    const key = deref(feedDoc, (report.parameters as unknown[])[1]);
    expect(key).toMatchObject({ name: "Idempotency-Key", in: "header", required: true });
    expect(asNode(key.schema).pattern).toBe("^[\\x21-\\x7E]{16,128}$");
  });

  it("the console create requires Idempotency-Key", () => {
    const create = ops(consoleDoc).find((o) => o.op.operationId === "consoleCreateFinanceReportRequest")!.op;
    expect(create["x-idempotency"]).toBe("required");
    const key = deref(consoleDoc, (create.parameters as unknown[])[0]);
    expect(key).toMatchObject({ name: "Idempotency-Key", in: "header", required: true });
  });
});

// ===========================================================================
// 3. legalEntityRef on every operation (D9)
// ===========================================================================
describe("RT-1658 finance report contracts — legalEntityRef on every operation", () => {
  /** True when every branch of `schema` (following refs, oneOf and arrays) requires `legalEntityRef`. */
  const requiresLe = (doc: Node, schema: unknown, depth = 0): boolean => {
    if (depth > 8) return false;
    const s = deref(doc, schema);
    if (Array.isArray(s.oneOf)) return s.oneOf.every((b) => requiresLe(doc, b, depth + 1));
    if (s.items !== undefined) return requiresLe(doc, s.items, depth + 1);
    if (((s.required as string[]) ?? []).includes("legalEntityRef")) return true;
    // A list wrapper: one required array property whose items require it.
    return Object.entries(asNode(s.properties)).some(
      ([k, v]) => ((s.required as string[]) ?? []).includes(k) && deref(doc, v).type === "array" && requiresLe(doc, v, depth + 1),
    );
  };
  const carries = (doc: Node, op: Node): boolean => {
    const params = ((op.parameters as unknown[]) ?? []).map((p) => deref(doc, p));
    if (params.some((p) => p.name === "legalEntityRef" && p.required === true)) return true;
    const body = asNode(asNode(asNode(op.requestBody).content)["application/json"]).schema;
    const ok = asNode(asNode(asNode(asNode(op.responses)["200"]).content)["application/json"]).schema;
    return (body !== undefined && requiresLe(doc, body)) || (ok !== undefined && requiresLe(doc, ok));
  };

  it("every console and feed operation carries a legal entity in its request or response", () => {
    for (const doc of [consoleDoc, feedDoc]) {
      for (const { op } of ops(doc)) expect([op.operationId, carries(doc, op)]).toEqual([op.operationId, true]);
    }
  });

  it("every console read that takes a ref also requires legalEntityRef as a query parameter", () => {
    for (const { path, op } of ops(consoleDoc)) {
      if (!path.includes("{requestRef}") && !path.endsWith("posting-backlog")) continue;
      const params = ((op.parameters as unknown[]) ?? []).map((p) => deref(consoleDoc, p));
      expect(params.some((p) => p.name === "legalEntityRef" && p.in === "query" && p.required === true)).toBe(true);
    }
  });
});

// ===========================================================================
// 4. Instance validation (Ajv, JSON Schema 2020-12 = the OpenAPI 3.1 dialect)
// ===========================================================================
describe("RT-1658 finance report contracts — instances", () => {
  let createReq: ValidateFunction;
  let snapshotPage: ValidateFunction;
  let requestStatus: ValidateFunction;
  let job: ValidateFunction;
  let result: ValidateFunction;

  beforeAll(() => {
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    addFormats(ajv);
    ajv.addSchema({ ...consoleDoc, $id: "console-finance" });
    ajv.addSchema({ ...feedDoc, $id: "finance-feed" });
    const c = (id: string, schema: string): ValidateFunction =>
      ajv.compile({ $ref: `${id}#/components/schemas/${schema}` });
    createReq = c("console-finance", "CreateFinanceReportRequest");
    snapshotPage = c("console-finance", "FinanceReportSnapshotPage");
    requestStatus = c("console-finance", "FinanceReportRequest");
    job = c("finance-feed", "FinanceReportJob");
    result = c("finance-feed", "FinanceReportResult");
  });

  const tbCreate = {
    kind: "trial_balance",
    legalEntityRef: LE,
    period: { basis: "fiscal_year", fiscalYear: "2026" },
  };
  const row = {
    account: "Cash - RT",
    accountName: "Cash",
    accountNumber: "1110",
    parentAccount: "Current Assets - RT",
    indent: 2,
    isGroup: false,
    openingDebit: "0.00",
    openingCredit: "0.00",
    debit: "1250.50",
    credit: "200.00",
    closingDebit: "1050.50",
    closingCredit: "0.00",
  };
  const totals = {
    openingDebit: "0.00",
    openingCredit: "0.00",
    debit: "1250.50",
    credit: "1250.50",
    closingDebit: "1050.50",
    closingCredit: "1050.50",
  };

  it("accepts a fiscal-year and a date-range trial balance request", () => {
    expect(createReq(tbCreate)).toBe(true);
    expect(
      createReq({
        ...tbCreate,
        period: { basis: "date_range", fromDate: "2026-01-01", toDate: "2026-03-31" },
        filters: { showZeroValues: true },
      }),
    ).toBe(true);
  });

  it("rejects an unknown kind, a client company, an unknown filter key and tenant_id", () => {
    expect(createReq({ ...tbCreate, kind: "profit_and_loss" })).toBe(false);
    expect(createReq({ ...tbCreate, kind: "balance_sheet_v2" })).toBe(false);
    expect(createReq({ ...tbCreate, company: "Kemetra Retail" })).toBe(false);
    expect(createReq({ ...tbCreate, filters: { company: "Kemetra Retail" } })).toBe(false);
    expect(createReq({ ...tbCreate, filters: { periodicity: "Monthly" } })).toBe(false);
    expect(createReq({ ...tbCreate, filters: { cost_center: "Main - RT" } })).toBe(false);
    expect(createReq({ ...tbCreate, tenant_id: LE })).toBe(false);
  });

  it("rejects a request without legalEntityRef or with a free-form one", () => {
    const { legalEntityRef: _drop, ...noLe } = tbCreate;
    expect(createReq(noLe)).toBe(false);
    expect(createReq({ ...tbCreate, legalEntityRef: "Kemetra Retail" })).toBe(false);
  });

  it("keeps storeRef in the schema (refused at runtime with 422 store_not_attributed)", () => {
    expect(createReq({ ...tbCreate, filters: { storeRef: STORE } })).toBe(true);
    const create = ops(consoleDoc).find((o) => o.op.operationId === "consoleCreateFinanceReportRequest")!.op;
    expect(asNode(asNode(create.responses)["422"]).$ref).toBe("#/components/responses/StoreNotAttributed");
  });

  it("validates a request status with a typed failure, and rejects an untyped one", () => {
    const base = {
      requestRef: REQ,
      kind: "trial_balance",
      legalEntityRef: LE,
      period: tbCreate.period,
      filters: {},
      status: "failed",
      failureCode: "connector_offline",
      requestedAt: "2026-12-03T10:00:00Z",
      updatedAt: "2026-12-03T10:05:00Z",
    };
    expect(requestStatus(base)).toBe(true);
    expect(requestStatus({ ...base, status: "completed", failureCode: null })).toBe(true);
    expect(requestStatus({ ...base, failureCode: "timeout" })).toBe(false);
    expect(requestStatus({ ...base, status: "done" })).toBe(false);
  });

  it("validates a snapshot page and rejects float amounts", () => {
    const page = {
      kind: "trial_balance",
      requestRef: REQ,
      legalEntityRef: LE,
      period: { fiscalYear: "2026", fromDate: "2026-01-01", toDate: "2026-12-31" },
      filters: {},
      currency: "EGP",
      freshness: {
        generatedAt: "2026-12-03T10:01:00Z",
        periodState: "open",
        staleAfter: "2026-12-03T10:16:00Z",
        preparedReport: false,
      },
      erpVersion: { erpnext: "16.51.0", frappe: "16.52.0" },
      backlogAtAck: { unpostedSales: 3, heldSales: 0, quarantinedSales: 1, measuredAt: "2026-12-03T10:01:05Z" },
      totals,
      rowCount: 1,
      rows: [row],
      nextPageToken: null,
    };
    expect(snapshotPage(page)).toBe(true);
    expect(snapshotPage({ ...page, rows: [{ ...row, debit: 1250.5 }] })).toBe(false);
    expect(snapshotPage({ ...page, totals: { ...totals, credit: "1,250.50" } })).toBe(false);
  });

  it("validates a pulled job, and refuses a job without the resolved Company or with a cost centre key typo", () => {
    const j = {
      requestRef: REQ,
      kind: "trial_balance",
      legalEntityRef: LE,
      erpnextCompany: "Kemetra Retail",
      period: { basis: "fiscal_year", fiscalYear: "2026" },
      filters: { costCenter: null, showZeroValues: false },
      status: "claimed",
      requestedAt: "2026-12-03T10:00:00Z",
      claimExpiresAt: "2026-12-03T10:10:00Z",
    };
    expect(job(j)).toBe(true);
    const { erpnextCompany: _drop, ...noCompany } = j;
    expect(job(noCompany)).toBe(false);
    expect(job({ ...j, filters: { cost_center: null, showZeroValues: false } })).toBe(false);
  });

  it("validates each result outcome and rejects connector_offline from the Connector", () => {
    const completed = {
      outcome: "completed",
      kind: "trial_balance",
      legalEntityRef: LE,
      period: { fiscalYear: "2026", fromDate: "2026-01-01", toDate: "2026-12-31" },
      currency: "EGP",
      generatedAt: "2026-12-03T10:01:00Z",
      periodState: "closed",
      preparedReport: true,
      erpVersion: { erpnext: "16.51.0", frappe: "16.52.0" },
      totals,
      rows: [row],
    };
    expect(result(completed)).toBe(true);
    expect(result({ ...completed, company: "Kemetra Retail" })).toBe(false);
    expect(result({ ...completed, rows: [{ ...row, closingDebit: "1e3" }] })).toBe(false);
    const failed = { outcome: "failed", legalEntityRef: LE, failureCode: "legal_entity_mismatch", observedAt: "2026-12-03T10:01:00Z" };
    expect(result(failed)).toBe(true);
    expect(result({ ...failed, failureCode: "connector_offline" })).toBe(false);
    expect(result({ outcome: "pending_in_erp", legalEntityRef: LE, observedAt: "2026-12-03T10:01:00Z" })).toBe(true);
    expect(result({ outcome: "queued", legalEntityRef: LE, observedAt: "2026-12-03T10:01:00Z" })).toBe(false);
  });
});

// ===========================================================================
// 5. Money discipline and cross-contract equality
// ===========================================================================
describe("RT-1658 finance report contracts — money and shared shapes", () => {
  const AMOUNT_FIELDS = ["openingDebit", "openingCredit", "debit", "credit", "closingDebit", "closingCredit"];

  it("every money field of both contracts is the decimal-string Amount", () => {
    for (const doc of [consoleDoc, feedDoc]) {
      const schemas = asNode(asNode(doc.components).schemas);
      expect(schemas.Amount).toMatchObject({ type: "string", pattern: "^-?[0-9]{1,18}(\\.[0-9]{1,9})?$" });
      for (const name of ["TrialBalanceRow", "TrialBalanceTotals"]) {
        const props = asNode(asNode(schemas[name]).properties);
        for (const f of AMOUNT_FIELDS) expect(props[f]).toEqual({ $ref: "#/components/schemas/Amount" });
      }
    }
  });

  it("no schema anywhere in either contract declares a number type for money", () => {
    for (const doc of [consoleDoc, feedDoc]) expect(JSON.stringify(doc)).not.toMatch(/"type":"number"/);
  });

  it("the shared schemas are identical in both contracts", () => {
    const c = asNode(asNode(consoleDoc.components).schemas);
    const f = asNode(asNode(feedDoc.components).schemas);
    for (const name of [
      "Amount",
      "CurrencyCode",
      "LegalEntityRef",
      "PeriodState",
      "ErpVersion",
      "ResolvedFiscalPeriod",
      "TrialBalanceRow",
      "TrialBalanceTotals",
    ]) {
      expect([name, f[name]]).toEqual([name, c[name]]);
    }
  });

  it("the Connector failure codes are the Console's minus connector_offline", () => {
    const consoleCodes = asNode(asNode(asNode(consoleDoc.components).schemas).FinanceReportFailureCode).enum as string[];
    const failed = asNode(asNode(asNode(feedDoc.components).schemas).FailedResult);
    const feedCodes = asNode(asNode(failed.properties).failureCode).enum as string[];
    expect([...feedCodes, "connector_offline"].sort()).toEqual([...consoleCodes].sort());
  });
});
