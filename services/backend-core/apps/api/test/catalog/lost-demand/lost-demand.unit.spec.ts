/**
 * RT-1695 — the lost-demand request schemas, the summary shaping and the controller's own rules, with no database:
 *   - Zod: exactly one subject, the one `item_kind` names; no smuggled tenant / store / terminal / operator field;
 *     the bounds of the 0151 CHECKs; the 92-day summary range, `group_by` and `limit`; no issue echoes a value;
 *   - the summary body: keys per `group_by`, totals, `truncated`, `received_only`, the gap, counts as numbers;
 *   - the controller: the principal supplies every id (401 without the terminal), the `Idempotency-Key` must equal
 *     `client_event_id`, 201 vs 200, audit metadata without the description or barcode, and the route metadata
 *     (guards, roles, idempotency, audit, rate limit, no-store).
 */
import "reflect-metadata";

import { BadRequestException, RequestMethod, UnauthorizedException } from "@nestjs/common";
import { GUARDS_METADATA, HEADERS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ZodError } from "zod";

import { AUDITABLE_KEY } from "../../../src/audit/auditable.decorator";
import { RolesGuard, SessionOnlyAdminGuard } from "../../../src/auth";
import { DEVICE_BEARER_KEY } from "../../../src/auth/route-auth";
import { POS_WRITE_RATE_LIMIT_BUCKET_KEY } from "../../../src/auth/pos-write-rate-limit.decorator";
import { PosWriteRateLimitGuard } from "../../../src/auth/pos-write-rate-limit.guard";
import { LostDemandCaptureAuthGuard } from "../../../src/catalog/lost-demand/lost-demand-capture-auth.guard";
import { ROLES_METADATA_KEY } from "../../../src/auth/roles.decorator";
import { TenantContextGuard } from "../../../src/context";
import { IDEMPOTENT_POLICY_KEY } from "../../../src/idempotency/idempotent.decorator";
import { LostDemandController } from "../../../src/catalog/lost-demand/lost-demand.controller";
import {
  CaptureLostDemandSchema,
  LostDemandSummaryQuerySchema,
} from "../../../src/catalog/lost-demand/lost-demand.dto";
import type { LostDemandService } from "../../../src/catalog/lost-demand/lost-demand.service";
import { shapeSummary, type SummaryGroupRow } from "../../../src/catalog/lost-demand/lost-demand.summary";

const EVENT = "01930000-0000-7000-8000-000000001695";
const PRODUCT = "01930000-0000-7000-8000-0000000016a1";
const STORE = "01930000-0000-7000-8000-0000000016b1";
const SECRET_TEXT = "call 01012345678 for Mr Smith";

const base = {
  client_event_id: EVENT,
  reason: "out_of_stock",
  business_day: "2026-12-03",
  captured_at: "2026-12-03T10:00:00+02:00",
} as const;

function issuesOf(fn: () => unknown): ZodError["issues"] {
  try {
    fn();
  } catch (err) {
    if (err instanceof ZodError) return err.issues;
    throw err;
  }
  throw new Error("expected a ZodError");
}

describe("capture body (Zod)", () => {
  it.each([
    ["product", { item_kind: "product", product_id: PRODUCT }],
    ["barcode", { item_kind: "barcode", barcode: "6221234567890" }],
    ["text", { item_kind: "text", description: "blue umbrella" }],
  ])("accepts a %s subject, defaulting quantity to 1 and source to cashier_manual", (_k, subject) => {
    const parsed = CaptureLostDemandSchema.parse({ ...base, ...subject });
    expect(parsed.quantity_requested).toBe(1);
    expect(parsed.source).toBe("cashier_manual");
  });

  it("lower-cases the uuids", () => {
    const parsed = CaptureLostDemandSchema.parse({ ...base, client_event_id: EVENT.toUpperCase(), item_kind: "product", product_id: PRODUCT.toUpperCase() });
    expect(parsed.client_event_id).toBe(EVENT);
    expect(parsed.product_id).toBe(PRODUCT);
  });

  it.each([
    ["no subject", { item_kind: "product" }],
    ["two subjects", { item_kind: "product", product_id: PRODUCT, barcode: "123" }],
    ["the wrong subject", { item_kind: "text", barcode: "123" }],
  ])("refuses %s", (_label, subject) => {
    expect(() => CaptureLostDemandSchema.parse({ ...base, ...subject })).toThrow(ZodError);
  });

  it.each([
    ["a tenant_id", { tenant_id: STORE }],
    ["a store_id", { store_id: STORE }],
    ["a terminal_id", { terminal_id: STORE }],
    ["an operator_id", { operator_id: STORE }],
  ])("refuses a smuggled %s (strict body, Constitution §III)", (_label, extra) => {
    expect(() => CaptureLostDemandSchema.parse({ ...base, item_kind: "barcode", barcode: "1", ...extra })).toThrow(ZodError);
  });

  it.each([
    ["reason outside the closed list", { reason: "variant_not_available" }],
    ["quantity 0", { quantity_requested: 0 }],
    ["quantity 100", { quantity_requested: 100 }],
    ["a fractional quantity", { quantity_requested: 1.5 }],
    ["a non-calendar business day", { business_day: "2026-02-30" }],
    ["a captured_at without offset", { captured_at: "2026-12-03 10:00" }],
    ["a source other than cashier_manual", { source: "cashier_ai_confirmed" }],
  ])("refuses %s", (_label, patch) => {
    expect(() => CaptureLostDemandSchema.parse({ ...base, item_kind: "barcode", barcode: "1", ...patch })).toThrow(ZodError);
  });

  it("bounds the barcode to 1..200 and the raw description to 240 units and 2+ characters once trimmed", () => {
    expect(() => CaptureLostDemandSchema.parse({ ...base, item_kind: "barcode", barcode: "" })).toThrow(ZodError);
    expect(() => CaptureLostDemandSchema.parse({ ...base, item_kind: "barcode", barcode: "9".repeat(201) })).toThrow(ZodError);
    expect(() => CaptureLostDemandSchema.parse({ ...base, item_kind: "text", description: "  a  " })).toThrow(ZodError);
    expect(() => CaptureLostDemandSchema.parse({ ...base, item_kind: "text", description: "x".repeat(241) })).toThrow(ZodError);
  });

  it("no validation issue echoes a submitted description", () => {
    const issues = issuesOf(() =>
      CaptureLostDemandSchema.parse({ ...base, item_kind: "barcode", barcode: "1", description: SECRET_TEXT }),
    );
    expect(JSON.stringify(issues)).not.toContain("0101");
    expect(JSON.stringify(issues)).not.toContain("Smith");
  });
});

describe("summary query (Zod)", () => {
  const q = { from: "2026-09-01", to: "2026-11-30" };

  it("defaults group_by to item and limit to 50; accepts a 92-day range", () => {
    expect(LostDemandSummaryQuerySchema.parse(q)).toEqual({ ...q, group_by: "item", limit: 50 });
    expect(LostDemandSummaryQuerySchema.parse({ from: "2026-01-01", to: "2026-04-02" }).to).toBe("2026-04-02");
  });

  it.each([
    ["93 days", { from: "2026-01-01", to: "2026-04-03" }],
    ["to before from", { from: "2026-02-02", to: "2026-02-01" }],
    ["limit 101", { ...q, limit: "101" }],
    ["limit 0", { ...q, limit: "0" }],
    ["a repeated limit", { ...q, limit: ["5", "6"] }],
    ["group_by operator", { ...q, group_by: "operator" }],
    ["group_by terminal", { ...q, group_by: "terminal" }],
    ["an unknown key", { ...q, cursor: "x" }],
    ["a bad store_id", { ...q, store_id: "store-1" }],
  ])("refuses %s", (_label, query) => {
    expect(() => LostDemandSummaryQuerySchema.parse(query)).toThrow(ZodError);
  });
});

describe("summary shaping", () => {
  const row = (k_kind: string | null, k_value: string, events: string, quantity: string): SummaryGroupRow => ({
    k_kind,
    k_value,
    events,
    quantity,
    first_day: "2026-12-01",
    last_day: "2026-12-03",
  });
  const input = {
    from: "2026-12-01",
    to: "2026-12-03",
    limit: 2,
    storeCount: 3,
    asOf: new Date("2026-12-03T12:00:00Z"),
    totals: { events: "9", quantity: "14" },
  };

  it("keys item rows by product, barcode or normalised description, and cuts at limit with truncated", () => {
    const body = shapeSummary({
      ...input,
      groupBy: "item",
      groups: [row("product", PRODUCT, "5", "8"), row("text", "blue umbrella", "3", "4"), row("barcode", "622", "1", "2")],
    });
    expect(body).toEqual({
      from: "2026-12-01",
      to: "2026-12-03",
      groupBy: "item",
      asOf: "2026-12-03T12:00:00.000Z",
      completeness: "received_only",
      scope: { storeCount: 3 },
      totals: { events: 9, quantity: 14 },
      rows: [
        { key: { productId: PRODUCT }, events: 5, quantity: 8, firstSeenDay: "2026-12-01", lastSeenDay: "2026-12-03" },
        {
          key: { descriptionNormalized: "blue umbrella" },
          events: 3,
          quantity: 4,
          firstSeenDay: "2026-12-01",
          lastSeenDay: "2026-12-03",
        },
      ],
      truncated: true,
      gaps: ["terminals_may_hold_unsent_events"],
    });
  });

  it.each([
    ["reason", { reason: "not_carried" }, "not_carried"],
    ["store", { storeId: STORE }, STORE],
    ["day", { day: "2026-12-02" }, "2026-12-02"],
  ] as const)("keys %s rows by that field alone", (groupBy, key, value) => {
    const body = shapeSummary({ ...input, groupBy, groups: [row(null, value, "1", "1")] });
    expect(body.rows[0]!.key).toEqual(key);
    expect(body.truncated).toBe(false);
  });

  it("an empty read is zero totals, no rows, still received_only with the gap", () => {
    const body = shapeSummary({ ...input, groupBy: "item", totals: { events: "0", quantity: "0" }, groups: [] });
    expect(body.totals).toEqual({ events: 0, quantity: 0 });
    expect(body.rows).toEqual([]);
    expect(body.completeness).toBe("received_only");
    expect(body.gaps).toEqual(["terminals_may_hold_unsent_events"]);
  });

  it("never carries an operator or terminal field", () => {
    const body = shapeSummary({ ...input, groupBy: "store", groups: [row(null, STORE, "1", "1")] });
    expect(JSON.stringify(body)).not.toMatch(/operator|terminal_id|device/);
  });

  it("refuses an item row of an unknown kind", () => {
    expect(() => shapeSummary({ ...input, groupBy: "item", groups: [row("customer", "x", "1", "1")] })).toThrow();
  });
});

describe("LostDemandController", () => {
  const proto = LostDemandController.prototype;
  const recorded = {
    id: "01930000-0000-7000-8000-0000000016c1",
    client_event_id: EVENT,
    store_id: STORE,
    reason: "not_carried" as const,
    item_kind: "text" as const,
    product_id: null,
    quantity_requested: 2,
    business_day: "2026-12-03",
    captured_at: new Date("2026-12-03T08:00:00Z"),
    received_at: new Date("2026-12-03T08:00:01Z"),
    source: "cashier_manual" as const,
  };
  const body = CaptureLostDemandSchema.parse({ ...base, reason: "not_carried", item_kind: "text", description: "blue umbrella", quantity_requested: 2 });

  function posRequest(patch: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      headers: { "idempotency-key": EVENT.toUpperCase() },
      context: { userId: "op-1", tenantId: "tenant-1", storeId: STORE, isPlatformAdmin: false, source: "token" },
      posDeviceId: "device-1",
      ...patch,
    };
  }

  function harness(kind: "created" | "recorded") {
    const capture = jest.fn().mockResolvedValue({ kind, event: recorded });
    const controller = new LostDemandController({ capture } as unknown as LostDemandService);
    const res = { status: jest.fn() };
    return { capture, controller, res };
  }

  it("takes tenant, store, operator and terminal from the principal only, and answers 201 when written", async () => {
    const { capture, controller, res } = harness("created");
    const request = posRequest();
    const out = await controller.posCaptureLostDemand(request as never, body, res as never);
    expect(capture).toHaveBeenCalledWith(
      { tenantId: "tenant-1", storeId: STORE, operatorId: "op-1", terminalId: "device-1" },
      body,
    );
    expect(res.status).toHaveBeenCalledWith(201);
    expect(out).toEqual({
      ...recorded,
      captured_at: "2026-12-03T08:00:00.000Z",
      received_at: "2026-12-03T08:00:01.000Z",
    });
    expect(request["auditMetadata"]).toEqual({
      reason: "not_carried",
      item_kind: "text",
      quantity_requested: 2,
      business_day: "2026-12-03",
      already_recorded: false,
    });
    expect(JSON.stringify(request["auditMetadata"])).not.toContain("umbrella");
  });

  it("answers 200 for an event already recorded", async () => {
    const { controller, res } = harness("recorded");
    const request = posRequest();
    await controller.posCaptureLostDemand(request as never, body, res as never);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(request["auditMetadata"]).toMatchObject({ already_recorded: true });
  });

  it.each([
    ["no terminal", { posDeviceId: undefined }],
    ["no context", { context: undefined }],
    ["no store", { context: { userId: "op-1", tenantId: "tenant-1", storeId: null, isPlatformAdmin: false, source: "token" } }],
  ])("is 401 with %s, before any write", async (_label, patch) => {
    const { capture, controller, res } = harness("created");
    await expect(controller.posCaptureLostDemand(posRequest(patch) as never, body, res as never)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(capture).not.toHaveBeenCalled();
  });

  it("is 400 validation_error when the Idempotency-Key is not the client_event_id", async () => {
    const { capture, controller, res } = harness("created");
    const request = posRequest({ headers: { "idempotency-key": "01930000-0000-7000-8000-00000000ffff" } });
    const err = await controller.posCaptureLostDemand(request as never, body, res as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({ code: "validation_error" });
    expect(capture).not.toHaveBeenCalled();
  });

  it("the summary passes the session context and audits the request and row count only", async () => {
    const summary = jest.fn().mockResolvedValue({ rows: [{}, {}] });
    const controller = new LostDemandController({ summary } as unknown as LostDemandService);
    const ctx = { userId: "u", tenantId: "tenant-1", storeId: null, isPlatformAdmin: false, source: "session" };
    const request: Record<string, unknown> = { context: ctx };
    const query = LostDemandSummaryQuerySchema.parse({ from: "2026-12-01", to: "2026-12-03", group_by: "reason" });
    await controller.consoleGetLostDemandSummary(request as never, query);
    expect(summary).toHaveBeenCalledWith({ tenantId: "tenant-1", context: ctx, query });
    expect(request["auditMetadata"]).toEqual({
      from: "2026-12-01",
      to: "2026-12-03",
      store_id: null,
      reason: null,
      group_by: "reason",
      limit: 50,
      row_count: 2,
    });
  });

  it("the summary is 401 without a tenant", async () => {
    const controller = new LostDemandController({} as LostDemandService);
    const query = LostDemandSummaryQuerySchema.parse({ from: "2026-12-01", to: "2026-12-03" });
    await expect(controller.consoleGetLostDemandSummary({ context: undefined } as never, query)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it("route metadata: POS capture guards, required idempotency and its audit action", () => {
    const handler = proto.posCaptureLostDemand;
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("api/pos/v1/catalog/lost-demand");
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([LostDemandCaptureAuthGuard, PosWriteRateLimitGuard, TenantContextGuard]);
    expect(Reflect.getMetadata(POS_WRITE_RATE_LIMIT_BUCKET_KEY, handler)).toBe("posWriteLostDemand");
    expect(Reflect.getMetadata(DEVICE_BEARER_KEY, handler)).toBe(true);
    expect(Reflect.getMetadata(IDEMPOTENT_POLICY_KEY, handler)).toBe("required");
    expect(Reflect.getMetadata(AUDITABLE_KEY, handler)).toBe("lost_demand.captured");
  });

  it("route metadata: the summary is session-only, three roles (default deny 404), audited, no-store", () => {
    const handler = proto.consoleGetLostDemandSummary;
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("api/v1/catalog/lost-demand/summary");
    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([SessionOnlyAdminGuard, TenantContextGuard, RolesGuard]);
    const roles = Reflect.getMetadata(ROLES_METADATA_KEY, handler) as unknown;
    expect(JSON.stringify(roles)).toContain("store_manager");
    expect(JSON.stringify(roles)).not.toContain("403");
    expect(Reflect.getMetadata(AUDITABLE_KEY, handler)).toBe("lost_demand.summary_read");
    expect(Reflect.getMetadata(HEADERS_METADATA, handler)).toEqual([{ name: "Cache-Control", value: "no-store" }]);
    expect(Reflect.getMetadata(IDEMPOTENT_POLICY_KEY, handler)).toBeUndefined();
  });
});
