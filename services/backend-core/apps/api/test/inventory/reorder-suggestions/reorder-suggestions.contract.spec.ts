/**
 * apps/api/test/inventory/reorder-suggestions/reorder-suggestions.contract.spec.ts
 *
 * RT-1840: `inventory/reorder-suggestions.yaml` (`[GATED]`, `1.1.0-draft`), served by the RT-1840 runtime
 * (`reorder-suggestions.http.integration.spec.ts`) and RTV-54's (`reorder-explanation.http.integration.spec.ts`). Structural / load-only, plus AJV fixtures and runtime agreement. No
 * app boot and no HTTP. Pins:
 *
 *   1. The two operations at their paths and methods, served: no `x-runtime-status` / `x-runtime-note` marker; the Posture
 *      paragraph names RT-1840; no operationId collision.
 *   2. Auth: `cookieAuth` only; no 403; the declared response statuses; no audit action.
 *   3. The query: `store_id`, `target_cover_days` (1..90, default 14), `limit` (1..100, default 50) and `cursor` agree
 *      with the runtime schema.
 *   4. The rows the runtime renders validate against the contract.
 *   5. The explanation takes one store and one product, both required, and its reasons are the runtime's, in order.
 */
import "reflect-metadata";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import {
  ConsoleReorderExplanationQuerySchema,
  REORDER_CURSOR_MAX_LENGTH,
  REORDER_LIMIT_DEFAULT,
  REORDER_LIMIT_MAX,
  REORDER_TARGET_DEFAULT,
  REORDER_TARGET_MAX,
} from "../../../src/inventory/reorder-suggestions/reorder-suggestions.query";
import { toReorderSuggestion, type ReorderRow } from "../../../src/inventory/reorder-suggestions/reorder-suggestions.service";
import { STOCK_DISTRUST_REASONS } from "../../../src/inventory/reorder-suggestions/stock-trust";
import {
  allContracts,
  contractDocument,
  operationIdsExcept,
  type OpenApiDocument,
  type OperationObject,
} from "../../_helpers/openapi-contract";

const CONTRACT_ID = "reorder-suggestions";
const PATH = "/api/v1/inventory/reorder-suggestions";
const OPERATION_ID = "consoleListReorderSuggestions";
const EXPLANATION_PATH = `${PATH}/explanation`;
const EXPLANATION_ID = "consoleGetReorderExplanation";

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

function op(path = PATH): OperationObject & Record<string, unknown> {
  const found = (doc.paths?.[path] as Record<string, OperationObject> | undefined)?.["get"];
  if (!found) throw new Error(`GET ${path} not declared`);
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

const ROW: ReorderRow = {
  store_id: "0a000000-0000-7000-8000-00000000a5a1",
  store_name: "Store X",
  store_active: true,
  product_id: "0a000000-0000-7000-8000-000018400001",
  product_name: "Water",
  stocking_unit: "ea",
  on_hand_known: true,
  sellable: "10.0000",
  inbound: "4.0000",
  units_sold: "56.0000",
  mismatch_lines: 0,
  window_from: "2026-11-17",
  window_to: "2026-12-14",
  covered_days: 28,
  velocity: "2.0000",
  cover_state: "ok",
  days_of_cover: "5.0",
  asked_events: 0,
  asked_quantity: 0,
  may_understate: false,
  suggested: "14.0000",
  state_rank: 0,
  cover_key: "5",
};

describe("reorder-suggestions contract — the operation (RT-1840 runtime)", () => {
  it("declares exactly the list and the explanation of one product", () => {
    expect(op().operationId).toBe(OPERATION_ID);
    expect(op(EXPLANATION_PATH).operationId).toBe(EXPLANATION_ID);
    const declared = Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((m) => m !== "parameters")
        .map((m) => `${m} ${path}`),
    );
    expect(declared).toEqual([`get ${PATH}`, `get ${EXPLANATION_PATH}`]);
  });

  it("is served: no x-runtime-status / x-runtime-note marker", () => {
    for (const path of [PATH, EXPLANATION_PATH]) {
      expect(op(path)["x-runtime-status"]).toBeUndefined();
      expect(op(path)["x-runtime-note"]).toBeUndefined();
    }
  });

  it("is 1.1.0-draft, [GATED], and states the RT-1840 posture", () => {
    expect(doc.info?.version).toBe("1.1.0-draft");
    expect(doc.info?.description).toMatch(/`\[GATED\]` contract/);
    expect(doc.info?.description).toMatch(/The runtime serves this path since RT-1840/);
  });

  it("collides with no operationId in any other contract", () => {
    expect(otherOperationIds.has(OPERATION_ID)).toBe(false);
    expect(otherOperationIds.has(EXPLANATION_ID)).toBe(false);
  });
});

describe("reorder-suggestions contract — auth and responses", () => {
  it("is cookieAuth only, with no 403 and no audit action", () => {
    expect(doc.security).toEqual([{ cookieAuth: [] }]);
    for (const path of [PATH, EXPLANATION_PATH]) {
      expect(op(path).security).toBeUndefined();
      expect(Object.keys(op(path).responses ?? {}).sort()).toEqual(["200", "400", "401", "404", "429", "500"]);
      expect(op(path)["x-audit-action"]).toBeUndefined();
    }
  });
});

describe("reorder-suggestions contract — query parameters agree with the runtime", () => {
  it("declares store_id, target_cover_days, limit and cursor with the runtime's bounds", () => {
    expect(parameter("StoreIdQuery")).toEqual(
      expect.objectContaining({ name: "store_id", in: "query", required: false, schema: { type: "string", format: "uuid" } }),
    );
    expect(parameter("TargetCoverDays")).toEqual(
      expect.objectContaining({
        name: "target_cover_days",
        schema: { type: "integer", minimum: 1, maximum: REORDER_TARGET_MAX, default: REORDER_TARGET_DEFAULT },
      }),
    );
    expect(parameter("Limit")).toEqual(
      expect.objectContaining({
        name: "limit",
        schema: { type: "integer", minimum: 1, maximum: REORDER_LIMIT_MAX, default: REORDER_LIMIT_DEFAULT },
      }),
    );
    expect(parameter("Cursor")).toEqual(
      expect.objectContaining({ name: "cursor", schema: expect.objectContaining({ maxLength: REORDER_CURSOR_MAX_LENGTH }) }),
    );
  });
});

describe("reorder-suggestions contract — the runtime's rows validate", () => {
  it("renders every cover state as a valid ReorderSuggestion", () => {
    const v = validator("ReorderSuggestion");
    const rows = [
      toReorderSuggestion(ROW),
      toReorderSuggestion({ ...ROW, cover_state: "no_recent_sales", days_of_cover: null, suggested: "0.0000", velocity: "0.0000" }),
      toReorderSuggestion({ ...ROW, cover_state: "unknown", sellable: "-2.0000", suggested: null, days_of_cover: null }),
      toReorderSuggestion({ ...ROW, on_hand_known: false, stocking_unit: null, cover_state: "unknown", units_sold: "-1.5000" }),
    ];
    for (const row of rows) {
      if (!v(row)) throw new Error(JSON.stringify(v.errors));
    }
  });

  it("validates a full list envelope and refuses an unknown gap", () => {
    const v = validator("ConsoleReorderSuggestionList");
    const list = {
      rows: [toReorderSuggestion(ROW)],
      nextCursor: null,
      asOf: "2026-12-15T10:00:00.000Z",
      targetCoverDays: 14,
      window: { from: "2026-11-17", to: "2026-12-14" },
      completeness: "received_only",
      gaps: ["terminals_may_hold_unsent_sales"],
    };
    if (!v(list)) throw new Error(JSON.stringify(v.errors));
    expect(v({ ...list, gaps: ["other"] })).toBe(false);
  });
});

describe("reorder-suggestions contract — the explanation (RTV-54)", () => {
  it("takes one store and one product, both required, as the runtime does", () => {
    const uuid = { type: "string", format: "uuid" };
    expect(parameter("RequiredStoreIdQuery")).toEqual(expect.objectContaining({ name: "store_id", required: true, schema: uuid }));
    expect(parameter("RequiredProductIdQuery")).toEqual(expect.objectContaining({ name: "product_id", required: true, schema: uuid }));
    expect(op(EXPLANATION_PATH)["parameters"]).toHaveLength(2);
    expect(Object.keys(ConsoleReorderExplanationQuerySchema.shape)).toEqual(["store_id", "product_id"]);
  });

  it("names the runtime's reasons, in the order they are checked", () => {
    const schema = doc.components?.schemas?.["ConsoleReorderExplanation"] as {
      properties: { stock: { properties: { reason: { anyOf: { enum?: string[] }[] } } } };
    };
    expect(schema.properties.stock.properties.reason.anyOf[0]?.enum).toEqual([...STOCK_DISTRUST_REASONS]);
  });
});
