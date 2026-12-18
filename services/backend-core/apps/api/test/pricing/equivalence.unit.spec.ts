/**
 * RT-1485 PR-11 core — spec 044 §5.2 equivalence and §5.3 mismatch classes (pure).
 */
import { BLOCKS_CUTOVER, BLOCKS_SHADOW_WINDOW, checkWireAmount, classifyPair, exceptionOf, type LegacyValue } from "../../src/pricing/legacy-import/equivalence";
import type { PriceResolution } from "../../src/pricing/resolution/types";

const legacy = (price: string, currencyCode = "EGP", source: "override" | "product" = "product"): LegacyValue => ({
  status: "priced",
  price,
  currencyCode,
  source,
});
const unpricedLegacy: LegacyValue = { status: "unpriced" };

const priced = (price: string, currencyCode = "EGP"): PriceResolution => ({
  status: "priced",
  price,
  currencyCode,
  taxPriceBasis: "inclusive",
  sellUnit: "each",
  provenance: {
    origin: "pricing",
    sourceScope: "book",
    priceEventId: "e1",
    priceKind: "regular",
    pricingRevision: 1,
    priceBookId: "b1",
    priceZoneId: null,
    effectiveFrom: "2026-11-23T00:00:00+02:00",
    effectiveTo: null,
  },
});
const unpriced = (reason: "no_price" | "no_price_book" | "not_representable"): PriceResolution => ({ status: "unpriced", reason });
const overlap: PriceResolution = { status: "error", reason: "overlap_violation", eventIds: ["e1", "e2"] };

describe("exceptionOf (§4.4 exception rows)", () => {
  it.each([
    ["0.0000", "EGP", "zero_price"],
    ["0", "EGP", "zero_price"],
    ["000.00", "EGP", "zero_price"],
    ["10.1250", "EGP", "not_representable"],
    ["10.5000", "JPY", "not_representable"],
    ["10.0000", "XXX", "not_representable"],
    ["10.5000", "EGP", null],
    ["1000", "JPY", null],
  ])("%s %s → %s", (price, currency, expected) => {
    expect(exceptionOf(legacy(price, currency))).toBe(expected);
  });

  it("an unpriced legacy pair is never an exception", () => {
    expect(exceptionOf(unpricedLegacy)).toBeNull();
  });
});

describe("classifyPair (§5.2 table, §5.3 classes)", () => {
  it("row 1: the same decimal at numeric(19,4) and the same currency are equal", () => {
    expect(classifyPair(legacy("10.5"), priced("10.5000"), false)).toBe("equal");
    expect(classifyPair(legacy("10.5000", "EGP", "override"), priced("10.5000"), false)).toBe("equal");
  });

  it("row 1: a different price or currency is unexplained without lag", () => {
    expect(classifyPair(legacy("10.5000"), priced("10.2500"), false)).toBe("unexplained");
    expect(classifyPair(legacy("10.5000"), priced("10.5000", "USD"), false)).toBe("unexplained");
    expect(classifyPair(legacy("10.5000"), unpriced("no_price"), false)).toBe("unexplained");
  });

  it("row 2: unpriced against unpriced(no_price) is equal; any other answer is not", () => {
    expect(classifyPair(unpricedLegacy, unpriced("no_price"), false)).toBe("equal");
    expect(classifyPair(unpricedLegacy, unpriced("no_price_book"), false)).toBe("unexplained");
    expect(classifyPair(unpricedLegacy, priced("10.0000"), false)).toBe("unexplained");
  });

  it("row 3: a priced but not representable value is a blocked exception, not reason_only", () => {
    // §5.2 row 3 is also a §4.4 not_representable exception, and §4.4 makes every exception a cutover
    // blocker, so the stricter class wins (see equivalence.ts).
    expect(classifyPair(legacy("10.1250"), unpriced("not_representable"), false)).toBe("blocked_exception");
    expect(classifyPair(legacy("10.1250"), unpriced("no_price"), false)).toBe("blocked_exception");
    expect(classifyPair(legacy("10.1250"), priced("10.1300"), false)).toBe("blocked_exception");
  });

  it("a zero legacy price is a blocked exception whatever Pricing answers", () => {
    expect(classifyPair(legacy("0.0000"), unpriced("no_price"), false)).toBe("blocked_exception");
    expect(classifyPair(legacy("0.0000"), priced("0.0000"), false)).toBe("blocked_exception");
  });

  it("row 4: a resolver error is unexplained, even when the pair is lagging", () => {
    expect(classifyPair(legacy("10.0000"), overlap, false)).toBe("unexplained");
    expect(classifyPair(legacy("10.0000"), overlap, true)).toBe("unexplained");
    expect(classifyPair(unpricedLegacy, { status: "error", reason: "ambiguous_zone_membership", membershipIds: ["m"] }, true)).toBe(
      "unexplained",
    );
  });

  it("a differing pair whose product moved after the import watermark is import_lag", () => {
    expect(classifyPair(legacy("11.0000"), priced("10.0000"), true)).toBe("import_lag");
    expect(classifyPair(unpricedLegacy, priced("10.0000"), true)).toBe("import_lag");
    // Lag explains a difference, never an exception the legacy side still serves.
    expect(classifyPair(legacy("0.0000"), priced("10.0000"), true)).toBe("import_lag");
    // An exception Pricing already does not serve is not lag: it stays blocked.
    expect(classifyPair(legacy("0.0000"), unpriced("no_price"), true)).toBe("blocked_exception");
  });

  it("never produces reason_only", () => {
    const values = [unpricedLegacy, legacy("10.0000"), legacy("0.0000"), legacy("10.1250"), legacy("10.0000", "XXX")];
    const answers = [priced("10.0000"), unpriced("no_price"), unpriced("not_representable"), unpriced("no_price_book"), overlap];
    for (const v of values) for (const a of answers) for (const lag of [false, true]) expect(classifyPair(v, a, lag)).not.toBe("reason_only");
  });

  it("a lagging pair that still agrees is equal", () => {
    expect(classifyPair(legacy("10.0000"), priced("10.0000"), true)).toBe("equal");
  });
});

describe("checkWireAmount (pricing bundle B: the emitted amount string against the resolver amount)", () => {
  it("agrees when the emitted string is the same decimal at a different scale", () => {
    // normalizeAmount renders EGP at 2 digits, JPY at 0, KWD at 3.
    expect(checkWireAmount(legacy("10.5000"), "10.50", priced("10.5000"))).toBe("agrees");
    expect(checkWireAmount(legacy("100.0000", "JPY"), "100", priced("100.0000", "JPY"))).toBe("agrees");
    expect(checkWireAmount(legacy("1.2340", "KWD"), "1.234", priced("1.2340", "KWD"))).toBe("agrees");
    expect(checkWireAmount(legacy("0.5000"), "0.50", priced("0.5000"))).toBe("agrees");
  });

  it("mismatches when the rendering drops a significant digit the resolver keeps", () => {
    // OMR is a 3-digit currency for the resolver but unlisted in the read-down's map (default 2),
    // so 1.2340 emits as 1.23: equal at numeric(19,4), a different amount on the wire.
    expect(classifyPair(legacy("1.2340", "OMR"), priced("1.2340", "OMR"), false)).toBe("equal");
    expect(checkWireAmount(legacy("1.2340", "OMR"), "1.23", priced("1.2340", "OMR"))).toBe("mismatch");
    expect(checkWireAmount(legacy("10.5000"), "10.51", priced("10.5000"))).toBe("mismatch");
    expect(checkWireAmount(legacy("10.5000"), "not-a-decimal", priced("10.5000"))).toBe("mismatch");
  });

  it("mismatches on a currency difference even at the same decimal", () => {
    expect(checkWireAmount(legacy("10.5000", "EGP"), "10.50", priced("10.5000", "USD"))).toBe("mismatch");
  });

  it("is not_priced when either side has no amount", () => {
    expect(checkWireAmount(unpricedLegacy, "", priced("10.5000"))).toBe("not_priced");
    expect(checkWireAmount(legacy("10.5000"), "10.50", unpriced("no_price"))).toBe("not_priced");
    expect(checkWireAmount(legacy("10.5000"), "10.50", overlap)).toBe("not_priced");
  });
});

describe("gates", () => {
  it("cutover is blocked by lag, exceptions and unexplained pairs, not by reason_only (§5.3)", () => {
    expect([...BLOCKS_CUTOVER].sort()).toEqual(["blocked_exception", "import_lag", "unexplained"]);
  });

  it("only unexplained pairs fail a nightly shadow sweep (MC-7 step 2)", () => {
    expect([...BLOCKS_SHADOW_WINDOW]).toEqual(["unexplained"]);
  });
});
