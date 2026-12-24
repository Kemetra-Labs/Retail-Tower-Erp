import {
  canSetProductPrice,
  isSamePrice,
  mapPriceWriteError,
  priceAmountOf,
  priceProblem,
} from "@/catalog-core/productPriceLogic";
import { auditActionLabelKey } from "@/lib/auditActionLabel";
import type { AuditRow } from "@/lib/useAuditSearch";
import { describe, expect, test } from "vitest";

/** RTV-124 the pure rules of the default price form. */
const egp = (amount: string) => ({ amount, currencyCode: "EGP" });
const failure = (status: number, code?: string) =>
  mapPriceWriteError({ op: "update", status, code, requestId: "r1" });

describe("who is offered it", () => {
  test.each([
    ["owner", "all", true],
    ["tenant_admin", "all", true],
    ["tenant_admin", "specific", false],
    ["owner", undefined, false],
    ["store_manager", "all", false],
    ["store_manager", "specific", false],
    [null, "all", false],
  ] as const)("%s with %s stores: %s", (role, access, may) => {
    expect(canSetProductPrice(role, access)).toBe(may);
  });
});

describe("the typed price", () => {
  test.each([
    [" 120.50 ", "120.50"],
    ["١٢٠٫٥", "120.5"],
    ["۱۲", "12"],
    ["007.10", "7.10"],
    ["0.5", "0.5"],
    ["000", "0"],
  ])("%s is sent as %s", (typed, amount) => {
    expect(priceAmountOf(typed)).toBe(amount);
  });
  test.each([
    ["", "required"],
    ["  ", "required"],
    ["abc", "format"],
    ["1,250", "format"],
    ["-5", "format"],
    ["1e3", "format"],
    ["12.", "format"],
    ["1.23456", "format"],
    ["1234567890123456", "format"],
    ["0", "positive"],
    ["0.00", "positive"],
    ["12.345", "precision"],
  ])("%s: %s", (typed, problem) => {
    expect(priceProblem(typed, "EGP")).toBe(`catalog.price.error.${problem}`);
  });
  test.each(["12", "12.5", "12.50", "12.5000", "0.01", "١٢٫٥"])("%s can be sent", (typed) => {
    expect(priceProblem(typed, "EGP")).toBeUndefined();
  });
  test("the decimals of another currency are the server's to judge", () => {
    expect(priceProblem("1.125", "KWD")).toBeUndefined();
  });
  test("the same exact price, however it is written; a large one is never rounded", () => {
    expect(isSamePrice(egp("120.5000"), egp("120.5"))).toBe(true);
    expect(isSamePrice(egp("120.5000"), egp("120.51"))).toBe(false);
    expect(isSamePrice(egp("90071992547409.93"), egp("90071992547409.92"))).toBe(false);
    expect(isSamePrice(null, egp("1"))).toBe(false);
  });
});

describe("a refused write", () => {
  test("the price itself returns to the field", () => {
    expect(failure(422, "price_not_allowed")).toEqual({
      kind: "price",
      messageKey: "catalog.price.error.refused",
    });
  });
  test.each([
    [422, "currency_not_allowed", "catalog.price.error.currency"],
    [409, "pricing_authority_not_legacy", "catalog.price.error.movedToPricing"],
    [422, "something_new", "catalog.write.error.conflict"],
    [404, "not_found", "catalog.write.error.notFound"],
    [400, "validation_error", "catalog.price.error.rejected"],
  ])("%s %s is a line with the request id", (status, code, messageKey) => {
    expect(failure(status, code)).toMatchObject({ kind: "banner", messageKey, requestId: "r1" });
  });
  test.each([500, 502, 504])("%s: the price may have been written", (status) => {
    expect(failure(status)).toEqual({ kind: "unsure", requestId: "r1" });
  });
  test("stale and retired keep their own states", () => {
    expect(failure(409, "stale_write").kind).toBe("stale");
    expect(failure(409, "product_retired").kind).toBe("retired");
  });
});

test("the audit row of a price change is named", () => {
  const row = { action: "catalog.product.price.set" } as AuditRow;
  expect(auditActionLabelKey(row)).toBe("audit.action.productPriceSet");
});
