/**
 * RTV-20 slice B1 — the POS pricing contract wave. `[GATED: contract]`;
 * B3 serves it. Structural plus AJV 2020-12 fixtures; no app boot, no HTTP.
 *
 * Pins:
 *   1. `pricing/pos-pricing.yaml` 1.0.0-draft: the four device operations, all
 *      implemented, the capability header, the error set, the ETag rules;
 *   2. the manifest, snapshot, ack and incident shapes, and the deferred
 *      fields being absent;
 *   3. the pinned `contentHash` against the golden vectors;
 *   4. the additions to `catalog/read-down.yaml`, `pos-sales/sales.yaml`,
 *      `pos-sales/sale-quarantine.yaml`, `pricing/price-change-sets.yaml` and
 *      `stores.openapi.yaml`: optional, and nothing existing changed.
 */
import "reflect-metadata";

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

import {
  allContracts,
  contractDocument,
  contractReader,
  operationIdsExcept,
  type OpenApiDocument,
  type OperationObject,
} from "../_helpers/openapi-contract";

const POS = "pos-pricing";
const CONTRACTS = [POS, "read-down", "sales", "sale-quarantine", "price-inquiry", "price-change-sets", "stores.openapi"];
const BASE = "/api/pos/v1/pricing";
const OPERATIONS = [
  { path: `${BASE}/manifest`, method: "get", id: "posGetPricingManifest", statuses: ["200", "304", "400", "401", "404", "409", "500"] },
  { path: `${BASE}/snapshot`, method: "get", id: "posGetPricingSnapshot", statuses: ["200", "400", "401", "404", "409", "500"] },
  { path: `${BASE}/acks`, method: "post", id: "posReportPricingAck", statuses: ["202", "400", "401", "404", "409", "500"] },
  { path: `${BASE}/clock-incidents`, method: "post", id: "posReportPricingClockIncidents", statuses: ["202", "400", "401", "404", "409", "500"] },
] as const;

const contracts = allContracts();
const docs = Object.fromEntries(CONTRACTS.map((id) => [id, contractDocument(contracts, id)])) as Record<string, OpenApiDocument>;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
for (const id of CONTRACTS) ajv.addSchema(docs[id] as object, id);

const flat = (text: unknown): string => String(text ?? "").replace(/\s+/g, " ");
const schema = (id: string, name: string) => contractReader(docs[id]!).schema(name);
const infoOf = (id: string) => ({ version: docs[id]!.info?.version, text: flat(docs[id]!.info?.description) });
const operation = (id: string, path: string, method: string): OperationObject => {
  const found = docs[id]!.paths?.[path]?.[method];
  if (!found) throw new Error(`${method} ${path} not declared in ${id}`);
  return found;
};

function validator(id: string, name: string): ValidateFunction {
  const v = ajv.getSchema(`${id}#/components/schemas/${name}`);
  if (!v) throw new Error(`ajv cannot resolve ${id} ${name}`);
  return v;
}

/** Each case is `[label, value, valid]`; a failure names the label. */
function expectCases(v: ValidateFunction, cases: ReadonlyArray<readonly [string, unknown, boolean]>): void {
  for (const [label, value, ok] of cases) expect([label, v(value)]).toEqual([label, ok]);
}

const without = (value: Record<string, unknown>, key: string): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

const UUID = "0192f000-0000-7000-8000-000000000001";
const HASH = `sha256:${"a".repeat(64)}`;
const AT = "2027-01-01T00:00:00.000Z";
const LATER = "2027-01-02T00:00:00.000Z";
const PROVENANCE = { origin: "pricing", sourceScope: "store", priceEventId: UUID, priceKind: "regular", pricingRevision: 7 };
const SEGMENT = { from: AT, to: null, amount: "12.50", currencyCode: "EGP", taxPriceBasis: "inclusive", provenance: PROVENANCE };
const ENTRY = { productId: UUID, sellUnit: "each", segments: [SEGMENT] };
const FRESHNESS = {
  offlineMode: "allow_cached",
  maxStalenessSeconds: 86400,
  warnAfterSeconds: 43200,
  onlineWindowSeconds: 360,
  pollIntervalSeconds: 300,
  policySource: "system",
  policyRevisionId: null,
};
const MANIFEST = {
  authority: "pricing",
  storeRevision: 7,
  timeBasisEpoch: 0,
  serverTime: AT,
  contentHash: HASH,
  entryCount: 1,
  urgent: false,
  freshness: FRESHNESS,
};

describe("pricing/pos-pricing.yaml — operations (RTV-20 B1)", () => {
  it("is OpenAPI 3.1 at 1.0.0-draft and declares exactly the four operations, none contract-only", () => {
    expect(docs[POS]!.openapi).toBe("3.1.0");
    expect(infoOf(POS).version).toBe("1.0.0-draft");
    const declared = Object.entries(docs[POS]!.paths ?? {}).flatMap(([path, item]) =>
      Object.entries(item).map(([method, op]) => `${method} ${path} ${op.operationId} ${op["x-runtime-status"] ?? "implemented"}`),
    );
    expect(declared.sort()).toEqual(OPERATIONS.map((o) => `${o.method} ${o.path} ${o.id} implemented`).sort());
    const others = operationIdsExcept(contracts, POS);
    for (const { id } of OPERATIONS) expect(others.has(id)).toBe(false);
  });

  it.each(OPERATIONS)("$id: device only, capability header first, the exact status set", ({ path, method, statuses }) => {
    const op = operation(POS, path, method);
    expect(op.security).toEqual([{ device: [] }]);
    expect(op.parameters?.[0]).toEqual({ $ref: "#/components/parameters/PosPricingCapable" });
    expect(Object.keys(op.responses ?? {}).sort()).toEqual([...statuses].sort());
    for (const status of ["200", "202", "304"]) {
      const response = op.responses?.[status];
      if (response) expect(response.headers?.["X-Server-Time"]).toEqual({ $ref: "#/components/headers/ServerTime" });
    }
  });

  it("the capability header is required, `1`, and its absence is a 409, not a 400", () => {
    const header = docs[POS]!.components?.parameters?.["PosPricingCapable"];
    expect(header).toMatchObject({ name: "X-Pos-Pricing-Capable", in: "header", required: true, schema: { const: "1" } });
    expect(flat(header?.description)).toContain("`409 pos_upgrade_required`, not `400`: the server checks this header itself, before it validates the request");
    expect(flat(contractReader(docs[POS]!).responseDescription("SnapshotConflict"))).toContain("pricing_revision_superseded");
  });

  it("a 400 or a 404 is final for both reports, so a till's queue always drains", () => {
    expect(flat(operation(POS, `${BASE}/acks`, "post").description)).toContain("`400` and `404` are final");
    const incidents = flat(operation(POS, `${BASE}/clock-incidents`, "post").description);
    expect(incidents).toContain("`404` is final");
    expect(incidents).toContain("`401`, `409`, `5xx` and no answer keep them");
  });

  it("If-None-Match takes one tag, strong or weak; a wildcard or a list is refused", () => {
    const pattern = new RegExp(String(docs[POS]!.components?.parameters?.["IfNoneMatch"]?.schema?.["pattern"]));
    for (const tag of ['"7.0.p.3f"', 'W/"7.0.p.3f"']) expect(pattern.test(tag)).toBe(true);
    for (const tag of ["*", '"a", "b"', "7.0", '""', '"a b"']) expect(pattern.test(tag)).toBe(false);
  });

  it("the ETag covers the pair, the authority and the settings revision, and a 304 is a check of the applied pair", () => {
    const text = flat(operation(POS, `${BASE}/manifest`, "get").description);
    expect(text).toContain("The tag covers `storeRevision`, `timeBasisEpoch`, `authority` and `freshness.policyRevisionId`, and nothing else");
    expect(text).toContain("the manifest whose pair it has **applied**");
    expect(text).toContain("`*` and a list are `400`");
  });

  it("says that 24 h is not a selling stop, names the reserved path and leaves the deferred fields out", () => {
    expect(infoOf(POS).text).toContain("Staleness is not a selling stop");
    expect(infoOf(POS).text).toContain("`GET /api/pos/v1/pricing/deltas` is a reserved path");
    const names = Object.values(docs[POS]!.components?.schemas ?? {}).flatMap((s) => Object.keys(s.properties ?? {}));
    expect(names).not.toContain("criticalRevision");
    expect(names).not.toContain("offlinePolicy");
  });
});

describe("pricing/pos-pricing.yaml — shapes (RTV-20 B1)", () => {
  it("manifest: no revision means no hash and no entry; `freshness` is optional", () => {
    const none = { ...MANIFEST, authority: "legacy", storeRevision: null, contentHash: null, entryCount: 0 };
    expectCases(validator(POS, "PricingManifest"), [
      ["full", MANIFEST, true],
      ["without freshness", without(MANIFEST, "freshness"), true],
      ["no revision", none, true],
      ["no revision with a hash", { ...none, contentHash: HASH }, false],
      ["no revision with entries", { ...none, entryCount: 1 }, false],
      ["a revision without a hash", { ...MANIFEST, contentHash: null }, false],
      ["cutover_in_progress is never served", { ...MANIFEST, authority: "cutover_in_progress" }, false],
      ["without urgent", without(MANIFEST, "urgent"), false],
      ["the policy bundle as source", { ...MANIFEST, freshness: { ...FRESHNESS, policySource: "policy_bundle", policyRevisionId: "b1" } }, true],
      ["unknown mode", { ...MANIFEST, freshness: { ...FRESHNESS, offlineMode: "block" } }, false],
    ]);
  });

  it("snapshot page: hash and count on the last page only", () => {
    const last = { storeRevision: 7, timeBasisEpoch: 0, serverTime: AT, entries: [ENTRY], nextPageToken: null, entryCount: 1, contentHash: HASH };
    const middle = without(without({ ...last, nextPageToken: "t" }, "entryCount"), "contentHash");
    expectCases(validator(POS, "PricingSnapshotPage"), [
      ["last page", last, true],
      ["last page without the hash", without(last, "contentHash"), false],
      ["last page without the count", without(last, "entryCount"), false],
      ["middle page", middle, true],
      ["middle page with a hash", { ...middle, contentHash: HASH }, false],
      ["middle page with a count", { ...middle, entryCount: 1 }, false],
      ["empty projection", { ...last, entries: [], entryCount: 0 }, true],
    ]);
  });

  it("entry and segment: at least one segment, millisecond UTC bounds, decimal strings, pricing provenance", () => {
    const entry = (segment: Record<string, unknown>) => ({ ...ENTRY, segments: [segment] });
    expectCases(validator(POS, "PricingEntry"), [
      ["open-ended", ENTRY, true],
      ["closed", entry({ ...SEGMENT, to: LATER }), true],
      ["no segment", { ...ENTRY, segments: [] }, false],
      ["no milliseconds", entry({ ...SEGMENT, from: "2027-01-01T00:00:00Z" }), false],
      ["microseconds", entry({ ...SEGMENT, to: "2027-01-02T00:00:00.000200Z" }), false],
      ["an offset", entry({ ...SEGMENT, from: "2027-01-01T02:00:00.000+02:00" }), false],
      ["a number amount", entry({ ...SEGMENT, amount: 12.5 }), false],
      ["a negative amount", entry({ ...SEGMENT, amount: "-1" }), false],
      ["legacy provenance", entry({ ...SEGMENT, provenance: { origin: "legacy", sourceScope: "legacy_tenant", catalogCursor: "c" } }), false],
      ["without `to`", entry(without(SEGMENT, "to")), false],
    ]);
  });

  it("the provenance variant has the same wire shape as the two other copies, which name this file", () => {
    const shape = (id: string) => {
      const { ["x-shared-with"]: _shared, ...rest } = contractReader(docs[id]!).shape(schema(id, "PricingProvenancePricing")) as Record<string, unknown>;
      return rest;
    };
    expect(shape(POS)).toEqual(shape("sales"));
    expect(shape(POS)).toEqual(shape("price-inquiry"));
    for (const id of ["sales", "price-inquiry"]) {
      expect(schema(id, "PricingProvenance")["x-shared-with"]).toContain("pricing/pos-pricing.yaml");
    }
  });

  it("ack: failureCode only with failed, deviceAppliedAt only with applied", () => {
    const received = { status: "received", storeRevision: 7, timeBasisEpoch: 0, clockState: "anchored" };
    const applied = { ...received, status: "applied", deviceAppliedAt: AT };
    const failed = { ...received, status: "failed", failureCode: "hash_mismatch" };
    expectCases(validator(POS, "PricingAck"), [
      ["received", received, true],
      ["applied", applied, true],
      ["failed", failed, true],
      ["applied without a time", without(applied, "deviceAppliedAt"), false],
      ["failed without a code", without(failed, "failureCode"), false],
      ["failed with an unknown code", { ...failed, failureCode: "other" }, false],
      ["received with a code", { ...received, failureCode: "storage" }, false],
      ["received with a time", { ...received, deviceAppliedAt: AT }, false],
      ["without the clock state", without(applied, "clockState"), false],
      ["a device id in the body", { ...received, deviceId: UUID }, false],
    ]);
  });

  it("clock incidents: 1 to 100 per report, never a negative size", () => {
    const incident = { kind: "ran_ahead", untrustedEpisode: 1, byMs: 130000, trustedFloor: AT, from: AT, anchoredAt: LATER };
    const report = (n: number, value: unknown = incident) => ({ incidents: Array.from({ length: n }, () => value) });
    expectCases(validator(POS, "PricingClockIncidentReport"), [
      ["one", report(1), true],
      ["rolled back", report(1, { ...incident, kind: "rolled_back" }), true],
      ["one hundred", report(100), true],
      ["none", report(0), false],
      ["one hundred and one", report(101), false],
      ["negative", report(1, { ...incident, byMs: -1 }), false],
      ["without the episode", report(1, without(incident, "untrustedEpisode")), false],
    ]);
  });
});

interface StoredSegment { productId: string; from: string; to: string | null; amount: string; priceEventId: string }
interface Segment { from: string; to: string | null; amount: string; currencyCode: string; taxPriceBasis: string; provenance: typeof PROVENANCE }
interface Entry { productId: string; sellUnit: string; segments: Segment[] }
interface Vector {
  name: string;
  floor?: string;
  stored?: StoredSegment[];
  entries: Entry[];
  expected: { entryCount: number; canonical: string; contentHash: string };
}

/** The info section's rule, written from its text: one JSON line per segment, sorted by key and start. */
function canonical(entries: readonly Entry[]): string {
  const compare = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
  return entries
    .flatMap(({ productId, sellUnit, segments }) => segments.map((segment) => ({ productId, sellUnit, segment })))
    .sort(
      (a, b) =>
        compare(a.productId, b.productId) || compare(a.sellUnit, b.sellUnit) || compare(a.segment.from, b.segment.from),
    )
    .map(({ productId, sellUnit, segment: s }) => {
      const p = s.provenance;
      const line = [productId, sellUnit, s.from, s.to, s.amount, s.currencyCode, s.taxPriceBasis];
      return `${JSON.stringify([...line, p.origin, p.sourceScope, p.priceEventId, p.priceKind, p.pricingRevision])}\n`;
    })
    .join("");
}

/** A stored microsecond bound, truncated to the whole millisecond. */
const truncate = (instant: string): string => instant.replace(/(\.\d{3})\d{3}Z$/, "$1Z");

describe("contentHash golden vectors (RTV-20 B1)", () => {
  const file = resolve(__dirname, "../../../../packages/contracts/fixtures/pos-pricing/content-hash-vectors.json");
  const { vectors } = JSON.parse(readFileSync(file, "utf8")) as { vectors: Vector[] };
  const named = (name: string): Vector => vectors.find((v) => v.name === name)!;

  it.each(vectors.map((v) => [v.name, v] as const))("%s", (_name, vector) => {
    const valid = validator(POS, "PricingEntry");
    for (const entry of vector.entries) expect(valid(entry)).toBe(true);
    const text = canonical(vector.entries);
    expect(text).toBe(vector.expected.canonical);
    expect(`sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`).toBe(vector.expected.contentHash);
    expect(vector.entries.length).toBe(vector.expected.entryCount);
  });

  it("the info section states the line the vectors use, field by field", () => {
    expect(infoOf(POS).text).toContain(
      "`[productId, sellUnit, from, to, amount, currencyCode, taxPriceBasis, origin, sourceScope, priceEventId, priceKind, pricingRevision]`",
    );
    expect(infoOf(POS).text).toContain("both bounds are truncated to the whole millisecond");
  });

  it("the resolver truncates the same way, so a revalidation agrees with the projection", () => {
    expect(new Date("2027-01-01T00:00:00.000900Z").toISOString()).toBe(truncate("2027-01-01T00:00:00.000900Z"));
  });

  it("an amount is hashed as served, never reformatted", () => {
    expect(named("amount-is-not-reformatted").expected.contentHash).not.toBe(named("single-open-segment").expected.contentHash);
  });

  it("stored bounds are truncated, then emptied and past segments dropped, before counting and hashing", () => {
    const vector = named("bounds-truncated-and-floor");
    const floor = truncate(vector.floor!);
    const kept = vector
      .stored!.map((s) => ({ ...s, from: truncate(s.from), to: s.to === null ? null : truncate(s.to) }))
      .filter((s) => s.from !== s.to && (s.to === null || s.to > floor));
    const served = vector.entries.flatMap((e) =>
      e.segments.map((s) => ({ productId: e.productId, from: s.from, to: s.to, amount: s.amount, priceEventId: s.provenance.priceEventId })),
    );
    expect(kept).toEqual(served);
    expect(new Set(kept.map((s) => s.productId)).size).toBe(vector.expected.entryCount);
  });
});

describe("the additions to the existing contracts (RTV-20 B1)", () => {
  it("read-down 1.3.0-draft: the optional capability header and 409 on both reads", () => {
    expect(infoOf("read-down").version).toBe("1.3.0-draft");
    const ref = { $ref: "#/components/parameters/PosPricingCapable" };
    for (const path of ["/api/pos/v1/catalog/snapshot", "/api/pos/v1/catalog/deltas"]) {
      expect(operation("read-down", path, "get").parameters).toContainEqual(ref);
      expect(operation("read-down", path, "get").responses).toHaveProperty("409");
    }
    const header = docs["read-down"]!.components?.parameters?.["PosPricingCapable"];
    expect(header).toMatchObject({ name: "X-Pos-Pricing-Capable", required: false, schema: { const: "1" } });
    expect(flat(contractReader(docs["read-down"]!).responseDescription("SnapshotRequired"))).toContain("pos_upgrade_required");
  });

  it("read-down: a price-less row is a sellable row without `price`, and `price` stays required and non-null", () => {
    const row = schema("read-down", "SellableCatalogRow");
    const unpriced = schema("read-down", "UnpricedCatalogRow");
    expect(row.required).toContain("price");
    expect(row.properties?.["price"]).toEqual({ $ref: "#/components/schemas/Money" });
    expect(unpriced.required).toEqual(row.required?.filter((f) => f !== "price"));
    const shape = (name: string) => contractReader(docs["read-down"]!).shape(schema("read-down", name).properties) as Record<string, unknown>;
    expect(shape("UnpricedCatalogRow")).toEqual(without(shape("SellableCatalogRow"), "price"));
    expect(schema("read-down", "CatalogSnapshotPage").required).toEqual(["items", "cursor", "next_page_token"]);
    expect(schema("read-down", "CatalogDeltaOp").required).toEqual(["op", "product_id", "row_cursor"]);
    const item = { product_id: UUID, sku: "S", name: "N", aliases: [], tax_category: "standard", active: true, row_cursor: "c" };
    expectCases(validator("read-down", "CatalogSnapshotPage"), [
      ["a legacy page", { items: [], cursor: "c", next_page_token: null }, true],
      ["price-less rows only", { items: [], unpriced_items: [item], cursor: "c", next_page_token: null }, true],
      ["a price-less row among the sellable ones", { items: [item], cursor: "c", next_page_token: null }, false],
    ]);
  });

  it("sales 1.33.0-draft: both capture fields are optional, strict, request-only and outside the payload hash", () => {
    const { version, text } = infoOf("sales");
    expect(version).toBe("1.33.0-draft");
    expect(text).toContain("RTV-20 slice B1 (1.33.0-draft; [GATED: contract]");
    expect(text).toContain("Neither is part of the `payload_hash`");
    for (const [owner, field, name] of [
      ["CaptureSaleLine", "pricingCapture", "CaptureSaleLinePricingCapture"],
      ["CaptureSaleRequest", "pricingContext", "CaptureSalePricingContext"],
    ] as const) {
      expect(schema("sales", owner).properties?.[field]).toEqual({ $ref: `#/components/schemas/${name}` });
      expect(schema("sales", owner).required).not.toContain(field);
      // Referenced once, by the request: no response echoes it.
      expect(JSON.stringify(docs["sales"]).split(`#/components/schemas/${name}"`)).toHaveLength(2);
      expect(flat(operation("sales", "/api/pos/v1/sales", "post").description)).toContain(field);
      expect(flat(JSON.stringify(docs["sale-quarantine"]).replace(/\\n/g, " "))).toContain(field);
    }
    const line = { pricedAt: AT, timeBasisEpoch: 0, stale: false, clockState: "anchored", untrustedEpisode: null, pricedAtUpper: AT };
    expectCases(validator("sales", "CaptureSaleLinePricingCapture"), [
      ["anchored", line, true],
      ["unverified", { ...line, clockState: "unverified", untrustedEpisode: 3, pricedAtUpper: LATER }, true],
      ["without the upper bound", without(line, "pricedAtUpper"), false],
      ["unknown state", { ...line, clockState: "ok" }, false],
      ["unknown field", { ...line, criticalRevision: 1 }, false],
    ]);
    const sale = { appliedRevision: 7, stale: false, clockState: "anchored", offlineMode: "allow_cached", lastPricingCheckAt: AT };
    expectCases(validator("sales", "CaptureSalePricingContext"), [
      ["pricing", sale, true],
      ["legacy authority, never checked", { ...sale, appliedRevision: null, lastPricingCheckAt: null }, true],
      ["without the mode", without(sale, "offlineMode"), false],
    ]);
  });

  it("change sets 1.1.0-draft: `critical` is optional everywhere, defaults on create only, and keeps four eyes", () => {
    const { version, text } = infoOf("price-change-sets");
    expect(version).toBe("1.1.0-draft");
    expect(text).toContain("an independent second person still approves it before publication");
    const flag = (name: string) => schema("price-change-sets", name).properties?.["critical"];
    expect(flag("CreatePriceChangeSetRequest")).toMatchObject({ type: "boolean", default: false });
    expect(flat(flag("CreatePriceChangeSetRequest")?.["description"])).toContain("with `standard` it is `400 validation_error`");
    expect(flag("UpdatePriceChangeSetRequest")).not.toHaveProperty("default");
    for (const name of ["CreatePriceChangeSetRequest", "UpdatePriceChangeSetRequest", "PriceChangeSetHeader"]) {
      expect(flag(name)?.["type"]).toBe("boolean");
      expect(schema("price-change-sets", name).required).not.toContain("critical");
    }
  });

  it("stores 1.7.0-draft (D2; now 1.9.0-draft, RTV-70 and RTV-73): the new 409 code and an optional preview field, with the blocker enum unchanged", () => {
    expect(infoOf("stores.openapi").version).toBe("1.9.0-draft");
    const conflict = operation("stores.openapi", "/api/v1/stores/{store_id}", "patch").responses?.["409"];
    expect(flat(conflict?.description)).toContain("`pricing_authority_blocks_timezone_change`");
    const preview = schema("stores.openapi", "StoreTimezoneChangePreview");
    expect(preview.properties?.["pricing_authority_blocks_change"]?.["type"]).toBe("boolean");
    expect(preview.required).not.toContain("pricing_authority_blocks_change");
    expect(JSON.stringify(preview.properties?.["blockers"])).toContain('"enum":["store_has_open_shift"]');
  });
});
