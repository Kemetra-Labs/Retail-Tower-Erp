/** RTV-21 — the pure rules of the cutover and the rollback: evidence, legacy targets, an unanswered COMMIT. */
import { checkEvidence, type CutoverEvidence } from "../../src/pricing/cutover/evidence";
import { targetOf } from "../../src/pricing/cutover/rollback";

const TENANT = "t";
const AT = "2026-12-01T00:00:00.000Z";
const items = (names: string[], at = AT) => Object.fromEntries(names.map((n) => [n, { ref: n, at }]));
const REHEARSAL = ["census", "exceptionCensusZero", "importAndDelta", "releaseWithC1", "b6InForce"];
const rehearsal: CutoverEvidence = { level: "rehearsal", items: items(REHEARSAL) };
const rules = { tenantId: TENANT, rehearsalTenantId: TENANT, lastFlipAt: null };

describe("checkEvidence", () => {
  it("accepts a complete rehearsal for the rehearsal tenant", () => {
    expect(() => checkEvidence(rehearsal, rules)).not.toThrow();
  });

  it("refuses a rehearsal for another tenant", () => {
    expect(() => checkEvidence(rehearsal, { ...rules, rehearsalTenantId: null })).toThrow("rehearsal_tenant_only");
  });

  it("refuses a real tenant's cutover on rehearsal evidence", () => {
    expect(() => checkEvidence({ level: "activation", items: rehearsal.items }, rules)).toThrow("evidence_missing");
  });

  it("refuses an item with no date", () => {
    const broken = { ...rehearsal, items: { ...rehearsal.items, census: { ref: "x", at: "soon" } } };
    expect(() => checkEvidence(broken, rules)).toThrow("evidence_missing");
  });

  it("refuses a null item as missing evidence", () => {
    const broken = { ...rehearsal, items: { ...rehearsal.items, census: null } } as unknown as CutoverEvidence;
    expect(() => checkEvidence(broken, rules)).toThrow("evidence_missing");
  });

  it("expires only the evidence about the tenant's data at the last flip", () => {
    const later = new Date("2026-12-02T00:00:00.000Z");
    expect(() => checkEvidence(rehearsal, { ...rules, lastFlipAt: later })).toThrow("evidence_stale");
    const fresh = { ...rehearsal, items: { ...rehearsal.items, ...items(["census", "exceptionCensusZero", "importAndDelta"], "2026-12-03T00:00:00.000Z") } };
    expect(() => checkEvidence(fresh, { ...rules, lastFlipAt: later })).not.toThrow();
  });
});

describe("targetOf (R1 reverse projection)", () => {
  const stores = (o: Record<string, string | null>) => new Map(Object.entries(o));

  it("keeps the Book price as the default and overrides only the Stores that differ", () => {
    const t = targetOf({ book: "10.0000", stores: stores({ a: "10.0000", b: "12.0000" }) });
    expect([t.book, [...t.stores]]).toEqual(["10.0000", [["b", "12.0000"]]]);
  });

  it("writes a Book change over a Store that keeps its old price", () => {
    const t = targetOf({ book: "11.0000", stores: stores({ a: "10.0000" }) });
    expect([t.book, [...t.stores]]).toEqual(["11.0000", [["a", "10.0000"]]]);
  });

  it("clears the default when a Store must show no price, and overrides every priced Store", () => {
    const t = targetOf({ book: "10.0000", stores: stores({ a: "10.0000", b: null }) });
    expect([t.book, [...t.stores]]).toEqual([null, [["a", "10.0000"]]]);
  });
});
