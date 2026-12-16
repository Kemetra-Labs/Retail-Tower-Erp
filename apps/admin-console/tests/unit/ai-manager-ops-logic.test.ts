import {
  buildOpsRequest,
  classifyOps,
  opsAskRoleOf,
  opsCellKind,
  opsChipsFor,
  opsStoreOf,
  opsUnavailableView,
  previousIntentOf,
  validateOpsAsk,
} from "@/sale-sync/ask/opsAskLogic";
import { describe, expect, test } from "vitest";
import { SALE_REF, STORE_A, opsAnswerBody, opsRefusalBody } from "./ai-manager-ops-fixtures";

/** RT-1850 logic: access, scope from the page only, the request, outcomes and figures. */
const SYNC_ALL = { kind: "sync", storeId: "", valid: true } as const;
const SYNC_ONE = { kind: "sync", storeId: STORE_A, valid: true } as const;
const SYNC_BAD = { kind: "sync", storeId: "nope", valid: false } as const;
const SALE = { kind: "sale", saleRef: SALE_REF, storeId: STORE_A } as const;
const OPS01 = { kind: "template", templateId: "OPS-01" } as const;

describe("access", () => {
  test("owner and tenant admin only; never a platform admin", () => {
    expect(opsAskRoleOf({ active_role_code: "owner" })).toBe("owner");
    expect(opsAskRoleOf({ active_role_code: "tenant_admin" })).toBe("tenant_admin");
    expect(opsAskRoleOf({ active_role_code: "store_manager" })).toBeNull();
    expect(opsAskRoleOf({ active_role_code: "cashier" })).toBeNull();
    expect(
      opsAskRoleOf({ active_role_code: "owner", user: { is_platform_admin: true } }),
    ).toBeNull();
    expect(opsAskRoleOf(null)).toBeNull();
  });
});

describe("chips", () => {
  test("sync page and sale page have their own questions; OPS-06 once answered", () => {
    expect(opsChipsFor(SYNC_ALL, false).map((c) => c.id)).toEqual(["OPS-01", "OPS-02", "OPS-05"]);
    expect(opsChipsFor(SALE, false).map((c) => c.id)).toEqual(["OPS-03", "OPS-04"]);
    expect(opsChipsFor(SALE, true).map((c) => c.id)).toEqual(["OPS-03", "OPS-04", "OPS-06"]);
  });
});

describe("scope", () => {
  test("every store only with tenant-wide access; never a malformed filter", () => {
    expect(opsStoreOf(SYNC_ALL, true)).toBeNull();
    expect(opsStoreOf(SYNC_ALL, false)).toBeUndefined();
    expect(opsStoreOf(SYNC_ONE, false)).toBe(STORE_A);
    expect(opsStoreOf(SYNC_BAD, true)).toBeUndefined();
    expect(opsStoreOf(SALE, false)).toBe(STORE_A);
  });

  test("validation names the scope and the choice", () => {
    expect(validateOpsAsk(SYNC_ALL, OPS01, true)).toEqual({});
    expect(validateOpsAsk(SYNC_ALL, OPS01, false)).toEqual({
      scope: "aiManagerOps.error.oneStore",
    });
    expect(validateOpsAsk(SYNC_BAD, OPS01, true)).toEqual({ scope: "aiManagerOps.error.filter" });
    expect(validateOpsAsk(SYNC_ONE, null, false)).toEqual({
      choice: "aiManagerOps.error.noChoice",
    });
    expect(validateOpsAsk(SYNC_ONE, { kind: "question", question: "  " }, false)).toEqual({
      choice: "aiManagerOps.error.noChoice",
    });
    expect(
      validateOpsAsk(SYNC_ONE, { kind: "question", question: "x".repeat(501) }, false),
    ).toEqual({ choice: "aiManagerOps.error.questionTooLong" });
  });
});

describe("the request", () => {
  test("period is current; the sale is always sent on a sale page; no tenant", () => {
    expect(buildOpsRequest(SYNC_ALL, OPS01, null, "en", null)).toEqual({
      templateId: "OPS-01",
      storeId: null,
      period: "current",
      locale: "en",
    });
    expect(
      buildOpsRequest(
        SALE,
        { kind: "question", question: " was it posted? " },
        STORE_A,
        "ar",
        null,
      ),
    ).toEqual({
      question: "was it posted?",
      saleRef: SALE_REF,
      storeId: STORE_A,
      period: "current",
      locale: "ar",
    });
  });

  test("OPS-06 carries what the last answer was about, and only OPS-06 does", () => {
    const sent = buildOpsRequest(
      SALE,
      { kind: "template", templateId: "OPS-03" },
      STORE_A,
      "en",
      null,
    );
    const previous = previousIntentOf(opsAnswerBody(), sent);
    expect(previous).toEqual({ templateId: "OPS-03", storeId: STORE_A, saleRef: SALE_REF });
    const why = buildOpsRequest(
      SALE,
      { kind: "template", templateId: "OPS-06" },
      STORE_A,
      "en",
      previous,
    );
    expect(why.previousIntent).toEqual(previous);
    expect(buildOpsRequest(SALE, OPS01, STORE_A, "en", previous).previousIntent).toBeUndefined();
    expect(
      buildOpsRequest(SALE, { kind: "question", question: "why?" }, STORE_A, "en", previous)
        .previousIntent,
    ).toEqual(previous);
    expect(previousIntentOf(opsAnswerBody({ templateId: "OPS-06" }), why)).toBeNull();
  });
});

describe("outcomes", () => {
  test("each documented status has its own state", () => {
    expect(classifyOps({ status: 200, data: opsAnswerBody() }).kind).toBe("answer");
    expect(
      classifyOps({ status: 200, data: opsRefusalBody("write_action_not_supported") }),
    ).toEqual({
      kind: "refusal",
      code: "write_action_not_supported",
    });
    expect(classifyOps({ status: 200, data: opsRefusalBody("made_up") }).kind).toBe("error");
    expect(
      classifyOps({ status: 200, data: { kind: "unavailable", code: "not_entitled" } }),
    ).toEqual({
      kind: "unavailable",
      code: "not_entitled",
    });
    expect(
      classifyOps({
        status: 400,
        error: { error: { code: "validation_error", request_id: "r1" } },
      }),
    ).toEqual({ kind: "invalid", requestId: "r1" });
    expect(classifyOps({ status: 401 }).kind).toBe("session");
    expect(classifyOps({ status: 404 }).kind).toBe("denied");
    expect(classifyOps({ status: 429 }).kind).toBe("rate-limited");
    for (const status of [403, 409, 425, 500, 503])
      expect(classifyOps({ status }).kind).toBe("error");
  });

  test("unavailable copy tells only the owner the cause", () => {
    expect(opsUnavailableView("quota_exhausted", "owner").messageKey).toBe(
      "aiManagerOps.unavailable.quotaOwner",
    );
    expect(opsUnavailableView("quota_exhausted", "tenant_admin").messageKey).toBe(
      "aiManagerOps.unavailable.generic",
    );
    expect(opsUnavailableView("evidence_unavailable", "owner")).toEqual({
      messageKey: "aiManagerOps.error.generic",
      retry: true,
    });
  });
});

describe("figures", () => {
  test("a missing value is Unknown, never zero; labels, money and untrusted text are kept apart", () => {
    const r = "x";
    expect(opsCellKind({ ref: r, value: null }, "pending_count")).toBe("unknown");
    expect(opsCellKind({ ref: r, value: null, label: "unknown_state" }, "sync_status")).toBe(
      "state",
    );
    expect(opsCellKind({ ref: r, value: "SINV-1", untrusted: true }, "erp_sale_document_ref")).toBe(
      "untrusted",
    );
    expect(opsCellKind({ ref: r, value: "10.00", currency: "EGP" }, "pos_total")).toBe("money");
    expect(opsCellKind({ ref: r, value: 4 }, "pending_count")).toBe("count");
    expect(opsCellKind({ ref: r, value: "2026-12-16T08:00:00Z" }, "last_posted_at")).toBe(
      "instant",
    );
    expect(opsCellKind({ ref: r, value: "E_TILL" }, "till_error_code")).toBe("text");
    expect(opsCellKind({ ref: r, value: "source" }, "as_of_kind")).toBe("code");
  });
});
