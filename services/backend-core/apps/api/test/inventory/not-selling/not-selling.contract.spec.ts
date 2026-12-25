/**
 * apps/api/test/inventory/not-selling/not-selling.contract.spec.ts
 *
 * RTV-143: `inventory/not-selling.yaml` (`[GATED]`, `1.0.0-draft`), served by the RTV-143 runtime
 * (`not-selling.http.integration.spec.ts`). Structural / load-only, plus AJV fixtures and runtime agreement. No app boot
 * and no HTTP.
 */
import "reflect-metadata";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import {
  ConsoleNotSellingQuerySchema,
  NOT_SELLING_CURSOR_MAX_LENGTH,
  NOT_SELLING_LIMIT_DEFAULT,
  NOT_SELLING_LIMIT_MAX,
} from "../../../src/inventory/not-selling/not-selling.query";
import { NOT_SELLING_WINDOW_DAYS, toNotSellingRow, type NotSellingDbRow } from "../../../src/inventory/not-selling/not-selling.service";
import type { StockTrust } from "../../../src/inventory/stock-trust/stock-trust";
import {
  allContracts,
  contractDocument,
  operationIdsExcept,
  type OpenApiDocument,
  type OperationObject,
} from "../../_helpers/openapi-contract";

const CONTRACT_ID = "not-selling";
const PATH = "/api/v1/inventory/not-selling";
const OPERATION_ID = "consoleListNotSellingStock";

let doc: OpenApiDocument;
let otherOperationIds: Set<string>;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);

beforeAll(() => {
  const contracts = allContracts();
  doc = contractDocument(contracts, CONTRACT_ID);
  otherOperationIds = operationIdsExcept(contracts, CONTRACT_ID);
  ajv.addSchema(doc as object, CONTRACT_ID);
});

function op(): OperationObject & Record<string, unknown> {
  const found = (doc.paths?.[PATH] as Record<string, OperationObject> | undefined)?.["get"];
  if (!found) throw new Error(`GET ${PATH} not declared`);
  return found as OperationObject & Record<string, unknown>;
}

function validator(name: string): ValidateFunction {
  const v = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/${name}`);
  if (!v) throw new Error(`ajv cannot resolve ${name}`);
  return v;
}

function parameter(name: string): Record<string, unknown> {
  const p = doc.components?.parameters?.[name] as Record<string, unknown> | undefined;
  if (!p) throw new Error(`parameter ${name} not declared`);
  return p;
}

const DB_ROW: NotSellingDbRow = {
  store_id: "0a000000-0000-7000-8000-00000000a5a1",
  product_id: "0a000000-0000-7000-8000-000001430001",
  stocking_unit: "ea",
  sellable: "10.0000",
  units_sold: "0.0000",
  sold_lines: 0,
  mismatch_lines: 0,
  state_rank: 0,
  arrived_at: new Date("2026-09-01T10:00:00.000Z"),
  arrived_by: "supplier",
  since_key: "2026-09-01T10:00:00.000000Z",
};

const STORE = { name: "Store X", isActive: true, window: { from: "2026-10-25", to: "2026-12-23" } };
const FACTS = { productName: "Water", trackingMode: "none", catalogStatus: "active" } as const;
const ASKED = { events: 0, quantityRequested: 0 };
const TRUSTED: StockTrust = { state: "trusted", reason: null, salesLowerStock: true, lastCountedAt: "2026-12-14T09:00:00.000Z" };
const NOT_TRUSTED: StockTrust = { state: "not_trusted", reason: "never_counted", salesLowerStock: false, lastCountedAt: null };

const row = (over: Partial<NotSellingDbRow> = {}, trust: StockTrust = TRUSTED) =>
  toNotSellingRow({ ...DB_ROW, ...over }, STORE, FACTS, ASKED, trust);

describe("not-selling contract — the operation (RTV-143)", () => {
  it("declares exactly GET /api/v1/inventory/not-selling as consoleListNotSellingStock", () => {
    expect(op().operationId).toBe(OPERATION_ID);
    const declared = Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((m) => m !== "parameters")
        .map((m) => `${m} ${path}`),
    );
    expect(declared).toEqual([`get ${PATH}`]);
    expect(op()["x-runtime-status"]).toBeUndefined();
    expect(op()["x-runtime-note"]).toBeUndefined();
  });

  it("is 1.0.0-draft, [GATED], names RTV-143 and says what the list does not say", () => {
    expect(doc.info?.version).toBe("1.0.0-draft");
    expect(doc.info?.description).toMatch(/`\[GATED\]` contract of Jira RTV-143/);
    expect(doc.info?.description).toMatch(/not proof that the goods are on the shelf/);
    expect(doc.info?.description).toMatch(/not a price, discount, transfer or purchase suggestion/);
  });

  it("collides with no operationId in any other contract", () => {
    expect(otherOperationIds.has(OPERATION_ID)).toBe(false);
  });

  it("is cookieAuth only, with no 403 and no audit action", () => {
    expect(doc.security).toEqual([{ cookieAuth: [] }]);
    expect(op().security).toBeUndefined();
    expect(Object.keys(op().responses ?? {}).sort()).toEqual(["200", "400", "401", "404", "429", "500"]);
    expect(op()["x-audit-action"]).toBeUndefined();
  });

  it("declares StockTrust exactly as the reorder contract does", () => {
    type Doc = { components: { schemas: Record<string, unknown> } };
    const reorder = contractDocument(allContracts(), "reorder-suggestions") as unknown as Doc;
    expect((doc as unknown as Doc).components.schemas["StockTrust"]).toEqual(reorder.components.schemas["StockTrust"]);
  });
});

describe("not-selling contract — query parameters agree with the runtime", () => {
  it("declares store_id, limit (1..100, default 50) and cursor with the runtime's bounds", () => {
    expect(parameter("StoreIdQuery")).toEqual(
      expect.objectContaining({ name: "store_id", in: "query", required: false, schema: { type: "string", format: "uuid" } }),
    );
    expect(parameter("Limit")).toEqual(
      expect.objectContaining({
        name: "limit",
        schema: { type: "integer", minimum: 1, maximum: NOT_SELLING_LIMIT_MAX, default: NOT_SELLING_LIMIT_DEFAULT },
      }),
    );
    expect(parameter("Cursor")).toEqual(
      expect.objectContaining({ name: "cursor", schema: expect.objectContaining({ maxLength: NOT_SELLING_CURSOR_MAX_LENGTH }) }),
    );
    expect(Object.keys(ConsoleNotSellingQuerySchema.shape).sort()).toEqual(["cursor", "limit", "store_id"]);
  });

  it("fixes the window at 60 days", () => {
    expect(NOT_SELLING_WINDOW_DAYS).toBe(60);
    expect((doc.components?.schemas?.["ConsoleNotSellingList"]?.properties?.["windowDays"] as { const?: number }).const).toBe(60);
  });
});

describe("not-selling contract — the runtime's rows validate", () => {
  it("renders both sales states, every arrival and none, as a valid NotSellingRow", () => {
    const v = validator("NotSellingRow");
    const rows = [
      row(),
      row({ arrived_at: null, arrived_by: null }, NOT_TRUSTED),
      row({ arrived_by: "transfer" }),
      row({ arrived_by: "manual_entry", units_sold: "-2.0000" }),
      row({ state_rank: 1, mismatch_lines: 3 }),
      row({ sold_lines: 2 }),
    ];
    for (const one of rows) {
      if (!v(one)) throw new Error(JSON.stringify(v.errors));
    }
    expect(rows[1]!.lastArrival).toBeNull();
    expect(rows[4]!.salesState).toBe("cannot_tell");
    expect(rows[5]!.soldLines).toBe(2);
    expect(v({ ...rows[0], soldLines: undefined })).toBe(false);
    expect(v({ ...rows[0], soldLines: -1 })).toBe(false);
    expect(v({ ...rows[0], unitsSold: "1.0000" })).toBe(false);
  });

  it("validates a full list envelope and refuses an unknown gap", () => {
    const v = validator("ConsoleNotSellingList");
    const list = {
      rows: [row()],
      nextCursor: null,
      asOf: "2026-12-24T10:00:00.000Z",
      windowDays: 60,
      window: STORE.window,
      completeness: "received_only",
      gaps: ["terminals_may_hold_unsent_sales"],
      salesLowerStock: false,
      storesNotEvaluated: [{ storeId: DB_ROW.store_id, storeName: "Store Y", reason: "opened_recently" }],
    };
    if (!v(list)) throw new Error(JSON.stringify(v.errors));
    expect(v({ ...list, gaps: ["other"] })).toBe(false);
    expect(v({ ...list, storesNotEvaluated: [{ ...list.storesNotEvaluated[0], reason: "other" }] })).toBe(false);
  });
});
