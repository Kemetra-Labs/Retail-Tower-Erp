/**
 * RT-1485 (PR #1180 review) — the equivalence sweep's next-boundary candidates are read only for
 * the keys an event can price.
 *
 * Before the fix a `store_local` Zone event was converted in every key's zone, including Stores
 * outside the Zone and the Book-layer key. With Stores in two zones, a Zone event for the eastern
 * Stores only could produce an earlier instant from a western Store's zone, pulling the second pass
 * to an instant at which nothing it checks changes and hiding the real boundary.
 */
import {
  eventStartInstants,
  zoneLookup,
} from "../../src/pricing/legacy-import/equivalence-sweep";
import type {
  ResolutionPriceBook,
  ResolutionPriceEvent,
  ResolutionStore,
  ResolutionZoneMembership,
} from "../../src/pricing/resolution/types";

const TENANT = "0a000000-0000-7000-8000-000014851001";
const BOOK = "0a000000-0000-7000-8000-000014851002";
const DEFAULT_ZONE = "0a000000-0000-7000-8000-000014851003";
const EAST_ZONE = "0a000000-0000-7000-8000-000014851004";
const CAIRO = "0a000000-0000-7000-8000-000014851011";
const DUBAI = "0a000000-0000-7000-8000-000014851012";

const book = { id: BOOK, tenantId: TENANT, currencyCode: "EGP", taxPriceBasis: "inclusive", defaultZoneId: DEFAULT_ZONE } as ResolutionPriceBook;
const keys: ResolutionStore[] = [
  { id: CAIRO, tenantId: TENANT, timezone: "Africa/Cairo" },
  { id: DUBAI, tenantId: TENANT, timezone: "Asia/Dubai" },
  { id: "book", tenantId: TENANT, timezone: "Africa/Cairo" },
];
const membership = {
  id: "m1",
  tenantId: TENANT,
  priceBookId: BOOK,
  priceZoneId: EAST_ZONE,
  storeId: DUBAI,
  effectiveFrom: new Date("2026-01-01T00:00:00Z"),
  effectiveTo: null,
  publishedInRevision: 1,
  endedInRevision: null,
} as ResolutionZoneMembership;
const zones = zoneLookup(book, new Map([[DUBAI, [membership]]]), 1);

/** A `store_local` event starting at 2026-12-01 00:00 local. */
const localEvent = (scope: "book" | "zone" | "store", extra: Partial<ResolutionPriceEvent>): ResolutionPriceEvent =>
  ({
    id: `e-${scope}`,
    tenantId: TENANT,
    priceBookId: BOOK,
    scope,
    priceZoneId: null,
    storeId: null,
    productId: "p",
    sellUnit: "each",
    priceKind: "regular",
    price: "1.0000",
    timeBasis: "store_local",
    effectiveFrom: null,
    effectiveTo: null,
    effectiveFromLocal: new Date("2026-12-01T00:00:00Z"),
    effectiveToLocal: null,
    publishedInRevision: 1,
    endedInRevision: null,
    ...extra,
  }) as ResolutionPriceEvent;

const CAIRO_MIDNIGHT = Date.parse("2026-11-30T22:00:00Z");
const DUBAI_MIDNIGHT = Date.parse("2026-11-30T20:00:00Z");

describe("RT-1485 sweep boundary candidates by Zone applicability", () => {
  it("a Zone event reads only in the zones of that Zone's Stores, never the Book-layer key", () => {
    expect(eventStartInstants(localEvent("zone", { priceZoneId: EAST_ZONE }), keys, zones)).toEqual([DUBAI_MIDNIGHT]);
  });

  it("a default-Zone event reaches only Stores with no live membership elsewhere, never the Book-layer key", () => {
    // Dubai is in the East Zone at its 20:00 UTC start, so only Cairo's 22:00 UTC start counts.
    expect(eventStartInstants(localEvent("zone", { priceZoneId: DEFAULT_ZONE }), keys, zones)).toEqual([CAIRO_MIDNIGHT]);
  });

  it("checks the membership interval at each converted start", () => {
    const from = (iso: string, to: string | null = null) =>
      zoneLookup(book, new Map([[DUBAI, [{ ...membership, effectiveFrom: new Date(iso), effectiveTo: to === null ? null : new Date(to) }]]]), 1);
    // The membership starts after Dubai's start: Dubai is still in the default Zone then.
    const later = from("2026-12-15T00:00:00Z");
    expect(eventStartInstants(localEvent("zone", { priceZoneId: EAST_ZONE }), keys, later)).toEqual([]);
    expect(eventStartInstants(localEvent("zone", { priceZoneId: DEFAULT_ZONE }), keys, later).sort()).toEqual(
      [DUBAI_MIDNIGHT, CAIRO_MIDNIGHT].sort(),
    );
    // The membership ended before Dubai's start: likewise back in the default Zone.
    const ended = from("2026-01-01T00:00:00Z", "2026-11-01T00:00:00Z");
    expect(eventStartInstants(localEvent("zone", { priceZoneId: EAST_ZONE }), keys, ended)).toEqual([]);
  });

  it("ignores a membership not visible at the revision and treats an ambiguous one as no Zone", () => {
    const unpublished = zoneLookup(book, new Map([[DUBAI, [{ ...membership, publishedInRevision: 2 }]]]), 1);
    expect(eventStartInstants(localEvent("zone", { priceZoneId: EAST_ZONE }), keys, unpublished)).toEqual([]);
    const twice = zoneLookup(book, new Map([[DUBAI, [membership, { ...membership, id: "m2" }]]]), 1);
    expect(eventStartInstants(localEvent("zone", { priceZoneId: EAST_ZONE }), keys, twice)).toEqual([]);
    expect(eventStartInstants(localEvent("zone", { priceZoneId: DEFAULT_ZONE }), keys, twice)).toEqual([CAIRO_MIDNIGHT]);
  });

  it("a Zone event no Store belongs to yields no boundary, absolute or store_local", () => {
    const other = "0a000000-0000-7000-8000-000014851099";
    expect(eventStartInstants(localEvent("zone", { priceZoneId: other }), keys, zones)).toEqual([]);
    expect(
      eventStartInstants(
        localEvent("zone", { priceZoneId: other, timeBasis: "absolute", effectiveFrom: new Date(CAIRO_MIDNIGHT), effectiveFromLocal: null }),
        keys,
        zones,
      ),
    ).toEqual([]);
  });

  it("a Book event reaches every key; a Store event only its own Store", () => {
    expect(eventStartInstants(localEvent("book", {}), keys, zones).sort()).toEqual([DUBAI_MIDNIGHT, CAIRO_MIDNIGHT].sort());
    expect(eventStartInstants(localEvent("store", { storeId: CAIRO }), keys, zones)).toEqual([CAIRO_MIDNIGHT]);
  });
});
