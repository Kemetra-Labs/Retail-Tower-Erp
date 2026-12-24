import type { CountVarianceLine } from "@/lib/count-session-queries";
import { canUseSaleSyncOps } from "@/sales-core/saleSyncLogic";
import {
  type ObservationDraft,
  boundaryKey,
  buildApproveCommand,
  buildObservation,
  canApprove,
  canCancel,
  canCapture,
  canOpenRefusedSales,
  classifyCountResult,
  countStateKey,
  deviceReasonKey,
  erpChangeKey,
  erpChangeNotice,
  flagKey,
  hasReview,
  isErpState,
  isSelfApproved,
  isStaleLine,
  linesChangingErp,
  mergeObservations,
  needsAcknowledgement,
  pendingAcknowledgements,
  refusalKey,
  settlesAttempt,
  tookPart,
  validateObservation,
  warehouseReasonKey,
} from "@/stock-core/countLogic";
import { describe, expect, test } from "vitest";

const P1 = "0190f000-0000-7000-8000-0000000009a1";
const P2 = "0190f000-0000-7000-8000-0000000009a2";
const P3 = "0190f000-0000-7000-8000-0000000009a3";

function line(productId: string, overrides: Partial<CountVarianceLine> = {}): CountVarianceLine {
  return {
    productId,
    lineVersion: "1",
    erpChange: null,
    stockingUnit: "kg",
    expectedQuantity: "10.0000",
    countedQuantity: "7.0000",
    varianceQuantity: "-3.0000",
    flags: [],
    acknowledgementRequired: false,
    acknowledgement: null,
    refusal: null,
    erpChange: null,
    observations: [],
    ...overrides,
  };
}
const flagged = (id: string, version = "1") =>
  line(id, { lineVersion: version, flags: ["divergence"], acknowledgementRequired: true });

describe("states", () => {
  test("counting starts after the cut (RTV-37); submitted onward review; ERP states are server-set", () => {
    expect(canCapture("open")).toBe(false);
    expect(canCapture("cut_taken")).toBe(true);
    expect(canCapture("submitted")).toBe(false);
    expect(hasReview("open")).toBe(false);
    expect(hasReview("submitted")).toBe(true);
    expect(hasReview("cancelled")).toBe(false);
    expect(canCancel("submitted")).toBe(true);
    expect(canCancel("approved")).toBe(false);
    expect(isErpState("posting")).toBe(true);
    expect(isErpState("approved")).toBe(false);
  });

  test("an unknown code reads as Unknown, never as a raw code", () => {
    expect(countStateKey("brand_new")).toBe("counts.value.unknown");
    expect(flagKey("brand_new")).toBe("counts.value.unknown");
    expect(refusalKey("brand_new", true)).toBe("counts.value.unknown");
    // RTV-37: a product skipped because its stock moved during the count says so.
    expect(refusalKey("count_line_movement_unclear", true)).toBe(
      "counts.refusal.count_line_movement_unclear",
    );
    // After review a recount is no longer possible, so the text only offers a new count.
    expect(refusalKey("count_line_movement_unclear", false)).toBe(
      "counts.refusal.count_line_movement_unclear.closed",
    );
    expect(countStateKey("needs_attention")).toBe("counts.state.needs_attention");
  });
});

describe("capture validation", () => {
  const draft: ObservationDraft = {
    productId: P1,
    locationId: "0190f000-0000-7000-8000-0000000009b1",
    inventoryStatus: "sellable",
    quantity: "7.5",
    unit: "kg",
  };

  test("a valid draft has no errors and builds the strict observation", () => {
    expect(validateObservation(draft)).toEqual({});
    expect(buildObservation({ ...draft, quantity: " 7.5 ", unit: " kg " })).toEqual({
      productId: P1,
      locationId: draft.locationId,
      inventoryStatus: "sellable",
      countedQuantity: "7.5",
      stockingUnit: "kg",
    });
  });

  test.each(["", "-1", "1.23456", "abc", "1e3", "1,5"])("quantity %j is refused", (quantity) => {
    expect(validateObservation({ ...draft, quantity }).quantity).toBe(
      "counts.capture.error.quantity",
    );
  });

  test("zero is a valid count (a shelf can be empty)", () => {
    expect(validateObservation({ ...draft, quantity: "0" })).toEqual({});
  });

  test("product, location and unit are required; the unit is at most 32 characters", () => {
    const errors = validateObservation({ ...draft, productId: "", locationId: "", unit: " " });
    expect(Object.keys(errors).sort()).toEqual(["location", "product", "unit"]);
    expect(validateObservation({ ...draft, unit: "x".repeat(33) }).unit).toBeDefined();
  });

  test("the built observation never carries tenant, store or actor", () => {
    expect(Object.keys(buildObservation(draft)).sort()).toEqual([
      "countedQuantity",
      "inventoryStatus",
      "locationId",
      "productId",
      "stockingUnit",
    ]);
  });
});

describe("acknowledgement and approval gating", () => {
  test("a flagged line needs an acknowledgement; a refused line can never be acknowledged", () => {
    expect(needsAcknowledgement(flagged(P1))).toBe(true);
    expect(needsAcknowledgement(line(P1))).toBe(false);
    const refused = line(P1, {
      flags: ["unmapped"],
      acknowledgementRequired: true,
      refusal: { code: "count_line_unmapped", message: "x" },
    });
    expect(needsAcknowledgement(refused)).toBe(false);
  });

  test("an acknowledgement counts only for the exact line version it was given for", () => {
    const lines = [flagged(P1, "2")];
    expect(pendingAcknowledgements(lines, { [P1]: "2" })).toEqual([]);
    expect(pendingAcknowledgements(lines, { [P1]: "1" })).toHaveLength(1);
  });

  test("approve needs every page loaded, at least one line and every flagged line acknowledged", () => {
    const lines = [flagged(P1), line(P2)];
    expect(canApprove(lines, false, { [P1]: "1" })).toBe(false);
    expect(canApprove([], true, {})).toBe(false);
    expect(canApprove(lines, true, {})).toBe(false);
    expect(canApprove(lines, true, { [P1]: "1" })).toBe(true);
  });

  test("the approve command lists one acknowledgement per flagged line with its version", () => {
    const lines = [flagged(P1, "3"), line(P2), flagged(P3, "5")];
    expect(buildApproveCommand(lines, { [P1]: "3", [P3]: "5", [P2]: "1" })).toEqual({
      acknowledgements: [
        { productId: P1, lineVersion: "3" },
        { productId: P3, lineVersion: "5" },
      ],
    });
    expect(buildApproveCommand([line(P2)], {})).toEqual({ acknowledgements: [] });
  });
});

describe("approver and self-approval", () => {
  const session = { counterIds: ["u2"], submittedBy: "u3" };
  test("tookPart is advisory: a counter or the submitter, never an unknown viewer", () => {
    expect(tookPart(session, "u2")).toBe(true);
    expect(tookPart(session, "u3")).toBe(true);
    expect(tookPart(session, "u9")).toBe(false);
    expect(tookPart(session, null)).toBe(false);
  });

  test("self-approved only when the server says so", () => {
    expect(isSelfApproved({ approval: null })).toBe(false);
    expect(
      isSelfApproved({
        approval: {
          approvedBy: "u2",
          approvedAt: "2026-11-16T09:00:00Z",
          policy: "small_merchant_exception",
          selfApproved: true,
        },
      }),
    ).toBe(true);
    expect(
      isSelfApproved({
        approval: {
          approvedBy: "u9",
          approvedAt: "2026-11-16T09:00:00Z",
          policy: "strict_separation",
          selfApproved: false,
        },
      }),
    ).toBe(false);
  });
});

describe("write outcome", () => {
  const body = (code: string) => ({ error: { code, message: "words", request_id: "r1" } });

  test("200 and 201 are ok and carry the data", () => {
    expect(classifyCountResult({ status: 201, data: { id: "s" } })).toEqual({
      kind: "ok",
      data: { id: "s" },
    });
    expect(classifyCountResult({ status: 200 }).kind).toBe("ok");
  });

  test("a typed 409 selects its catalog message and keeps the code and request id", () => {
    const out = classifyCountResult({ status: 409, error: body("count_cut_barrier_not_met") });
    expect(out).toMatchObject({
      kind: "rejected",
      messageKey: "counts.error.cutBlocked",
      code: "count_cut_barrier_not_met",
      requestId: "r1",
    });
  });

  test.each([
    ["count_session_not_in_state", "counts.error.notInState"],
    ["count_tracked_product_refused", "counts.error.trackedRefused"],
    ["count_scope_in_use", "counts.error.scopeInUse"],
    ["count_approver_conflict", "counts.error.approverConflict"],
    ["count_flagged_line_not_acknowledged", "counts.error.notAcknowledged"],
    ["count_line_version_stale", "counts.error.lineStale"],
    ["idempotency_key_conflict", "counts.error.keyConflict"],
    ["some_future_code", "counts.error.conflict"],
  ])("409 %s reads as %s", (code, key) => {
    expect(classifyCountResult({ status: 409, error: body(code) })).toMatchObject({
      messageKey: key,
    });
  });

  test("other statuses never show the server's words", () => {
    expect(classifyCountResult({ status: 403 })).toMatchObject({
      messageKey: "counts.error.forbidden",
    });
    expect(classifyCountResult({ status: 404 })).toMatchObject({
      messageKey: "counts.error.notFound",
    });
    expect(classifyCountResult({ status: 500 })).toMatchObject({
      messageKey: "counts.error.generic",
    });
    expect(classifyCountResult({ status: 429, retryAfter: 9 })).toMatchObject({
      messageKey: "counts.error.rateLimited",
      retryAfter: 9,
    });
  });

  test("a stale line is recognised so the lines can be re-read", () => {
    expect(
      isStaleLine(classifyCountResult({ status: 409, error: body("count_line_version_stale") })),
    ).toBe(true);
    expect(isStaleLine({ kind: "failed" })).toBe(false);
  });

  test("a lost answer, a 429 and a 5xx keep the Idempotency-Key; a terminal answer settles it", () => {
    expect(settlesAttempt({ kind: "ok", data: undefined })).toBe(true);
    expect(settlesAttempt(classifyCountResult({ status: 409, error: body("x") }))).toBe(true);
    expect(settlesAttempt(classifyCountResult({ status: 400 }))).toBe(true);
    expect(settlesAttempt({ kind: "failed" })).toBe(false);
    expect(settlesAttempt(classifyCountResult({ status: 429 }))).toBe(false);
    expect(settlesAttempt(classifyCountResult({ status: 425 }))).toBe(false);
    expect(settlesAttempt(classifyCountResult({ status: 503 }))).toBe(false);
  });
});

describe("Count Cut blockers and owner-only refusal", () => {
  test("a cut refusal keeps the server's devices and warehouses, only when well formed", () => {
    const details = {
      devices: [{ deviceId: "d1", reason: "queue_pending" }],
      warehouses: [{ warehouseRef: "Stores - RT", reason: "import_not_past_cut" }],
    };
    const out = classifyCountResult({
      status: 409,
      error: { error: { code: "count_cut_barrier_not_met", message: "m", details } },
    });
    expect(out).toMatchObject({ blockers: details });
    const bare = classifyCountResult({
      status: 409,
      error: { error: { code: "count_cut_barrier_not_met", message: "m" } },
    });
    expect(bare).toMatchObject({ blockers: undefined });
    const malformed = classifyCountResult({
      status: 409,
      error: {
        error: { code: "count_cut_barrier_not_met", message: "m", details: { devices: 1 } },
      },
    });
    expect(malformed).toMatchObject({ blockers: undefined });
    // Other 409 codes never carry blockers.
    expect(
      classifyCountResult({
        status: 409,
        error: { error: { code: "count_scope_in_use", details } },
      }),
    ).toMatchObject({ blockers: undefined });
  });

  test("every blocker reason has catalog copy; an unknown one reads as Unknown", () => {
    for (const r of ["no_heartbeat", "stale_heartbeat", "queue_unknown", "queue_pending"]) {
      expect(deviceReasonKey(r)).toBe(`counts.cut.device.${r}`);
    }
    expect(deviceReasonKey("new")).toBe("counts.value.unknown");
    expect(warehouseReasonKey("import_not_past_cut")).toBe(
      "counts.cut.warehouse.import_not_past_cut",
    );
    expect(warehouseReasonKey("new")).toBe("counts.value.unknown");
  });

  test("the typed owner-only 403 selects its own message", () => {
    expect(
      classifyCountResult({
        status: 403,
        error: { error: { code: "count_self_approval_owner_only", message: "m" } },
      }),
    ).toMatchObject({
      messageKey: "counts.error.ownerOnly",
      code: "count_self_approval_owner_only",
    });
    expect(classifyCountResult({ status: 403 })).toMatchObject({
      messageKey: "counts.error.forbidden",
    });
  });
});

describe("a later observation replaces the same position", () => {
  const obs = (productId: string, locationId: string, inventoryStatus: string, q: string) => ({
    productId,
    locationId,
    inventoryStatus,
    countedQuantity: q,
  });

  test("recounting a position takes the old row's place, never a second row", () => {
    const first = [obs(P1, "L1", "sellable", "5"), obs(P2, "L1", "sellable", "2")];
    const merged = mergeObservations(first, [obs(P1, "L1", "sellable", "7")]);
    expect(merged).toEqual([obs(P1, "L1", "sellable", "7"), obs(P2, "L1", "sellable", "2")]);
  });

  test("a new position (another location or status) is appended", () => {
    const merged = mergeObservations(
      [obs(P1, "L1", "sellable", "5")],
      [obs(P1, "L2", "sellable", "1"), obs(P1, "L1", "damaged", "1")],
    );
    expect(merged).toHaveLength(3);
  });
});

describe("activation refusals (RT-1423)", () => {
  const STORE = "0190f000-0000-7000-8000-0000000007a1";
  const unmet = [
    { code: "connector_not_seen", storeId: null, message: "server words" },
    { code: "store_warehouse_unmapped", storeId: STORE, message: "server words" },
  ];
  const body = (code: string, details?: unknown) => ({
    error: { code, message: "words", request_id: "r1", details },
  });

  test("readiness_unmet keeps every unmet entry", () => {
    const out = classifyCountResult({
      status: 409,
      error: body("count_sessions_readiness_unmet", {
        boundary: "connector_not_seen",
        storeId: null,
        unmet,
      }),
    });
    expect(out).toMatchObject({
      kind: "rejected",
      messageKey: "counts.error.readinessUnmet",
      code: "count_sessions_readiness_unmet",
      unmet,
    });
  });

  test("malformed readiness details are dropped, never half-shown", () => {
    for (const details of [
      undefined,
      { unmet: "x" },
      { unmet: [{ code: 3, storeId: null }] },
      { unmet: [{ code: "no_live_store", storeId: 7 }] },
    ]) {
      const out = classifyCountResult({
        status: 409,
        error: body("count_sessions_readiness_unmet", details),
      });
      expect(out).toMatchObject({ messageKey: "counts.error.readinessUnmet", unmet: undefined });
    }
  });

  test("a time zone refusal carries its details only when they are well formed (RTV-44)", () => {
    const refusal = (details: unknown) =>
      classifyCountResult({
        status: 409,
        error: { error: { code: "count_timezone_not_ready", message: "x", details } },
      });
    const details = {
      reason: "zones_differ",
      storeTimezone: "UTC",
      siteTimezone: "Africa/Cairo",
      retryAt: null,
    };
    expect(refusal(details)).toMatchObject({
      messageKey: "counts.error.timezoneNotReady",
      zones: details,
    });
    for (const bad of [undefined, null, {}, { reason: 3, storeTimezone: "UTC" }]) {
      expect(refusal(bad)).toMatchObject({
        messageKey: "counts.error.timezoneNotReady",
        zones: undefined,
      });
    }
  });

  test("the open refusal and the legacy-writer refusal have their own messages", () => {
    expect(classifyCountResult({ status: 409, error: body("count_sessions_open") })).toMatchObject({
      messageKey: "counts.error.sessionsOpen",
    });
    expect(
      classifyCountResult({ status: 409, error: body("count_sessions_active") }),
    ).toMatchObject({
      messageKey: "counts.error.legacyBlocked",
    });
  });

  test.each([
    ["no_live_store", "counts.boundary.no_live_store"],
    ["store_warehouse_unmapped", "counts.boundary.store_warehouse_unmapped"],
    ["store_barrier_unprovable", "counts.boundary.store_barrier_unprovable"],
    ["connector_not_seen", "counts.boundary.connector_not_seen"],
    ["connector_version_unlisted", "counts.boundary.connector_version_unlisted"],
    ["erp_back_dated_role_unverified", "counts.boundary.erp_back_dated_role_unverified"],
    ["erp_timezone_unreported", "counts.boundary.erp_timezone_unreported"],
    ["erp_timezone_unrecognised", "counts.boundary.erp_timezone_unrecognised"],
    ["store_timezone_mismatch", "counts.boundary.store_timezone_mismatch"],
    ["a_future_boundary", "counts.value.unknown"],
  ])("boundary %s reads as %s", (code, key) => {
    expect(boundaryKey(code)).toBe(key);
  });
});

test.each(["owner", "tenant_admin", "store_manager", "cashier", null])(
  "%s may open the refused sales exactly where the page allows it (RTV-38)",
  (role) => {
    expect(canOpenRefusedSales(role)).toBe(canUseSaleSyncOps(role));
  },
);

describe("what approving changes in ERPNext (RTV-41)", () => {
  type Change = NonNullable<CountVarianceLine["erpChange"]>;
  const changing = (quantity: string | null, reasons: Change["reasons"], variance = "0.000000") =>
    line(P1, { varianceQuantity: variance, erpChange: { quantity, reasons } });

  test("a count that agrees can still raise or lower ERPNext's stock", () => {
    expect(erpChangeNotice(changing("2.000000", ["hand_movements"]))).toEqual({
      kind: "up",
      quantity: "2.000000",
      agrees: true,
    });
    expect(erpChangeNotice(changing("-2.000000", ["switch_difference"]))).toEqual({
      kind: "down",
      quantity: "2.000000",
      agrees: true,
    });
  });

  test("a change that is not the variance is said, one that is the variance is not", () => {
    expect(erpChangeNotice(changing("-5", ["variance", "hand_movements"], "-3"))).toEqual({
      kind: "down",
      quantity: "5",
      agrees: false,
    });
    expect(erpChangeNotice(changing("-3", ["variance"], "-3"))).toBeNull();
    expect(erpChangeNotice(changing("-3", ["variance", "hand_movements"], "-3"))).toBeNull();
    expect(erpChangeNotice(line(P1))).toBeNull();
  });

  test("zero, not known, and an API that sends no field", () => {
    expect(erpChangeNotice(changing("0.000000", ["hand_movements"]))).toEqual({
      kind: "no-net-change",
    });
    expect(erpChangeNotice(changing("0.000000", ["variance"], "-3"))).toEqual({
      kind: "unchanged",
    });
    expect(erpChangeNotice(changing(null, ["open_divergence"]))).toEqual({ kind: "unknown" });
    // A store with no anchor: ERPNext may move by something else than the variance, so it is said.
    expect(erpChangeNotice(changing(null, ["variance"], "-3"))).toEqual({ kind: "unknown" });
    expect(erpChangeNotice({ ...line(P1), erpChange: undefined as never })).toBeNull();
  });

  test("each notice has its words, and only real or unknown changes are counted", () => {
    expect(erpChangeKey({ kind: "up", quantity: "1", agrees: true })).toBe(
      "counts.erpChange.agreesUp",
    );
    expect(erpChangeKey({ kind: "up", quantity: "1", agrees: false })).toBe("counts.erpChange.up");
    expect(erpChangeKey({ kind: "down", quantity: "1", agrees: true })).toBe(
      "counts.erpChange.agreesDown",
    );
    expect(erpChangeKey({ kind: "down", quantity: "1", agrees: false })).toBe(
      "counts.erpChange.down",
    );
    expect(erpChangeKey({ kind: "unchanged" })).toBe("counts.erpChange.unchanged");
    expect(erpChangeKey({ kind: "unknown" })).toBe("counts.erpChange.unknown");
    expect(erpChangeKey({ kind: "no-net-change" })).toBe("counts.erpChange.noNetChange");
    expect(
      linesChangingErp([
        changing("2", ["hand_movements"]),
        changing(null, ["open_divergence"]),
        changing("0", ["hand_movements"]),
        changing("-3", ["variance"], "-3"),
        line(P1),
      ]),
    ).toBe(2);
  });
});
