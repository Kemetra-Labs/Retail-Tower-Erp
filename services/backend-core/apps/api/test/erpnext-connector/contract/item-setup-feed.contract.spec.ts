/**
 * apps/api/test/erpnext-connector/contract/item-setup-feed.contract.spec.ts
 *
 * RTV-147 — structural and instance conformance of `packages/contracts/openapi/erpnext-connector/item-setup-feed.yaml`
 * (loaded with an explicit `dir`: the production loader is non-recursive). It proves what a schema can carry: two
 * contract-only connectorBearer operations, a `create` line that always has a unit and a Retail Tower code, one strict
 * result per kind, no price, cost or tax anywhere, and no tenant id. Load-only: no app boot, no HTTP, no Docker.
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

const BASE = "/api/connector/v1/erpnext/item-setup-requests";
const REF = "0190f5a4-1111-7aaa-8bbb-000000000001";
const PRODUCT = "0190f5a4-2222-7aaa-8bbb-000000000002";

let doc: Node;
let list: ValidateFunction;
let request: ValidateFunction;
let report: ValidateFunction;
let recorded: ValidateFunction;

const asNode = (value: unknown): Node => (value ?? {}) as Node;
const pull = (): Node => asNode(asNode(asNode(doc.paths)[BASE]).get);
const submit = (): Node => asNode(asNode(asNode(doc.paths)[`${BASE}/{requestRef}/report`]).post);

beforeAll(() => {
  const found = loadOpenApiContracts({ dir: resolve(CONTRACTS_DIR, "erpnext-connector") }).find((c) => c.id === "item-setup-feed");
  if (!found) throw new Error("item-setup-feed not found by the production loader");
  doc = found.document as Node;
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...doc, $id: "item-setup" });
  const c = (schema: string): ValidateFunction => ajv.compile({ $ref: `item-setup#/components/schemas/${schema}` });
  list = c("ItemSetupRequestList");
  request = c("ItemSetupRequest");
  report = c("ItemSetupReport");
  recorded = c("RecordedItemSetupReport");
});

describe("RTV-147 item setup feed — operations", () => {
  it("is a 3.1 draft with exactly the pull and the report, neither served yet", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(asNode(doc.info).version).toBe("1.0.0-draft");
    expect(Object.keys(asNode(doc.paths))).toEqual([BASE, `${BASE}/{requestRef}/report`]);
    for (const op of [pull(), submit()]) {
      expect(op["x-runtime-status"]).toBe("contract-only");
      expect(op["x-runtime-note"]).toEqual(expect.stringContaining("RTV-147"));
      expect(op.security).toEqual([{ connectorBearer: [] }]);
    }
  });

  it("introduces operationIds that no other contract uses", () => {
    const ids = yamlFiles(CONTRACTS_DIR).flatMap((file) =>
      Object.values(asNode(asNode(parseYaml(readFileSync(file, "utf8"))).paths)).flatMap((item) =>
        Object.values(asNode(item)).map((op) => asNode(op).operationId),
      ),
    );
    for (const id of ["itemSetupPullRequests", "itemSetupSubmitReport"]) {
      expect(ids.filter((other) => other === id)).toEqual([id]);
    }
  });

  it("requires Idempotency-Key on the report", () => {
    expect(submit()["x-idempotency"]).toBe("required");
    expect(submit().parameters).toEqual([
      { $ref: "#/components/parameters/RequestRef" },
      { $ref: "#/components/parameters/IdempotencyKey" },
    ]);
    const key = asNode(asNode(asNode(doc.components).parameters).IdempotencyKey);
    expect(key).toMatchObject({ name: "Idempotency-Key", in: "header", required: true });
    expect(new RegExp(String(asNode(key.schema).pattern)).test(`itemsetup-${REF}`)).toBe(true);
    expect(Object.keys(asNode(submit().responses)).sort()).toEqual(["200", "201", "400", "401", "403", "404", "409", "425", "500"]);
  });
});

describe("RTV-147 item setup feed — the request", () => {
  const lookLine = {
    productRef: PRODUCT,
    name: "جبنة بيضاء",
    identifiers: [
      { type: "barcode", value: "6221234567890", tenantWide: true },
      { type: "sku", value: "CH-1", tenantWide: false },
    ],
    trackingMode: "none",
    expiryRequired: false,
  };
  const createLine = { ...lookLine, unit: { name: "unit", sameAs: ["each", "قطعة"] }, itemCode: `RT-${PRODUCT}` };
  const head = { requestRef: REF, requestedAt: "2026-12-25T12:00:00Z", expiresAt: "2026-12-25T12:05:00Z" };
  const look = { kind: "look", ...head, lines: [lookLine] };
  const create = { kind: "create", ...head, lines: [createLine] };
  const without = (line: Node, field: string): Node => Object.fromEntries(Object.entries(line).filter(([key]) => key !== field));

  it("offers none or one request of either kind", () => {
    expect(list({ items: [] })).toBe(true);
    expect(list({ items: [look] })).toBe(true);
    expect(list({ items: [create] })).toBe(true);
    expect(list({ items: [look, create] })).toBe(false);
    expect(request({ ...look, tenantId: REF })).toBe(false);
    expect(request({ ...look, lines: [] })).toBe(false);
    expect(request({ ...look, lines: Array.from({ length: 101 }, () => lookLine) })).toBe(false);
  });

  it("may look without a unit, but never creates without one", () => {
    expect(request({ ...look, lines: [{ ...lookLine, unit: createLine.unit }] })).toBe(true);
    expect(request({ ...create, lines: [without(createLine, "unit")] })).toBe(false);
    expect(request({ ...create, lines: [without(createLine, "itemCode")] })).toBe(false);
    expect(request({ ...look, lines: [createLine] })).toBe(false);
  });

  it("allows only a Retail Tower item code, with a number for a replacement", () => {
    const withCode = (itemCode: string): unknown => ({ ...create, lines: [{ ...createLine, itemCode }] });
    expect(request(withCode(`RT-${PRODUCT}-2`))).toBe(true);
    for (const code of ["CH-1", `RT-${PRODUCT}-1`, `RT-${PRODUCT}-02`, `RT-${PRODUCT.toUpperCase()}`, `${PRODUCT}`]) {
      expect(request(withCode(code))).toBe(false);
    }
  });

  it("never offers a serial product, a price, a cost or a tax", () => {
    const change = (extra: Node): unknown => ({ ...create, lines: [{ ...createLine, ...extra }] });
    expect(request(change({ trackingMode: "batch", expiryRequired: true }))).toBe(true);
    for (const extra of [{ trackingMode: "serial" }, { price: "10.00" }, { valuationRate: "5.00" }, { taxCategory: "standard" }]) {
      expect(request(change(extra))).toBe(false);
    }
  });
});

describe("RTV-147 item setup feed — the report", () => {
  const item = {
    itemCode: `RT-${PRODUCT}`,
    itemName: "جبنة بيضاء",
    stockUnit: "Nos",
    disabled: false,
    isStockItem: true,
    isTemplate: false,
    isFixedAsset: false,
    hasBatchNo: false,
    hasSerialNo: false,
    hasExpiryDate: false,
    itemProductRef: PRODUCT,
  };
  const existing = { ...item, itemCode: "CHEESE", itemProductRef: null };
  const own = { productRef: PRODUCT, result: "own_item", createdNow: true, item };
  const candidates = { productRef: PRODUCT, result: "candidates", candidates: [{ matchedBy: ["barcode", "name"], barcodeUnit: "Box", item: existing }], more: false };
  const completed = (line: unknown): unknown => ({ outcome: "completed", observedAt: "2026-12-25T12:01:00Z", lines: [line] });

  it("accepts each of the five results", () => {
    for (const line of [
      own,
      candidates,
      { productRef: PRODUCT, result: "held", reason: "unit_not_listed" },
      { productRef: PRODUCT, result: "none" },
      { productRef: PRODUCT, result: "not_reached" },
    ]) {
      expect(report(completed(line))).toBe(true);
    }
  });

  it("refuses a result that mixes shapes, an unknown one, and an empty list of candidates", () => {
    for (const line of [
      { ...own, reason: "unit_not_listed" },
      { productRef: PRODUCT, result: "none", item },
      { productRef: PRODUCT, result: "linked" },
      { productRef: PRODUCT, result: "held", reason: "other" },
      { productRef: PRODUCT, result: "held" },
      { ...candidates, candidates: [] },
      { ...candidates, candidates: [{ matchedBy: [], item: existing }] },
      { ...own, item: { ...item, standardRate: "10.00" } },
      { ...own, tenantId: REF },
    ]) {
      expect(report(completed(line))).toBe(false);
    }
  });

  it("carries a typed failure without lines, and a receipt", () => {
    const failed = { outcome: "failed", failureCode: "not_ready", observedAt: "2026-12-25T12:01:00Z" };
    expect(report(failed)).toBe(true);
    expect(report({ ...failed, failureCode: "offline" })).toBe(false);
    expect(report({ ...failed, lines: [own] })).toBe(false);
    expect(recorded({ requestRef: REF, outcome: "completed", recordedAt: "2026-12-25T12:01:01Z" })).toBe(true);
    expect(recorded({ requestRef: REF, outcome: "completed", recordedAt: "2026-12-25T12:01:01Z", tenantId: REF })).toBe(false);
  });
});
