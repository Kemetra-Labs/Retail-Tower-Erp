import { describe, expect, test } from "vitest";
import { reasonKey } from "../../src/sales-core/saleSyncLogic";

describe("sale-sync reasons in words (RT-1805)", () => {
  test.each([
    ["auth_invalid", "saleSync.reason.authInvalid"],
    ["forbidden", "saleSync.reason.forbidden"],
    ["reconnect_auth_failure", "saleSync.reason.reconnectAuthFailure"],
    ["validation_failure", "saleSync.reason.validation"],
    ["transient_5xx", "saleSync.reason.transient"],
  ])("%s reads as %s", (code, key) => expect(reasonKey(code)).toBe(key));
  test("a label outside the worker's set has no sentence (shown as its code)", () => {
    expect(reasonKey("validation_error")).toBeNull();
    expect(reasonKey("toString")).toBeNull();
  });
});
