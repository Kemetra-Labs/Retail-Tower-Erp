import {
  type ShiftControls,
  buildShiftRequest,
  chipsFor,
  classifyShift,
  openShiftsAllowed,
  shiftAskRoleOf,
  shiftCellKind,
  shiftUnavailableView,
  validateShiftAsk,
} from "@/shift-closes/ask/shiftAskLogic";
import { describe, expect, test } from "vitest";
import {
  REQUEST_ID,
  SHIFT_ID,
  STORE_A,
  STORE_B,
  apiError,
  shiftAnswerBody,
  shiftRefusalBody,
  shiftUnavailableBody,
} from "./ai-manager-shift-fixtures";

/** RT-1849: the Shift & Cash Ask panel's view model (access, chips, rules, request, outcomes, cells). */
const controls = (over: Partial<ShiftControls> = {}): ShiftControls => ({
  pickedStoreIds: [STORE_A],
  day: "today",
  date: "",
  locale: "en",
  ...over,
});
const onPage = { shiftId: SHIFT_ID, storeId: STORE_A };

describe("access", () => {
  test("owner, tenant_admin and store_manager get the panel; others and platform admins do not", () => {
    expect(shiftAskRoleOf({ active_role_code: "owner" })).toBe("owner");
    expect(shiftAskRoleOf({ active_role_code: "tenant_admin" })).toBe("tenant_admin");
    expect(shiftAskRoleOf({ active_role_code: "store_manager" })).toBe("store_manager");
    expect(shiftAskRoleOf({ active_role_code: "cashier" })).toBeNull();
    expect(
      shiftAskRoleOf({ active_role_code: "owner", user: { is_platform_admin: true } }),
    ).toBeNull();
    expect(shiftAskRoleOf(null)).toBeNull();
  });

  test("open shifts only for owner or tenant_admin with all-store access", () => {
    expect(openShiftsAllowed("owner", true)).toBe(true);
    expect(openShiftsAllowed("tenant_admin", true)).toBe(true);
    expect(openShiftsAllowed("owner", false)).toBe(false);
    expect(openShiftsAllowed("store_manager", true)).toBe(false);
  });
});

describe("chips", () => {
  const ids = (list: readonly { id: string }[]) => list.map((c) => c.id);
  test("a detail page offers the close and freshness only", () => {
    expect(ids(chipsFor(onPage, true))).toEqual(["T-S1", "T-S8"]);
  });
  test("the list offers closes and freshness, plus open shifts when allowed; never T-S7", () => {
    expect(ids(chipsFor(null, false))).toEqual(["T-S2", "T-S3", "T-S4", "T-S8"]);
    expect(ids(chipsFor(null, true))).toEqual(["T-S2", "T-S3", "T-S4", "T-S8", "T-S5", "T-S6"]);
    expect(ids(chipsFor(null, true))).not.toContain("T-S7");
  });
});

describe("validateShiftAsk", () => {
  const tpl = (templateId: "T-S2" | "T-S5" | "T-S6" | "T-S8") =>
    ({ kind: "template", templateId }) as const;
  test("a choice is required; a question over 500 characters is refused", () => {
    expect(validateShiftAsk(controls(), null, null, true).choice).toBe(
      "aiManagerShift.error.noChoice",
    );
    expect(
      validateShiftAsk(controls(), { kind: "question", question: "   " }, null, true).choice,
    ).toBe("aiManagerShift.error.noChoice");
    expect(
      validateShiftAsk(controls(), { kind: "question", question: "x".repeat(501) }, null, true)
        .choice,
    ).toBe("aiManagerShift.error.questionTooLong");
  });

  test("closes templates need explicit stores, even for a tenant-wide caller", () => {
    expect(validateShiftAsk(controls({ pickedStoreIds: [] }), tpl("T-S2"), null, true).stores).toBe(
      "aiManagerShift.error.noStore",
    );
  });

  test("an empty store list means the whole scope only for tenant-wide T-S5, T-S8 or a question", () => {
    const none = controls({ pickedStoreIds: [] });
    expect(validateShiftAsk(none, tpl("T-S5"), null, true)).toEqual({});
    expect(validateShiftAsk(none, tpl("T-S8"), null, true)).toEqual({});
    expect(validateShiftAsk(none, { kind: "question", question: "open?" }, null, true)).toEqual({});
    expect(validateShiftAsk(none, tpl("T-S8"), null, false).stores).toBe(
      "aiManagerShift.error.noStore",
    );
  });

  test("T-S6 needs exactly one store; more than 20 stores is refused", () => {
    expect(
      validateShiftAsk(controls({ pickedStoreIds: [STORE_A, STORE_B] }), tpl("T-S6"), null, true)
        .stores,
    ).toBe("aiManagerShift.error.oneStore");
    const many = Array.from({ length: 21 }, (_, i) => `s${i}`);
    expect(
      validateShiftAsk(controls({ pickedStoreIds: many }), tpl("T-S2"), null, true).stores,
    ).toBe("aiManagerShift.error.tooManyStores");
  });

  test("a chosen date must be YYYY-MM-DD", () => {
    expect(
      validateShiftAsk(controls({ day: "date", date: "15/12" }), tpl("T-S2"), null, true).date,
    ).toBe("aiManagerShift.error.date");
    expect(
      validateShiftAsk(controls({ day: "date", date: "2026-12-15" }), tpl("T-S2"), null, true),
    ).toEqual({});
  });

  test("on a detail page the scope comes from the page: only the choice is checked", () => {
    expect(validateShiftAsk(controls({ pickedStoreIds: [] }), tpl("T-S8"), onPage, false)).toEqual(
      {},
    );
  });
});

describe("buildShiftRequest", () => {
  test("a detail page sends the close and its store, no day", () => {
    expect(buildShiftRequest(controls(), { kind: "template", templateId: "T-S1" }, onPage)).toEqual(
      {
        templateId: "T-S1",
        storeIds: [STORE_A],
        shiftId: SHIFT_ID,
        locale: "en",
      },
    );
  });
  test("the list sends the picked stores and the day; a typed question is trimmed, never parsed", () => {
    expect(
      buildShiftRequest(
        controls({ pickedStoreIds: [STORE_B], day: "yesterday" }),
        { kind: "template", templateId: "T-S4" },
        null,
      ),
    ).toEqual({ templateId: "T-S4", storeIds: [STORE_B], dateRef: "yesterday", locale: "en" });
    expect(
      buildShiftRequest(
        controls({ day: "date", date: "2026-12-14", locale: "ar" }),
        { kind: "question", question: "  forced?  " },
        null,
      ),
    ).toEqual({
      question: "forced?",
      storeIds: [STORE_A],
      dateRef: { date: "2026-12-14" },
      locale: "ar",
    });
  });
});

describe("classifyShift", () => {
  test("200 bodies map to answer, refusal or unavailable; anything else is a retryable error", () => {
    expect(classifyShift({ status: 200, data: shiftAnswerBody() }).kind).toBe("answer");
    expect(
      classifyShift({
        status: 200,
        data: shiftRefusalBody("misconduct_attribution_not_supported"),
      }),
    ).toEqual({ kind: "refusal", code: "misconduct_attribution_not_supported" });
    expect(classifyShift({ status: 200, data: shiftUnavailableBody("quota_exhausted") })).toEqual({
      kind: "unavailable",
      code: "quota_exhausted",
    });
    expect(classifyShift({ status: 200, data: shiftRefusalBody("made_up") })).toEqual({
      kind: "error",
    });
    expect(classifyShift({ status: 200, data: { kind: "answer", blocks: [] } })).toEqual({
      kind: "error",
    });
  });

  test("HTTP statuses map to their own state; 404 discloses nothing", () => {
    expect(classifyShift({ status: 400, error: apiError("validation_failed") })).toEqual({
      kind: "invalid",
      requestId: REQUEST_ID,
    });
    expect(classifyShift({ status: 401 })).toEqual({ kind: "session" });
    expect(classifyShift({ status: 404, error: apiError("not_found") })).toEqual({
      kind: "denied",
    });
    expect(classifyShift({ status: 429 })).toEqual({ kind: "rate-limited" });
    expect(classifyShift({ status: 503, error: apiError("x") })).toEqual({
      kind: "error",
      requestId: REQUEST_ID,
    });
  });
});

describe("shiftUnavailableView", () => {
  test("the owner is told the quota is the cause; others see the plain copy; evidence is retryable", () => {
    expect(shiftUnavailableView("quota_exhausted", "owner")).toEqual({
      messageKey: "aiManagerShift.unavailable.quotaOwner",
      retry: false,
    });
    expect(shiftUnavailableView("quota_exhausted", "store_manager").messageKey).toBe(
      "aiManagerShift.unavailable.generic",
    );
    expect(shiftUnavailableView("evidence_unavailable", "owner").retry).toBe(true);
  });
});

describe("shiftCellKind (no arithmetic)", () => {
  const cell = (value: string | number | null, label?: string) => ({ ref: "r", value, label });
  test("a label is a state, null is Unknown (never zero), integers are counts", () => {
    expect(
      shiftCellKind(cell("shortage", "variance_direction.shortage"), "variance_direction"),
    ).toBe("state");
    expect(shiftCellKind(cell(null), "variance")).toBe("unknown");
    expect(shiftCellKind(cell(37), "sale_count")).toBe("count");
  });
  test("amounts, instants, dates and stores are recognised by name; the rest is text", () => {
    expect(shiftCellKind(cell("-12.5000"), "variance")).toBe("amount");
    expect(shiftCellKind(cell("2026-12-15T18:00:00Z"), "closed_at")).toBe("instant");
    expect(shiftCellKind(cell("2026-12-15"), "local_date")).toBe("date");
    expect(shiftCellKind(cell(STORE_A), "store")).toBe("store");
    expect(shiftCellKind(cell("EGP"), "currency")).toBe("text");
  });
});
