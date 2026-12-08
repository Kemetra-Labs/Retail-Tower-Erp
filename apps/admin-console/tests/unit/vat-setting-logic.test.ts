import {
  applyStatusKey,
  classifyPublish,
  classifyRead,
  keepsKey,
  reasonValid,
  vatSettingViewFor,
} from "@/vat-setting/vatSettingLogic";
import { describe, expect, test } from "vitest";

/** RT-1694: the VAT switch's pure helpers (roles, read and publish answers). */
const setting = {
  tenantId: "t",
  vatRegistered: true,
  latestRevisionId: null,
  latestRevision: null,
  apply: { status: "pending", appliedAt: null, failureCode: null },
};

describe("roles", () => {
  test("owner manages, tenant_admin views, anyone else nothing", () => {
    expect(vatSettingViewFor("owner")).toBe("manage");
    expect(vatSettingViewFor("tenant_admin")).toBe("view");
    for (const role of ["store_manager", "cashier", null, undefined]) {
      expect(vatSettingViewFor(role)).toBeUndefined();
    }
  });
});

describe("read", () => {
  test("200 with the shape is ok; 404 unavailable; anything else an error", () => {
    expect(classifyRead({ status: 200, data: setting }).kind).toBe("ok");
    expect(classifyRead({ status: 404 }).kind).toBe("unavailable");
    expect(classifyRead({ status: 200, data: {} })).toEqual({
      kind: "error",
      status: 0,
      requestId: undefined,
    });
    expect(classifyRead({ status: 401 })).toMatchObject({ kind: "error", status: 401 });
  });

  test("apply status labels; an unknown status has none", () => {
    expect(applyStatusKey("applied")).toBe("vatSetting.apply.applied");
    expect(applyStatusKey("later")).toBeUndefined();
  });
});

describe("publish", () => {
  const err = (code: string) => ({ error: { code, message: "m", request_id: "r1" } });
  test.each([
    [{ status: 201, data: setting }, "saved"],
    [{ status: 201, data: {} }, "failed"],
    [{ status: 409, error: err("vat_setting_changed_concurrently") }, "changed"],
    [{ status: 409, error: err("idempotency_key_conflict") }, "rejected"],
    [{ status: 422, error: err("vat_setting_unchanged") }, "unchanged"],
    [{ status: 403, error: err("owner_required") }, "ownerRequired"],
    [{ status: 403, error: err("origin_rejected") }, "forbidden"],
    [{ status: 404 }, "unavailable"],
    [{ status: 401 }, "sessionExpired"],
    [{ status: 425 }, "inProgress"],
    [{ status: 429, retryAfter: 7 }, "rateLimited"],
    [{ status: 400, error: err("validation_error") }, "rejected"],
    [{ status: 503 }, "failed"],
  ])("%o → %s", (res, kind) => {
    expect(classifyPublish(res).kind).toBe(kind);
  });

  test("only an answer that may have landed keeps the key", () => {
    expect(keepsKey({ kind: "failed" })).toBe(true);
    expect(keepsKey({ kind: "inProgress" })).toBe(true);
    expect(keepsKey({ kind: "rateLimited" })).toBe(true);
    expect(keepsKey({ kind: "unchanged" })).toBe(false);
    expect(keepsKey({ kind: "saved", setting: setting as never })).toBe(false);
  });

  test("a reason is 1 to 200 characters once trimmed", () => {
    expect(reasonValid("  ")).toBe(false);
    expect(reasonValid("ok")).toBe(true);
    expect(reasonValid("x".repeat(200))).toBe(true);
    expect(reasonValid("x".repeat(201))).toBe(false);
  });
});
