/**
 * RT-1837 — the per-cashier exception summary contract (`console-cashier-exceptions.openapi.yaml` 1.0.0-draft).
 * `[GATED: contract]`, owner-delegated decisions on RT-1837 (sample floor 30, store median, no ranking, no AI).
 *
 * Structural / load-only, plus AJV fixtures against the contract schemas. No app boot and no HTTP. What this pins:
 *
 *   1. One GET operation at `/api/v1/cashier-exceptions/summary` with its audit action; no write; no collision.
 *   2. Auth exactly as `consoleGetSalesSummary`: `cookieAuth` only, 404 never 403, no tenant id from the request.
 *   3. The 92-day range, the page size, the cursor binding.
 *   4. No names and no ranking: user ids only, the wording that anomalies are not proof of misconduct.
 *   5. Rates with numerator, denominator, nullable rate and state; the sample floor; completeness and gaps.
 *   6. AJV fixtures: valid payloads pass, each invalid one fails.
 */
import "reflect-metadata";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import {
  allContracts,
  contractDocument,
  contractReader,
  operationIdsExcept,
  type ContractReader,
  type OpenApiDocument,
} from "../_helpers/openapi-contract";

const CONTRACT_ID = "console-cashier-exceptions.openapi";
const SUMMARY_ID = "console-sales-summary.openapi";
const PATH = "/api/v1/cashier-exceptions/summary";
const OPERATION_ID = "consoleGetCashierExceptionSummary";
const RATE_NAMES = ["voids", "returnsProcessed", "discountedSales", "managerApprovals", "forcedCloses", "closesWithVariance"];

let doc: OpenApiDocument;
let api: ContractReader;
let summary: ContractReader;
let otherOperationIds: Set<string>;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);

beforeAll(() => {
  const contracts = allContracts();
  doc = contractDocument(contracts, CONTRACT_ID);
  api = contractReader(doc);
  summary = contractReader(contractDocument(contracts, SUMMARY_ID));
  otherOperationIds = operationIdsExcept(contracts, CONTRACT_ID);
  ajv.addSchema(doc as object, CONTRACT_ID);
});

function validator(name: string): ValidateFunction {
  const v = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/${name}`);
  if (!v) throw new Error(`ajv cannot resolve ${name}`);
  return v;
}

const flat = (v: unknown): string => String(v ?? "").replace(/\s+/g, " ");
const STORE = "0a000000-0000-7000-8000-000000183702";
const OPERATOR = "0a000000-0000-7000-8000-000000183703";

const okRate = { numerator: 2, denominator: 40, rate: "0.0500", state: "ok" };
const lowRate = { numerator: 1, denominator: 10, rate: null, state: "insufficient_sample" };
const RATES = Object.fromEntries(RATE_NAMES.map((n) => [n, okRate]));
const OPERATOR_ROW = {
  storeRef: STORE,
  operatorUserRef: OPERATOR,
  receivedSales: 40,
  voids: 2,
  returnsProcessed: 2,
  discountedSales: 2,
  manualDiscountLines: 3,
  managerApprovals: 2,
  forcedCloses: 2,
  shiftsClosed: 40,
  countedCloses: 40,
  closesWithVariance: 2,
  absVarianceByCurrency: [{ currencyCode: "EGP", closes: 40, closesWithVariance: 2, absVariance: "17.5000" }],
  sampleState: "ok",
  rates: RATES,
};
const MEDIANS = Object.fromEntries(RATE_NAMES.map((n) => [n, { median: null, eligibleOperators: 0 }]));
const BODY = {
  scope: "store",
  storeRef: STORE,
  from: "2027-03-01",
  to: "2027-03-31",
  asOf: "2027-04-01T10:00:00.000Z",
  completeness: "received_only",
  sampleFloor: 30,
  gaps: ["unsynced_till_facts", "manual_discounts_provenance", "manager_approvals_provenance"],
  stores: [{ storeRef: STORE, storeTimezone: "Africa/Cairo", operatorCount: 1, eligibleOperators: 1, medians: MEDIANS }],
  operators: [OPERATOR_ROW],
  nextCursor: null,
};

describe("RT-1837 cashier exceptions contract — document and operation", () => {
  it("is an OpenAPI 3.1 document at version 1.0.0-draft", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(doc.info?.version).toBe("1.0.0-draft");
  });

  it("declares exactly one read and no write", () => {
    expect(Object.keys(doc.paths ?? {})).toEqual([PATH]);
    expect(Object.keys(doc.paths![PATH]!)).toEqual(["get"]);
    expect(api.get(PATH).operationId).toBe(OPERATION_ID);
    expect(api.get(PATH).requestBody).toBeUndefined();
  });

  it("is served: not marked contract-only", () => {
    expect(api.get(PATH)["x-runtime-status"]).toBeUndefined();
  });

  it("names its audit action and collides with no other operationId", () => {
    expect(api.get(PATH)["x-audit-action"]).toBe("cashier_exceptions.summary_read");
    expect(otherOperationIds.has(OPERATION_ID)).toBe(false);
  });
});

describe("RT-1837 cashier exceptions contract — auth as consoleGetSalesSummary", () => {
  it("accepts only the human cookieAuth session", () => {
    expect(doc.security).toEqual([{ cookieAuth: [] }]);
    expect(api.get(PATH).security).toBeUndefined();
    expect(Object.keys(doc.components?.securitySchemes ?? {})).toEqual(["cookieAuth"]);
    expect(doc.components!.securitySchemes!["cookieAuth"]).toMatchObject({ type: "apiKey", in: "cookie", name: "dp2_session" });
  });

  it("answers the same statuses as the sales summary: the refusal is 404, never 403", () => {
    const statuses = Object.keys(api.get(PATH).responses ?? {}).sort();
    expect(statuses).toEqual(["200", "400", "401", "404", "429", "500"]);
    expect(statuses).toEqual(Object.keys(summary.get("/api/v1/sales-summary").responses ?? {}).sort());
    const notFound = api.responseDescription("NotFound");
    for (const cause of ["owner", "tenant_admin", "store_manager", "store_id", "another tenant", "absent"]) expect(notFound).toContain(cause);
  });

  it("takes no tenant id, no operator selector and no header from the request", () => {
    expect(api.params(PATH).filter((p) => /tenant|admission|device|operator/i.test(p.name ?? ""))).toEqual([]);
    expect(api.params(PATH).filter((p) => p.in === "header")).toEqual([]);
  });

  it("states the roles, the operator-surface store scope and the non-disclosing 404", () => {
    const info = flat(doc.info?.description);
    expect(info).toContain('`owner`, `tenant_admin`, `store_manager`');
    expect(info).toContain("operator-store-scope.ts");
    expect(info).toContain("non-disclosing 404");
  });
});

describe("RT-1837 cashier exceptions contract — range, paging and cursor", () => {
  it("declares exactly store_id, from, to, cursor and page_size, all query parameters", () => {
    expect(api.params(PATH).map((p) => p.name).sort()).toEqual(["cursor", "from", "page_size", "store_id", "to"]);
    for (const p of api.params(PATH)) expect(p.in).toBe("query");
    expect(api.param(PATH, "store_id").required).toBe(false);
  });

  it("requires an inclusive range of at most 92 business days, never truncated", () => {
    for (const name of ["from", "to"]) expect(api.param(PATH, name)).toMatchObject({ required: true, schema: { type: "string", format: "date" } });
    expect(api.param(PATH, "to").description).toMatch(/to - from <= 91/);
    expect(api.param(PATH, "to").description).toMatch(/92 business days/);
    expect(api.param(PATH, "to").description).toMatch(/Never truncated/);
  });

  it("pages operators 1..200 (default 100) with a bound, opaque cursor", () => {
    expect(api.param(PATH, "page_size").schema).toEqual({ type: "integer", minimum: 1, maximum: 200, default: 100 });
    const cursor = api.param(PATH, "cursor");
    expect(cursor.schema).toEqual({ type: "string", minLength: 1, maxLength: 512, pattern: "^[A-Za-z0-9_-]+$" });
    for (const name of ["tenant", "store_id", "from", "to", "page_size"]) expect(cursor.description).toContain(name);
  });
});

describe("RT-1837 cashier exceptions contract — no names, no ranking", () => {
  it("identifies operators by user id only: no name or label field anywhere", () => {
    const shape = JSON.stringify(doc.components?.schemas);
    for (const field of ["displayName", "name", "label", "rank", "score", "percentile"]) expect(shape).not.toContain(`"${field}"`);
  });

  it("says anomalies are not proof of misconduct and that operators are never ranked", () => {
    const info = flat(doc.info?.description);
    expect(info).toContain("NOT proof of misconduct");
    expect(info).toContain("never ranked or scored");
    expect(flat(api.get(PATH).description)).toContain("not proof of misconduct");
  });

  it("states the sample floor, the median over eligible operators only, and the approvals caveat", () => {
    const info = flat(doc.info?.description);
    expect(info).toContain("`sampleFloor` (30) received sales");
    expect(info).toContain("operators below the floor are excluded");
    expect(info).toContain("AS SYNCED FROM TILLS: a till that predates the central audit ingest");
  });

  it("states that the voids rate is per received (non-voided) sale and that the drill-down need not match", () => {
    const info = flat(doc.info?.description);
    expect(info).toContain("denominator `receivedSales`, the operator's surviving, non-voided sales");
    expect(info).toContain("the voids rate is voids per received sale");
    expect(info).toContain("sales the operator CREATED (recording user), voided ones included");
    expect(info).toContain("the counts need not match");
  });

  it("counts a manual discount with reason `promotion`, never offer-engine promotions", () => {
    const info = flat(doc.info?.description);
    expect(info).toContain("reason `promotion` included; offer-engine promotions");
    expect(info).not.toContain("Promotions are not manual discounts");
  });
});

describe("RT-1837 cashier exceptions contract — unknown is never a silent zero", () => {
  it("never claims a zero is a real zero", () => {
    expect(JSON.stringify(doc)).not.toMatch(/real zero/i);
    expect(flat(doc.info?.description)).toContain("a zero is NOT proof that nothing happened");
  });

  it("enumerates the provenance gaps and drops the retention gap (audit_events is append-only)", () => {
    const gaps = (doc.components!.schemas!["CashierExceptionSummary"] as { properties: { gaps: { items: { enum: string[] } } } })
      .properties.gaps.items.enum;
    expect(gaps).toEqual(["unsynced_till_facts", "manual_discounts_provenance", "manager_approvals_provenance"]);
    const info = flat(doc.info?.description);
    for (const gap of gaps) expect(info).toContain(`\`${gap}\``);
    expect(JSON.stringify(doc)).not.toContain("manager_approvals_retention");
  });
});

describe("RT-1837 cashier exceptions contract — AJV fixtures", () => {
  it("accepts a full body and a low-sample rate (null rate, insufficient_sample)", () => {
    expect(validator("CashierExceptionSummary")(BODY)).toBe(true);
    const low = { ...OPERATOR_ROW, receivedSales: 10, sampleState: "insufficient_sample", rates: { ...RATES, voids: lowRate } };
    expect(validator("OperatorExceptions")(low)).toBe(true);
  });

  it.each<[string, unknown]>([
    ["a float rate", { ...okRate, rate: 0.05 }],
    ["a rate with two decimals", { ...okRate, rate: "0.05" }],
    ["an unknown state", { ...okRate, state: "flagged" }],
    ["a negative numerator", { ...okRate, numerator: -1 }],
    ["an extra key", { ...okRate, score: 1 }],
  ])("refuses %s in a rate", (_label, rate) => {
    expect(validator("ExceptionRate")(rate)).toBe(false);
  });

  it.each<[string, unknown]>([
    ["a missing rate", { ...OPERATOR_ROW, rates: { ...RATES, voids: undefined } }],
    ["an operator name", { ...OPERATOR_ROW, displayName: "Cashier One" }],
    ["a variance as a float", { ...OPERATOR_ROW, absVarianceByCurrency: [{ currencyCode: "EGP", closes: 1, closesWithVariance: 1, absVariance: 2.5 }] }],
  ])("refuses %s in an operator row", (_label, row) => {
    expect(validator("OperatorExceptions")(JSON.parse(JSON.stringify(row)))).toBe(false);
  });

  it.each<[string, unknown]>([
    ["another completeness", { ...BODY, completeness: "complete" }],
    ["another sample floor", { ...BODY, sampleFloor: 10 }],
    ["an unknown gap", { ...BODY, gaps: ["something"] }],
    ["the retired retention gap", { ...BODY, gaps: ["manager_approvals_retention"] }],
    ["a missing provenance gap", { ...BODY, gaps: ["unsynced_till_facts", "manual_discounts_provenance"] }],
    ["a repeated gap", { ...BODY, gaps: ["unsynced_till_facts", "unsynced_till_facts", "manual_discounts_provenance"] }],
  ])("refuses %s in the body", (_label, body) => {
    expect(validator("CashierExceptionSummary")(body)).toBe(false);
  });
});
