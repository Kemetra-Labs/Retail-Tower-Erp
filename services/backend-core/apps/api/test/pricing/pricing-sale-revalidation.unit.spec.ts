/**
 * RTV-20 B5 — PR-12 sale price revalidation classifier (spec 043 §9.3, §12.1).
 * Pure unit tests covering every rule and edge case.
 */
import {
  DEVICE_CLOCK_AHEAD_TOLERANCE_MS,
  evaluateSaleLinePricing,
  normalizePriceScale4,
  type EvaluateSaleLineInput,
  type ResolutionData,
  type ResolutionPriceBook,
  type ResolutionPriceEvent,
  type ResolutionStore,
} from "@data-pulse-2/db";

const TENANT = "0a000000-0000-7000-8000-000000000001";
const STORE = "0a000000-0000-7000-8000-000000000002";
const BOOK = "0a000000-0000-7000-8000-000000000003";
const DEFAULT_ZONE = "0a000000-0000-7000-8000-000000000004";
const PRODUCT = "0a000000-0000-7000-8000-000000000005";
const EVENT_1 = "0a000000-0000-7000-8000-000000000011";
const SALE = "0a000000-0000-7000-8000-000000000021";
const LINE = "0a000000-0000-7000-8000-000000000031";

const store: ResolutionStore = { id: STORE, tenantId: TENANT, timezone: "UTC" };
const book: ResolutionPriceBook = {
  id: BOOK,
  tenantId: TENANT,
  currencyCode: "EGP",
  taxPriceBasis: "inclusive",
  defaultZoneId: DEFAULT_ZONE,
};

const ev = (over: Partial<ResolutionPriceEvent> = {}): ResolutionPriceEvent => ({
  id: EVENT_1,
  tenantId: TENANT,
  priceBookId: BOOK,
  scope: "book",
  priceZoneId: null,
  storeId: null,
  productId: PRODUCT,
  sellUnit: "each",
  priceKind: "regular",
  price: "100.0000",
  timeBasis: "absolute",
  effectiveFrom: new Date("2026-12-01T00:00:00Z"),
  effectiveTo: null,
  effectiveFromLocal: null,
  effectiveToLocal: null,
  publishedInRevision: 1,
  endedInRevision: null,
  ...over,
});

const data = (events: ResolutionPriceEvent[] = [ev()]): ResolutionData => ({
  book,
  memberships: [],
  events,
});

const baseInput = (over: Partial<EvaluateSaleLineInput> = {}): EvaluateSaleLineInput => ({
  line: {
    saleLineId: LINE,
    saleId: SALE,
    productId: PRODUCT,
    sellUnit: "each",
    unitPrice: "100.0000",
    currencyCode: "EGP",
  },
  provenance: {
    sourceScope: "book",
    priceEventId: EVENT_1,
    priceKind: "regular",
    pricingRevision: 1,
  },
  capture: {
    pricedAt: new Date("2026-12-10T10:00:00Z"),
    pricedAtUpper: new Date("2026-12-10T10:00:00Z"),
    timeBasisEpoch: 0,
    stale: false,
    clockState: "anchored",
    untrustedEpisode: null,
  },
  saleReceivedAt: new Date("2026-12-10T10:05:00Z"),
  store,
  resolutionData: data(),
  criticalChanges: [],
  episodeIncidents: { ranAhead: null, anyAnchoredAt: null },
  ...over,
});

describe("normalizePriceScale4", () => {
  it("normalizes exact decimals without floating point", () => {
    expect(normalizePriceScale4("12")).toBe("12.0000");
    expect(normalizePriceScale4("12.5")).toBe("12.5000");
    expect(normalizePriceScale4("12.3400")).toBe("12.3400");
    expect(normalizePriceScale4("-1.00")).toBeNull();
    expect(normalizePriceScale4("12.12345")).toBeNull();
  });
});

describe("evaluateSaleLinePricing (spec 043 §9.3, §12.1)", () => {
  it("returns no findings when price and provenance match", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        line: { ...baseInput().line, unitPrice: "100" },
      }),
    );
    expect(out).toEqual([]);
  });

  it("reports price_mismatch on tampered unit price", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        line: { ...baseInput().line, unitPrice: "95.0000" },
      }),
    );
    expect(out).toEqual([
      expect.objectContaining({
        kind: "price_mismatch",
        soldUnitPrice: "95.0000",
        expectedUnitPrice: "100.0000",
        expectedStatus: "priced",
      }),
    ]);
  });

  it("reports price_mismatch on wrong provenance event id or unpriced key", () => {
    const wrongProv = evaluateSaleLinePricing(
      baseInput({
        provenance: { ...baseInput().provenance, priceEventId: "0a000000-0000-7000-8000-000000000099" },
      }),
    );
    expect(wrongProv.map((f) => f.kind)).toEqual(["price_mismatch"]);

    const unpriced = evaluateSaleLinePricing(baseInput({ resolutionData: data([]) }));
    expect(unpriced).toEqual([
      expect.objectContaining({
        kind: "price_mismatch",
        expectedUnitPrice: null,
        expectedStatus: "no_price",
      }),
    ]);
  });

  it("reports sold_before_correction when anchored line is at or after critical activation", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        criticalChanges: [{ revisionNo: 2, activationMs: new Date("2026-12-10T10:00:00Z").getTime() }],
      }),
    );
    expect(out).toEqual([
      expect.objectContaining({
        kind: "sold_before_correction",
        criticalRevision: 2,
        incidentUntrustedEpisode: null,
      }),
    ]);
  });

  it("ignores untouched keys (empty criticalChanges) and anchored lines before activation", () => {
    const untouched = evaluateSaleLinePricing(baseInput({ criticalChanges: [] }));
    expect(untouched).toEqual([]);

    const beforeActivation = evaluateSaleLinePricing(
      baseInput({
        capture: {
          ...baseInput().capture,
          clockState: "anchored",
          pricedAt: new Date("2026-12-10T09:59:59Z"),
          pricedAtUpper: new Date("2026-12-10T09:59:59Z"),
        },
        saleReceivedAt: new Date("2026-12-10T10:30:00Z"),
        criticalChanges: [{ revisionNo: 2, activationMs: new Date("2026-12-10T10:00:00Z").getTime() }],
      }),
    );
    expect(beforeActivation).toEqual([]);
  });

  it("uses max(pricedAt, pricedAtUpper) for unverified lines (offline restart case)", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 1,
          pricedAt: new Date("2026-12-10T09:00:00Z"),
          pricedAtUpper: new Date("2026-12-10T10:01:00Z"),
        },
        criticalChanges: [{ revisionNo: 2, activationMs: new Date("2026-12-10T10:00:00Z").getTime() }],
      }),
    );
    expect(out).toEqual([
      expect.objectContaining({
        kind: "sold_before_correction",
        criticalRevision: 2,
      }),
    ]);
  });

  it("reports possible_sold_before_correction for rolled-back unverified line using receiveTime", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 2,
          pricedAt: new Date("2026-12-10T09:00:00Z"),
          pricedAtUpper: new Date("2026-12-10T09:00:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T10:30:00Z"),
        criticalChanges: [{ revisionNo: 2, activationMs: new Date("2026-12-10T10:00:00Z").getTime() }],
      }),
    );
    expect(out).toEqual([
      expect.objectContaining({
        kind: "possible_sold_before_correction",
        criticalRevision: 2,
        incidentUntrustedEpisode: null,
      }),
    ]);
  });

  it("uses tighter incident anchoredAt bound over receiveTime for possible_sold_before_correction", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 3,
          pricedAt: new Date("2026-12-10T09:00:00Z"),
          pricedAtUpper: new Date("2026-12-10T09:00:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T11:00:00Z"),
        criticalChanges: [{ revisionNo: 2, activationMs: new Date("2026-12-10T10:00:00Z").getTime() }],
        episodeIncidents: {
          ranAhead: null,
          anyAnchoredAt: new Date("2026-12-10T09:30:00Z"),
        },
      }),
    );
    expect(out).toEqual([]);
  });

  it("does not let an incident anchored after receiveTime loosen the possible_sold_before_correction bound", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 3,
          pricedAt: new Date("2026-12-10T09:00:00Z"),
          pricedAtUpper: new Date("2026-12-10T09:00:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T10:30:00Z"),
        criticalChanges: [{ revisionNo: 2, activationMs: new Date("2026-12-10T10:00:00Z").getTime() }],
        episodeIncidents: {
          ranAhead: null,
          anyAnchoredAt: new Date("2026-12-10T12:00:00Z"),
        },
      }),
    );
    expect(out).toEqual([
      expect.objectContaining({
        kind: "possible_sold_before_correction",
        criticalRevision: 2,
      }),
    ]);
    // Activation strictly between saleReceivedAt and late anyAnchoredAt must NOT be flagged.
    const afterReceive = evaluateSaleLinePricing(
      baseInput({
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 3,
          pricedAt: new Date("2026-12-10T09:00:00Z"),
          pricedAtUpper: new Date("2026-12-10T09:00:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T10:30:00Z"),
        criticalChanges: [{ revisionNo: 2, activationMs: new Date("2026-12-10T11:00:00Z").getTime() }],
        episodeIncidents: {
          ranAhead: null,
          anyAnchoredAt: new Date("2026-12-10T12:00:00Z"),
        },
      }),
    );
    expect(afterReceive).toEqual([]);
  });

  it("suppresses possible_early_activation when direct early_activation already applies", () => {
    const ranAhead = {
      trustedFloor: new Date("2026-12-10T09:00:00Z"),
      anchoredAt: new Date("2026-12-10T12:00:00Z"),
    };
    // Segment starts at 11:00: both > saleReceivedAt (10:30, directEarly) and in (09:00, 12:00] (possibleEarly).
    const out = evaluateSaleLinePricing(
      baseInput({
        resolutionData: data([ev({ effectiveFrom: new Date("2026-12-10T11:00:00Z") })]),
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 6,
          pricedAt: new Date("2026-12-10T11:01:00Z"),
          pricedAtUpper: new Date("2026-12-10T11:01:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T10:30:00Z"),
        episodeIncidents: { ranAhead, anyAnchoredAt: ranAhead.anchoredAt },
      }),
    );
    expect(out.map((f) => f.kind)).toEqual(["early_activation", "device_clock_ahead"]);
  });

  it("reports early_activation when segment starts after receive time", () => {
    const futureEvent = ev({ effectiveFrom: new Date("2026-12-10T11:00:00Z") });
    const out = evaluateSaleLinePricing(
      baseInput({
        resolutionData: data([futureEvent]),
        capture: {
          ...baseInput().capture,
          pricedAt: new Date("2026-12-10T11:01:00Z"),
          pricedAtUpper: new Date("2026-12-10T11:01:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T10:05:00Z"),
      }),
    );
    expect(out.map((f) => f.kind)).toEqual(["early_activation", "device_clock_ahead"]);
  });

  it("emits no line findings for a rolled_back-only episode", () => {
    const out = evaluateSaleLinePricing(
      baseInput({
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 4,
        },
        episodeIncidents: {
          ranAhead: null,
          anyAnchoredAt: new Date("2026-12-10T10:04:00Z"),
        },
      }),
    );
    expect(out).toEqual([]);
  });

  it("classifies ran_ahead episode against [trustedFloor, anchoredAt]", () => {
    const ranAhead = {
      trustedFloor: new Date("2026-12-10T09:00:00Z"),
      anchoredAt: new Date("2026-12-10T10:00:00Z"),
    };

    const certainEarly = evaluateSaleLinePricing(
      baseInput({
        resolutionData: data([ev({ effectiveFrom: new Date("2026-12-10T10:30:00Z") })]),
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 5,
          pricedAt: new Date("2026-12-10T10:35:00Z"),
          pricedAtUpper: new Date("2026-12-10T10:35:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T11:00:00Z"),
        episodeIncidents: { ranAhead, anyAnchoredAt: ranAhead.anchoredAt },
      }),
    );
    expect(certainEarly).toEqual([
      expect.objectContaining({ kind: "early_activation", incidentUntrustedEpisode: 5 }),
    ]);

    const possibleEarly = evaluateSaleLinePricing(
      baseInput({
        resolutionData: data([ev({ effectiveFrom: new Date("2026-12-10T09:30:00Z") })]),
        capture: {
          ...baseInput().capture,
          clockState: "suspect",
          untrustedEpisode: 5,
          pricedAt: new Date("2026-12-10T10:35:00Z"),
          pricedAtUpper: new Date("2026-12-10T10:35:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T11:00:00Z"),
        episodeIncidents: { ranAhead, anyAnchoredAt: ranAhead.anchoredAt },
      }),
    );
    expect(possibleEarly).toEqual([
      expect.objectContaining({ kind: "possible_early_activation", incidentUntrustedEpisode: 5 }),
    ]);

    const beforeFloor = evaluateSaleLinePricing(
      baseInput({
        resolutionData: data([ev({ effectiveFrom: new Date("2026-12-10T09:00:00Z") })]),
        capture: {
          ...baseInput().capture,
          clockState: "unverified",
          untrustedEpisode: 5,
          pricedAt: new Date("2026-12-10T09:10:00Z"),
          pricedAtUpper: new Date("2026-12-10T09:10:00Z"),
        },
        saleReceivedAt: new Date("2026-12-10T11:00:00Z"),
        episodeIncidents: { ranAhead, anyAnchoredAt: ranAhead.anchoredAt },
      }),
    );
    expect(beforeFloor).toEqual([]);
  });

  it("checks device_clock_ahead strictly above 120 seconds tolerance", () => {
    const received = new Date("2026-12-10T10:00:00Z");
    const exact = evaluateSaleLinePricing(
      baseInput({
        saleReceivedAt: received,
        capture: {
          ...baseInput().capture,
          pricedAt: new Date(received.getTime() + DEVICE_CLOCK_AHEAD_TOLERANCE_MS),
          pricedAtUpper: new Date(received.getTime() + DEVICE_CLOCK_AHEAD_TOLERANCE_MS),
        },
      }),
    );
    expect(exact).toEqual([]);

    const over = evaluateSaleLinePricing(
      baseInput({
        saleReceivedAt: received,
        capture: {
          ...baseInput().capture,
          pricedAt: new Date(received.getTime() + DEVICE_CLOCK_AHEAD_TOLERANCE_MS + 1),
          pricedAtUpper: new Date(received.getTime() + DEVICE_CLOCK_AHEAD_TOLERANCE_MS + 1),
        },
      }),
    );
    expect(over.map((f) => f.kind)).toEqual(["device_clock_ahead"]);
  });
});
