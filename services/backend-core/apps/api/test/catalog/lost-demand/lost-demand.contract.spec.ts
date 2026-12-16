/**
 * RT-1695 — `catalog/lost-demand.yaml` (1.0.0-draft, `[GATED]`). Structural, plus AJV fixtures; no app boot. Pins:
 *   1. the two operations at their paths, served (no `x-runtime-status` marker), no operationId collision;
 *   2. auth: the POS capture on `operatorAuthorization`, the summary on the document's `cookieAuth`;
 *   3. idempotency: `x-idempotency: required` exactly on the capture, matching `@Idempotent("required")`;
 *   4. audit actions equal the runtime's `@Auditable` codes;
 *   5. the refusal codes the runtime answers, and the cap the runtime enforces (500);
 *   6. AJV: a capture body the runtime accepts and a summary body the runtime shapes validate; the response never
 *      declares an operator, terminal or price field.
 */
import "reflect-metadata";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import { AUDITABLE_KEY } from "../../../src/audit/auditable.decorator";
import { LostDemandController } from "../../../src/catalog/lost-demand/lost-demand.controller";
import { CaptureLostDemandSchema } from "../../../src/catalog/lost-demand/lost-demand.dto";
import { LOST_DEMAND_DAILY_CAP } from "../../../src/catalog/lost-demand/lost-demand.service";
import { shapeSummary } from "../../../src/catalog/lost-demand/lost-demand.summary";
import { IDEMPOTENT_POLICY_KEY } from "../../../src/idempotency/idempotent.decorator";
import {
  allContracts,
  contractDocument,
  operationIdsExcept,
  type OpenApiDocument,
  type OperationObject,
} from "../../_helpers/openapi-contract";

const CONTRACT_ID = "lost-demand";
const CAPTURE = { path: "/api/pos/v1/catalog/lost-demand", method: "post", id: "posCaptureLostDemand" } as const;
const SUMMARY = { path: "/api/v1/catalog/lost-demand/summary", method: "get", id: "consoleGetLostDemandSummary" } as const;

let doc: OpenApiDocument;
let others: Set<string>;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);

beforeAll(() => {
  const contracts = allContracts();
  doc = contractDocument(contracts, CONTRACT_ID);
  others = operationIdsExcept(contracts, CONTRACT_ID);
  ajv.addSchema(doc as object, CONTRACT_ID);
});

function op(o: { path: string; method: string }): OperationObject & Record<string, unknown> {
  const found = (doc.paths?.[o.path] as Record<string, OperationObject> | undefined)?.[o.method];
  if (!found) throw new Error(`${o.method} ${o.path} not declared`);
  return found as OperationObject & Record<string, unknown>;
}

function schema(name: string): ValidateFunction {
  const v = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/${name}`);
  if (!v) throw new Error(`ajv cannot resolve ${name}`);
  return v;
}

function expectValid(validate: ValidateFunction, value: unknown): void {
  if (!validate(value)) throw new Error(JSON.stringify(validate.errors));
}

describe("lost-demand contract (RT-1695)", () => {
  it("is 1.1.0-draft (RT-1844) and declares exactly the two operations, served, with unique operationIds", () => {
    expect(doc.info?.version).toBe("1.1.0-draft");
    for (const o of [CAPTURE, SUMMARY]) {
      expect(op(o).operationId).toBe(o.id);
      expect(op(o)["x-runtime-status"]).toBeUndefined();
      expect(others.has(o.id)).toBe(false);
    }
    const declared = Object.entries(doc.paths ?? {}).flatMap(([path, item]) => Object.keys(item).map((m) => `${m} ${path}`));
    expect(declared.sort()).toEqual([`get ${SUMMARY.path}`, `post ${CAPTURE.path}`]);
  });

  it("the capture takes the operator envelope or the device token (RT-1844); the summary inherits cookieAuth", () => {
    expect(op(CAPTURE).security).toEqual([{ operatorAuthorization: [] }, { device: [] }]);
    expect(op(SUMMARY).security).toBeUndefined();
    expect((doc as { security?: unknown }).security).toEqual([{ cookieAuth: [] }]);
  });

  it("x-idempotency: required exactly where the runtime declares @Idempotent('required')", () => {
    const proto = LostDemandController.prototype;
    expect(op(CAPTURE)["x-idempotency"]).toBe("required");
    expect(Reflect.getMetadata(IDEMPOTENT_POLICY_KEY, proto.posCaptureLostDemand)).toBe("required");
    expect(op(SUMMARY)["x-idempotency"]).toBeUndefined();
    expect(Reflect.getMetadata(IDEMPOTENT_POLICY_KEY, proto.consoleGetLostDemandSummary)).toBeUndefined();
  });

  it("x-audit-action equals each route's @Auditable code", () => {
    const proto = LostDemandController.prototype;
    expect(op(CAPTURE)["x-audit-action"]).toBe(Reflect.getMetadata(AUDITABLE_KEY, proto.posCaptureLostDemand));
    expect(op(SUMMARY)["x-audit-action"]).toBe(Reflect.getMetadata(AUDITABLE_KEY, proto.consoleGetLostDemandSummary));
  });

  it("documents the responses and refusal codes the runtime answers", () => {
    expect(Object.keys(op(CAPTURE).responses ?? {}).sort()).toEqual(
      ["200", "201", "400", "401", "403", "409", "422", "425", "429", "500"].sort(),
    );
    expect(Object.keys(op(SUMMARY).responses ?? {}).sort()).toEqual(["200", "400", "401", "404", "429", "500"].sort());
    const text = JSON.stringify(doc);
    for (const code of ["pii_suspected", "product_not_available", "daily_cap_reached", "idempotency_key_conflict", "rate_limited"]) {
      expect(text).toContain(code);
    }
    expect(String(doc.info?.description)).toContain(`At most ${LOST_DEMAND_DAILY_CAP} accepted events per store per business day`);
  });

  it("a capture body the runtime accepts validates against the request schema", () => {
    const body = {
      client_event_id: "01930000-0000-7000-8000-000000001695",
      reason: "not_carried",
      item_kind: "text",
      description: "blue umbrella",
      quantity_requested: 3,
      business_day: "2026-12-03",
      captured_at: "2026-12-03T10:00:00+02:00",
    };
    CaptureLostDemandSchema.parse(body);
    expectValid(schema("PosCaptureLostDemandRequest"), body);
    expect(schema("PosCaptureLostDemandRequest")({ ...body, store_id: body.client_event_id })).toBe(false);
  });

  it("RT-1844: the device path's cashier claim validates on both sides; a malformed claim is refused by both", () => {
    const body = {
      client_event_id: "01930000-0000-7000-8000-000000001844",
      reason: "out_of_stock",
      item_kind: "barcode",
      barcode: "6221234567890",
      business_day: "2026-12-16",
      captured_at: "2026-12-16T10:00:00+02:00",
      operator_user_id: "0a184400-0000-4000-8000-0000000000c1",
    };
    CaptureLostDemandSchema.parse(body);
    expectValid(schema("PosCaptureLostDemandRequest"), body);
    const bad = { ...body, operator_user_id: "not-a-uuid" };
    expect(CaptureLostDemandSchema.safeParse(bad).success).toBe(false);
    expect(schema("PosCaptureLostDemandRequest")(bad)).toBe(false);
  });

  it("a summary the runtime shapes validates, for every group_by", () => {
    for (const [groupBy, kKind, kValue] of [
      ["item", "product", "01930000-0000-7000-8000-0000000016a1"],
      ["item", "text", "blue umbrella"],
      ["reason", null, "out_of_stock"],
      ["store", null, "01930000-0000-7000-8000-0000000016b1"],
      ["day", null, "2026-12-02"],
    ] as const) {
      const body = shapeSummary({
        from: "2026-12-01",
        to: "2026-12-03",
        groupBy,
        limit: 1,
        storeCount: 2,
        asOf: new Date(),
        totals: { events: "4", quantity: "6" },
        groups: [
          { k_kind: kKind, k_value: kValue, events: "3", quantity: "5", first_day: "2026-12-01", last_day: "2026-12-02" },
          { k_kind: kKind, k_value: kValue, events: "1", quantity: "1", first_day: "2026-12-03", last_day: "2026-12-03" },
        ],
      });
      expectValid(schema("LostDemandSummary"), body);
    }
  });

  it("no response schema declares an operator, terminal, price or value field", () => {
    const responses = JSON.stringify([
      doc.components?.schemas?.["LostDemandEvent"],
      doc.components?.schemas?.["LostDemandSummary"],
      doc.components?.schemas?.["LostDemandSummaryRow"],
      doc.components?.schemas?.["LostDemandGroupKey"],
    ]);
    expect(responses).not.toMatch(/operator_id|operatorId|terminal_id|terminalId|"price|amount|currency/);
  });
});
