/**
 * RTV-143 — unit checks of the not-selling read's JavaScript side (no database): the query schema and the keyset cursor.
 * The rule and the order are applied in SQL and are proven against real Postgres in
 * `not-selling.http.integration.spec.ts`.
 */
import {
  NotSellingCursorError,
  decodeNotSellingCursor,
  encodeNotSellingCursor,
  type NotSellingCursorBinding,
  type NotSellingKeyset,
} from "../../../src/inventory/not-selling/not-selling.cursor";
import { ConsoleNotSellingQuerySchema } from "../../../src/inventory/not-selling/not-selling.query";

const TENANT = "0a000000-0000-7000-8000-000000000001";
const STORE = "0a000000-0000-7000-8000-00000000a5a1";
const PRODUCT = "0a000000-0000-7000-8000-000001430001";

const BINDING: NotSellingCursorBinding = { tenantId: TENANT, storeId: null };
const KEYSET: NotSellingKeyset = { stateRank: 1, sinceKey: "2026-09-01T10:00:00.000001Z", storeId: STORE, productId: PRODUCT };

const forged = (over: Record<string, unknown>): string => {
  const real = JSON.parse(Buffer.from(encodeNotSellingCursor(BINDING, KEYSET), "base64url").toString("utf8")) as object;
  return Buffer.from(JSON.stringify({ ...real, ...over }), "utf8").toString("base64url");
};

describe("RTV-143 ConsoleNotSellingQuerySchema", () => {
  it.each([
    [{}, true],
    [{ limit: "1" }, true],
    [{ limit: "100" }, true],
    [{ store_id: STORE.toUpperCase() }, true],
    [{ cursor: "abc_-1" }, true],
    [{ limit: "0" }, false],
    [{ limit: "101" }, false],
    [{ limit: "-1" }, false],
    [{ limit: "1.5" }, false],
    [{ limit: ["5", "6"] }, false],
    [{ store_id: "x" }, false],
    [{ cursor: "" }, false],
    [{ cursor: "a b" }, false],
    [{ cursor: "a".repeat(1025) }, false],
    [{ days: "30" }, false],
  ])("%j → %s", (query, accepted) => {
    expect(ConsoleNotSellingQuerySchema.safeParse(query).success).toBe(accepted);
  });

  it("lower-cases store_id", () => {
    expect(ConsoleNotSellingQuerySchema.parse({ store_id: STORE.toUpperCase() }).store_id).toBe(STORE);
  });
});

describe("RTV-143 the keyset cursor", () => {
  it("round-trips, to the microsecond", () => {
    expect(decodeNotSellingCursor(BINDING, encodeNotSellingCursor(BINDING, KEYSET))).toEqual(KEYSET);
  });

  it.each([
    ["another tenant", { tenantId: "0b000000-0000-7000-8000-000000000001", storeId: null }],
    ["another store filter", { tenantId: TENANT, storeId: STORE }],
  ])("is refused for %s", (_name, binding) => {
    expect(() => decodeNotSellingCursor(binding, encodeNotSellingCursor(BINDING, KEYSET))).toThrow(NotSellingCursorError);
  });

  it.each([
    ["another operation", { op: "reorder_suggestions" }],
    ["a rank out of range", { rank: 2 }],
    ["a time that is not one", { since: "2026-13-01T10:00:00.000000Z" }],
    ["a day the month lacks", { since: "2026-02-30T10:00:00.000000Z" }],
    ["a time without microseconds", { since: "2026-09-01T10:00:00Z" }],
    ["a store that is no UUID", { store: "x" }],
    ["an extra key", { extra: 1 }],
  ])("is refused with %s (400, never a database error)", (_name, over) => {
    expect(() => decodeNotSellingCursor(BINDING, forged(over))).toThrow(NotSellingCursorError);
  });
});
