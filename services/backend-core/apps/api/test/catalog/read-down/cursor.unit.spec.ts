/**
 * cursor.unit.spec.ts — RT-386 Docker-free coverage for the opaque read-down
 * cursor codec (`read-down.cursor.ts`).
 *
 * A decoded cursor body is only ever a JSON object. Any other JSON value
 * (`null`, a primitive, an array) is malformed and must surface as
 * `ReadDownCursorError`, which the controller maps to the non-disclosing 404
 * (FR-024). Before RT-386, the JSON text `null` (base64url `bnVsbA`) threw a
 * TypeError that escaped as HTTP 500.
 */
import {
  comparePositions,
  decodeCursor,
  encodeCursor,
  ReadDownCursorError,
} from "../../../src/catalog/read-down/read-down.cursor";

const TENANT = "0a000000-0000-7000-8000-0000000000a1";
const STORE = "0a000000-0000-7000-8000-0000000000b1";
const OTHER = "0a000000-0000-7000-8000-0000000000ff";

/** base64url of a raw JSON text, as a hand-crafted token. */
const token = (json: string): string => Buffer.from(json, "utf8").toString("base64url");

describe("read-down cursor codec (RT-386)", () => {
  it("round-trips a cursor position in its own scope", () => {
    const encoded = encodeCursor({ tenantId: TENANT, storeId: STORE, xid: "731", sequence: "42" });
    expect(decodeCursor(encoded, TENANT, STORE)).toEqual({
      tenantId: TENANT,
      storeId: STORE,
      xid: "731",
      sequence: "42",
    });
  });

  it("keeps a 64-bit sequence and an unsigned 64-bit xid as the exact decimal strings", () => {
    const sequence = "9223372036854775807";
    const xid = "18446744073709551615";
    const encoded = encodeCursor({ tenantId: TENANT, storeId: STORE, xid, sequence });
    expect(decodeCursor(encoded, TENANT, STORE)).toMatchObject({ xid, sequence });
  });

  it("RT-1625: decodes a legacy sequence-only cursor with xid null (never trusted as a position)", () => {
    const legacy = token(JSON.stringify({ t: TENANT, s: STORE, q: "42" }));
    expect(decodeCursor(legacy, TENANT, STORE)).toEqual({
      tenantId: TENANT,
      storeId: STORE,
      xid: null,
      sequence: "42",
    });
  });

  it("encodes JSON null as bnVsbA (the RT-386 repro token)", () => {
    expect(token("null")).toBe("bnVsbA");
  });

  it.each([
    ["JSON null", token("null")],
    ["a JSON number", token("1")],
    ["a JSON string", token('"x"')],
    ["a JSON boolean", token("true")],
    ["a JSON array", token("[]")],
    ["an array holding a cursor object", token(JSON.stringify([{ t: TENANT, s: STORE, q: "1" }]))],
    ["an empty JSON object", token("{}")],
    ["text that is not JSON", "x"],
  ])("rejects %s as ReadDownCursorError", (_label, malformed) => {
    expect(() => decodeCursor(malformed, TENANT, STORE)).toThrow(ReadDownCursorError);
  });

  it.each([
    ["another tenant", { t: OTHER, s: STORE, q: "1" }],
    ["another store", { t: TENANT, s: OTHER, q: "1" }],
  ])("rejects a cursor bound to %s", (_label, body) => {
    expect(() => decodeCursor(token(JSON.stringify(body)), TENANT, STORE)).toThrow(
      ReadDownCursorError,
    );
  });

  it.each([
    ["a numeric sequence", 1],
    ["a non-digit sequence", "1e3"],
    ["a negative sequence", "-1"],
    ["a missing sequence", undefined],
    ["a sequence above bigint max", "9223372036854775808"],
  ])("rejects %s", (_label, q) => {
    const body = token(JSON.stringify({ t: TENANT, s: STORE, q }));
    expect(() => decodeCursor(body, TENANT, STORE)).toThrow(ReadDownCursorError);
  });

  it.each([
    ["a numeric xid", 7],
    ["a non-digit xid", "7a"],
    ["a negative xid", "-7"],
    ["an xid above xid8 max", "18446744073709551616"],
    ["a null xid", null],
  ])("RT-1625: rejects %s", (_label, x) => {
    const body = token(JSON.stringify({ t: TENANT, s: STORE, x, q: "1" }));
    expect(() => decodeCursor(body, TENANT, STORE)).toThrow(ReadDownCursorError);
  });
});

describe("read-down cursor positions (RT-1625)", () => {
  it("orders by writer xid first, then by sequence", () => {
    // A lower sequence written by a LATER transaction sorts after a higher one written earlier.
    expect(comparePositions({ xid: "10", sequence: "99" }, { xid: "11", sequence: "1" })).toBeLessThan(0);
    expect(comparePositions({ xid: "11", sequence: "1" }, { xid: "11", sequence: "2" })).toBeLessThan(0);
    expect(comparePositions({ xid: "11", sequence: "2" }, { xid: "11", sequence: "2" })).toBe(0);
    expect(comparePositions({ xid: "12", sequence: "0" }, { xid: "11", sequence: "9" })).toBeGreaterThan(0);
  });

  it("compares 64-bit values exactly (never as JS numbers)", () => {
    expect(
      comparePositions({ xid: "18446744073709551615", sequence: "0" }, { xid: "18446744073709551614", sequence: "0" }),
    ).toBeGreaterThan(0);
  });
});
