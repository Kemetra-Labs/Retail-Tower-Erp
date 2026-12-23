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
  authorityComponent,
  comparePositions,
  decodeAuthorityComponent,
  cursorAuthorityStale,
  decodeCursor,
  encodeCursor,
  ReadDownCursorError,
  type CursorAuthority,
} from "../../../src/catalog/read-down/read-down.cursor";

const TENANT = "0a000000-0000-7000-8000-0000000000a1";
const STORE = "0a000000-0000-7000-8000-0000000000b1";
const OTHER = "0a000000-0000-7000-8000-0000000000ff";

/** base64url of a raw JSON text, as a hand-crafted token. */
const token = (json: string): string => Buffer.from(json, "utf8").toString("base64url");

describe("read-down cursor codec (RT-386)", () => {
  it("round-trips a cursor position in its own scope", () => {
    const encoded = encodeCursor({
      tenantId: TENANT,
      storeId: STORE,
      xid: "731",
      sequence: "42",
      authority: { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null },
    });
    expect(decodeCursor(encoded, TENANT, STORE)).toEqual({
      tenantId: TENANT,
      storeId: STORE,
      xid: "731",
      sequence: "42",
      authority: { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null },
    });
  });

  it("pricing bundle B: round-trips the pricing authority component (head revision + boundary)", () => {
    const authority: CursorAuthority = {
      servedAuthority: "pricing",
      headRevision: 7,
      nextBoundaryMs: 1_800_000_000_000,
      storeTimezone: "Africa/Cairo",
      flipSequence: null,
    };
    const encoded = encodeCursor({ tenantId: TENANT, storeId: STORE, xid: "731", sequence: "42", authority });
    expect(decodeCursor(encoded, TENANT, STORE).authority).toEqual(authority);
    const noBoundary = encodeCursor({
      tenantId: TENANT,
      storeId: STORE,
      xid: "731",
      sequence: "42",
      authority: { servedAuthority: "pricing", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null },
    });
    expect(decodeCursor(noBoundary, TENANT, STORE).authority).toEqual({
      servedAuthority: "pricing",
      headRevision: null,
      nextBoundaryMs: null,
      storeTimezone: null,
      flipSequence: null,
    });
  });

  it("RT-1485: a pricing component issued before the store zone was carried decodes with zone null", () => {
    const body = token(JSON.stringify({ t: TENANT, s: STORE, x: "731", q: "42", pa: "pricing", pr: 7, pb: null }));
    expect(decodeCursor(body, TENANT, STORE).authority).toEqual({
      servedAuthority: "pricing",
      headRevision: 7,
      nextBoundaryMs: null,
      storeTimezone: null,
      flipSequence: null,
    });
  });

  it("pricing bundle B: a cursor issued before the component decodes with authority null", () => {
    const preBundle = token(JSON.stringify({ t: TENANT, s: STORE, x: "731", q: "42" }));
    expect(decodeCursor(preBundle, TENANT, STORE).authority).toBeNull();
  });

  it.each([
    ["an unknown authority", { pa: "cutover_in_progress" }],
    ["a numeric authority", { pa: 1 }],
    ["a legacy component carrying a revision", { pa: "legacy", pr: 3 }],
    ["a pricing component with a fractional revision", { pa: "pricing", pr: 1.5, pb: null }],
    ["a pricing component with a negative revision", { pa: "pricing", pr: -1, pb: null }],
    ["a pricing component missing its revision", { pa: "pricing", pb: null }],
    ["a pricing component with a string boundary", { pa: "pricing", pr: 3, pb: "1800000000000" }],
    ["a pricing component with a zero boundary", { pa: "pricing", pr: 3, pb: 0 }],
    ["a revision without an authority", { pr: 3 }],
    ["a legacy component carrying a zone", { pa: "legacy", pz: "Africa/Cairo" }],
    ["a zone without an authority", { pz: "Africa/Cairo" }],
    ["a pricing component with a numeric zone", { pa: "pricing", pr: 3, pb: null, pz: 2 }],
    ["a pricing component with an empty zone", { pa: "pricing", pr: 3, pb: null, pz: "" }],
    ["a flip sequence without an authority", { pf: "12" }],
    ["a numeric flip sequence", { pa: "legacy", pf: 12 }],
    ["a null flip sequence", { pa: "legacy", pf: null }],
    ["a negative flip sequence", { pa: "legacy", pf: "-1" }],
    ["a flip sequence above bigint", { pa: "pricing", pr: 3, pb: null, pf: "9223372036854775808" }],
  ])("pricing bundle B: rejects %s", (_label, component) => {
    const body = token(JSON.stringify({ t: TENANT, s: STORE, x: "731", q: "42", ...component }));
    expect(() => decodeCursor(body, TENANT, STORE)).toThrow(ReadDownCursorError);
  });

  it("RTV-19 A2: carries the flip sequence under either authority, and no key at all before the first flip", () => {
    const legacy: CursorAuthority = { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null };
    // Byte-identical to the component issued before the flip sequence existed.
    expect(JSON.stringify(authorityComponent(legacy))).toBe('{"pa":"legacy"}');
    const pricing: CursorAuthority = { servedAuthority: "pricing", headRevision: 7, nextBoundaryMs: null, storeTimezone: "Africa/Cairo", flipSequence: null };
    expect(JSON.stringify(authorityComponent(pricing))).toBe('{"pa":"pricing","pr":7,"pb":null,"pz":"Africa/Cairo"}');
    for (const authority of [legacy, pricing]) {
      const flipped = { ...authority, flipSequence: "9223372036854775807" };
      expect(decodeAuthorityComponent(authorityComponent(flipped))).toEqual(flipped);
    }
  });

  it("pricing bundle B: the authority component never overwrites the page token's `a` (afterProductId)", () => {
    // The snapshot page token spreads the component beside `a: afterProductId`; the
    // component keys (`pa`/`pr`/`pb`) must stay distinct from it, under either authority.
    const afterProductId = "0a000000-0000-7000-8000-0000000000d1";
    for (const authority of [
      { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null },
      { servedAuthority: "pricing", headRevision: 7, nextBoundaryMs: 1_800_000_000_000, storeTimezone: "Africa/Cairo", flipSequence: null },
    ] as const) {
      const pageTokenBody = { t: TENANT, s: STORE, a: afterProductId, x: "731", q: "42", ...authorityComponent(authority) };
      expect(pageTokenBody.a).toBe(afterProductId);
      expect(decodeAuthorityComponent(pageTokenBody)).toEqual(authority);
    }
    // A pre-bundle-B page token carries no component: authority null, `a` preserved as-is.
    const preBundle = { t: TENANT, s: STORE, a: afterProductId, x: "731", q: "42" };
    expect(decodeAuthorityComponent(preBundle)).toBeNull();
    expect(preBundle.a).toBe(afterProductId);
  });

  it("keeps a 64-bit sequence and an unsigned 64-bit xid as the exact decimal strings", () => {
    const sequence = "9223372036854775807";
    const xid = "18446744073709551615";
    const encoded = encodeCursor({ tenantId: TENANT, storeId: STORE, xid, sequence, authority: null });
    expect(decodeCursor(encoded, TENANT, STORE)).toMatchObject({ xid, sequence });
  });

  it("RT-1625: decodes a legacy sequence-only cursor with xid null (never trusted as a position)", () => {
    const legacy = token(JSON.stringify({ t: TENANT, s: STORE, q: "42" }));
    expect(decodeCursor(legacy, TENANT, STORE)).toEqual({
      tenantId: TENANT,
      storeId: STORE,
      xid: null,
      sequence: "42",
      authority: null,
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

describe("read-down cursor authority staleness (pricing bundle B)", () => {
  const legacy: CursorAuthority = { servedAuthority: "legacy", headRevision: null, nextBoundaryMs: null, storeTimezone: null, flipSequence: null };
  const pricing: CursorAuthority = {
    servedAuthority: "pricing",
    headRevision: 7,
    nextBoundaryMs: 2_000,
    storeTimezone: "Africa/Cairo",
    flipSequence: null,
  };
  const NOW = 1_000;

  it("a pre-bundle-B cursor advances under legacy and re-baselines under pricing", () => {
    expect(cursorAuthorityStale(null, legacy, NOW)).toBe(false);
    expect(cursorAuthorityStale(null, pricing, NOW)).toBe(true);
  });

  it("an authority flip either way is stale; legacy under legacy never is", () => {
    expect(cursorAuthorityStale(legacy, pricing, NOW)).toBe(true);
    expect(cursorAuthorityStale(pricing, legacy, NOW)).toBe(true);
    expect(cursorAuthorityStale(legacy, legacy, NOW)).toBe(false);
  });

  it("a publish advancing the head revision is stale; the same revision is not", () => {
    expect(cursorAuthorityStale(pricing, { ...pricing, headRevision: 8 }, NOW)).toBe(true);
    expect(cursorAuthorityStale(pricing, { ...pricing, nextBoundaryMs: 3_000 }, NOW)).toBe(false);
  });

  it("a passed price boundary is stale, at the boundary instant itself", () => {
    expect(cursorAuthorityStale(pricing, pricing, 1_999)).toBe(false);
    expect(cursorAuthorityStale(pricing, pricing, 2_000)).toBe(true);
    expect(cursorAuthorityStale({ ...pricing, nextBoundaryMs: null }, pricing, 9_999)).toBe(false);
  });

  it("RTV-19 A2: a different flip sequence is stale even under the same authority", () => {
    const back = { ...legacy, flipSequence: "20" }; // cutover, then R1
    expect(cursorAuthorityStale(legacy, back, NOW)).toBe(true);
    expect(cursorAuthorityStale(null, back, NOW)).toBe(true);
    expect(cursorAuthorityStale({ ...legacy, flipSequence: "10" }, back, NOW)).toBe(true);
    // Ahead of the current one (another or restored database): not trusted either.
    expect(cursorAuthorityStale({ ...legacy, flipSequence: "30" }, back, NOW)).toBe(true);
    expect(cursorAuthorityStale({ ...pricing, flipSequence: "10" }, { ...pricing, flipSequence: "20" }, NOW)).toBe(true);
    // A cursor issued after the flip advances: no 409 loop.
    expect(cursorAuthorityStale(back, back, NOW)).toBe(false);
  });

  it("RT-1485: a store time-zone change is stale at the same revision, before any boundary", () => {
    // A zone change moves every store_local bound (prices and the next boundary) with no
    // change-log row and no new revision, so only the carried zone can detect it.
    expect(cursorAuthorityStale(pricing, { ...pricing, storeTimezone: "Asia/Dubai" }, NOW)).toBe(true);
    expect(cursorAuthorityStale(pricing, { ...pricing, storeTimezone: null }, NOW)).toBe(true);
    expect(cursorAuthorityStale({ ...pricing, storeTimezone: null }, pricing, NOW)).toBe(true);
    expect(cursorAuthorityStale(pricing, { ...pricing }, NOW)).toBe(false);
  });
});
