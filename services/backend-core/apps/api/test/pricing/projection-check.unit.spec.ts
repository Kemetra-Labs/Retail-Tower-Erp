/**
 * RTV-19 A2 — the projection-level check (spec 044 §5.2), on hand-built events: what a Store's tills
 * would receive at an instant against the legacy price, at the floor, at a scheduled change and in
 * every way the two can differ.
 */
import type { LegacyValue } from "../../src/pricing/legacy-import/equivalence";
import { projectionCheck } from "../../src/pricing/legacy-import/projection-check";
import type { ResolutionPriceBook, ResolutionPriceEvent, ResolutionStore } from "../../src/pricing/resolution/types";

const TENANT = "0e000000-0000-7000-8000-000019a20001";
const STORE: ResolutionStore = { id: "0e000000-0000-7000-8000-000019a20002", tenantId: TENANT, timezone: "Africa/Cairo" };
const PRODUCT = "0e000000-0000-7000-8000-000019a20003";
const BOOK: ResolutionPriceBook = {
  id: "0e000000-0000-7000-8000-000019a20004",
  tenantId: TENANT,
  currencyCode: "EGP",
  taxPriceBasis: "inclusive",
  defaultZoneId: "0e000000-0000-7000-8000-000019a20005",
} as ResolutionPriceBook;

const at = (iso: string): Date => new Date(iso);
const FLOOR = at("2026-12-10T10:00:00.000Z");
const CHANGE = at("2026-12-20T10:00:00.000Z");

const event = (over: Partial<ResolutionPriceEvent>): ResolutionPriceEvent =>
  ({
    id: "0e000000-0000-7000-8000-000019a20006",
    tenantId: TENANT,
    priceBookId: BOOK.id,
    scope: "book",
    priceZoneId: null,
    storeId: null,
    productId: PRODUCT,
    sellUnit: "each",
    priceKind: "regular",
    price: "12.5000",
    timeBasis: "absolute",
    effectiveFrom: at("2026-12-01T00:00:00.000Z"),
    effectiveTo: null,
    effectiveFromLocal: null,
    effectiveToLocal: null,
    publishedInRevision: 1,
    endedInRevision: null,
    ...over,
  }) as ResolutionPriceEvent;

const legacy = (price: string, currencyCode = "EGP") =>
  ({ status: "priced", price, currencyCode, source: "product" }) as Extract<LegacyValue, { status: "priced" }>;

const current = { revision: 1, floorMs: FLOOR.getTime() };
const check = projectionCheck(STORE, current, BOOK, []);

describe("projection-level check", () => {
  it("agrees on the same decimal string and currency only", () => {
    const events = [event({})];
    expect(check(legacy("12.5000"), PRODUCT, events, CHANGE)).toBe(true);
    expect(check(legacy("12.5"), PRODUCT, events, CHANGE)).toBe(false);
    expect(check(legacy("12.4000"), PRODUCT, events, CHANGE)).toBe(false);
    expect(check(legacy("12.5000", "USD"), PRODUCT, events, CHANGE)).toBe(false);
  });

  it("reads the segment that contains the instant, on each side of a scheduled change", () => {
    const events = [event({ effectiveTo: CHANGE }), event({ id: "0e000000-0000-7000-8000-000019a20007", price: "13.0000", effectiveFrom: CHANGE })];
    expect(check(legacy("12.5000"), PRODUCT, events, new Date(CHANGE.getTime() - 1))).toBe(true);
    expect(check(legacy("12.5000"), PRODUCT, events, CHANGE)).toBe(false);
    expect(check(legacy("13.0000"), PRODUCT, events, CHANGE)).toBe(true);
  });

  it("reads an instant before the floor at the floor: a price that starts there counts, one that ended there does not", () => {
    const early = new Date(FLOOR.getTime() - 5);
    expect(check(legacy("12.5000"), PRODUCT, [event({ effectiveFrom: FLOOR })], early)).toBe(true);
    expect(check(legacy("12.5000"), PRODUCT, [event({ effectiveTo: FLOOR })], early)).toBe(false);
  });

  it("a Store behind the head holds its own revision's events only", () => {
    const newer = [event({ publishedInRevision: 2 })];
    expect(check(legacy("12.5000"), PRODUCT, newer, CHANGE)).toBe(false);
    expect(projectionCheck(STORE, { ...current, revision: 2 }, BOOK, [])(legacy("12.5000"), PRODUCT, newer, CHANGE)).toBe(true);
  });

  it("a product legacy leaves unpriced must have no price now; a scheduled one is fine", () => {
    const unpriced: LegacyValue = { status: "unpriced" };
    expect(check(unpriced, PRODUCT, [], CHANGE)).toBe(true);
    expect(check(unpriced, PRODUCT, [event({})], CHANGE)).toBe(false);
    expect(check(unpriced, PRODUCT, [event({ effectiveFrom: CHANGE })], FLOOR)).toBe(true);
    expect(projectionCheck(STORE, null, BOOK, [])(unpriced, PRODUCT, [event({})], CHANGE)).toBe(true);
  });

  it("no price, no Book or a Store no revision reached: an empty projection", () => {
    expect(check(legacy("12.5000"), PRODUCT, [], CHANGE)).toBe(false);
    expect(projectionCheck(STORE, null, BOOK, [])(legacy("12.5000"), PRODUCT, [event({})], CHANGE)).toBe(false);
    expect(projectionCheck(STORE, current, null, [])(legacy("12.5000"), PRODUCT, [event({})], CHANGE)).toBe(false);
  });
});
