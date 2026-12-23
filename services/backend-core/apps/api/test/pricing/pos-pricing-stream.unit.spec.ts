/**
 * RTV-20 B3 — the pure parts of the POS pricing stream: the projection builder against the resolver
 * itself, the pinned hash against the B1 golden vectors, the ETag, the ack fold and the request rules.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Pool } from "pg";

import { foldAck, type DeviceState } from "../../src/pricing/pos-stream/device-state";
import { appliedRevisionOf, IF_NONE_MATCH, manifestTag } from "../../src/pricing/pos-stream/manifest-tag";
import { ClockIncidentReportSchema, PricingAckSchema, SnapshotQuerySchema, type PricingAck } from "../../src/pricing/pos-stream/pos-pricing.dto";
import { keyProjector, ProjectionHasher, type ProjectionContext, type ProjectionEntry } from "../../src/pricing/pos-stream/projection";
import { ProjectionSummaries } from "../../src/pricing/pos-stream/projection-summaries";
import * as resolver from "../../src/pricing/resolution/resolve";
import { resolveTimeline } from "../../src/pricing/resolution/timeline";
import type { ResolutionPriceEvent, ResolutionZoneMembership } from "../../src/pricing/resolution/types";

const id = (n: number): string => `0a000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const TENANT = id(1);
const STORE = id(2);
const BOOK = id(3);
const ZONE = id(4);
const NORTH = id(5);
const PRODUCT = id(6);
const REVISION = 7;
const local = (text: string): Date => new Date(`${text}Z`);

function event(n: number, over: Partial<ResolutionPriceEvent>): ResolutionPriceEvent {
  return {
    id: id(n), tenantId: TENANT, priceBookId: BOOK, scope: "book", priceZoneId: null, storeId: null, productId: PRODUCT, sellUnit: "each",
    priceKind: "regular", price: "10.0000", timeBasis: "absolute", effectiveFrom: null, effectiveTo: null, effectiveFromLocal: null,
    effectiveToLocal: null, publishedInRevision: 1, endedInRevision: null, ...over,
  };
}
const membership = (n: number, zone: string, from: string, to: string | null): ResolutionZoneMembership => ({
  id: id(n), tenantId: TENANT, priceBookId: BOOK, priceZoneId: zone, storeId: STORE, effectiveFrom: new Date(from),
  effectiveTo: to === null ? null : new Date(to), publishedInRevision: 1, endedInRevision: null,
});
const context = (over: Partial<ProjectionContext> = {}): ProjectionContext => ({
  store: { id: STORE, tenantId: TENANT, timezone: "America/New_York" },
  revision: REVISION,
  floorMs: Date.parse("2026-01-01T00:00:00Z"),
  book: { id: BOOK, tenantId: TENANT, currencyCode: "EGP", taxPriceBasis: "inclusive", defaultZoneId: ZONE },
  memberships: [],
  ...over,
});
const project = (ctx: ProjectionContext, events: ResolutionPriceEvent[]) => keyProjector(ctx)(PRODUCT, "each", events);
/** The rows spec 044 §14.5 defines: the whole timeline over a window wider than every boundary, then the floor. */
function reference(ctx: ProjectionContext, events: ResolutionPriceEvent[]): unknown[] {
  const [from, end] = [Date.parse("1900-01-01T00:00:00Z"), Date.parse("9000-01-01T00:00:00Z")];
  const data = { book: ctx.book, memberships: ctx.memberships, events };
  return resolveTimeline(PRODUCT, "each", ctx.store, from, end, ctx.revision, data).flatMap(({ fromMs, toMs, result }) =>
    result.status === "priced" && toMs > ctx.floorMs
      ? [[new Date(fromMs).toISOString(), toMs === end ? null : new Date(toMs).toISOString(), result.price, result.provenance.priceEventId]]
      : [],
  );
}
const rows = (entry: ProjectionEntry | null) => (entry?.segments ?? []).map((s) => [s.from, s.to, s.amount, s.provenance.priceEventId]);
const spans = (entry: ProjectionEntry | null) => entry?.segments.map((s) => [s.from, s.to, s.amount]) ?? null;

describe("projection builder", () => {
  /** A small deterministic generator, so a failure names its seed. */
  const random = (seed: number) => () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };

  it.each(Array.from({ length: 60 }, (_, seed) => seed + 1))(
    "equals the resolver at every boundary ± 1 ms, both time bases, DST changes, overlaps and zone moves included (seed %i)",
    (seed) => {
      const next = random(seed);
      // Hours around both 2026 New York DST changes and the floor.
      const anchors = ["2025-12-30T00:00:00", "2026-03-08T00:00:00", "2026-11-01T00:00:00"].map((t) => local(t).getTime());
      const when = (): number => anchors[Math.floor(next() * 3)]! + Math.floor(next() * 96) * 1_800_000;
      const events = Array.from({ length: 2 + Math.floor(next() * 6) }, (_, i) => {
        const scope = (["book", "zone", "store"] as const)[Math.floor(next() * 3)]!;
        const from = when();
        const to = next() < 0.3 ? null : from + (1 + Math.floor(next() * 200)) * 1_800_000;
        const bounds = [new Date(from), to === null ? null : new Date(to)] as const;
        return event(100 + i, {
          scope,
          priceZoneId: scope === "zone" ? (next() < 0.5 ? ZONE : NORTH) : null,
          storeId: scope === "store" ? STORE : null,
          price: next() < 0.1 ? "1.0050" : `${10 + i}.5000`,
          ...(next() < 0.5
            ? { effectiveFrom: bounds[0], effectiveTo: bounds[1] }
            : { timeBasis: "store_local", effectiveFromLocal: bounds[0], effectiveToLocal: bounds[1] }),
        });
      });
      const memberships = [membership(50, NORTH, "2026-03-08T07:00:00Z", "2026-11-01T06:00:00Z")];
      const ctx = context({ memberships });
      const { entry } = project(ctx, events);
      const segments = entry?.segments ?? [];
      // At every floor, so segments that began long before it are covered too.
      for (const floorMs of [ctx.floorMs, ...anchors.map((t) => t + 90_000_000)]) {
        const at = { ...ctx, floorMs };
        expect([floorMs, rows(project(at, events).entry)]).toEqual([floorMs, reference(at, events)]);
      }

      const boundaries = [
        ctx.floorMs,
        ...memberships.flatMap((m) => [m.effectiveFrom.getTime(), m.effectiveTo!.getTime()]),
        ...events.flatMap((e) => {
          const interval = resolver.eventInterval(e, ctx.store.timezone)!;
          return interval.to === null ? [interval.from] : [interval.from, interval.to];
        }),
      ];
      for (const t of boundaries.flatMap((b) => [b - 1, b, b + 1]).filter((ms) => ms >= ctx.floorMs)) {
        const truth = resolver.resolvePrice(PRODUCT, "each", ctx.store, new Date(t), REVISION, { book: ctx.book, memberships, events });
        const served = segments.filter((s) => Date.parse(s.from) <= t && (s.to === null || t < Date.parse(s.to)));
        const expected = truth.status === "priced" ? [[truth.price, truth.provenance.priceEventId, truth.provenance.sourceScope]] : [];
        expect([t, served.map((s) => [s.amount, s.provenance.priceEventId, s.provenance.sourceScope])]).toEqual([t, expected]);
      }
      for (const [i, s] of segments.entries()) {
        const following = segments[i + 1];
        expect(s.to === null || (s.from < s.to && Date.parse(s.to) > ctx.floorMs)).toBe(true);
        if (following !== undefined) expect(s.to !== null && s.to <= following.from).toBe(true);
      }
    },
  );

  it("keeps the real `from` of a segment that began before the floor, drops one that ended at it, and leaves the last open", () => {
    const { entry } = project(context(), [
      event(100, { effectiveFrom: new Date("2020-01-01T00:00:00Z"), effectiveTo: new Date("2026-01-01T00:00:00Z"), price: "1.0000" }),
      event(101, { scope: "store", storeId: STORE, effectiveFrom: new Date("2025-06-01T00:00:00Z"), effectiveTo: new Date("2026-02-01T00:00:00Z"), price: "2.0000" }),
      event(102, { effectiveFrom: new Date("2026-03-01T00:00:00Z"), price: "3.0000" }),
    ]);
    expect(spans(entry)).toEqual([
      ["2025-06-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z", "2.0000"],
      ["2026-03-01T00:00:00.000Z", null, "3.0000"],
    ]);
  });

  it("does not resolve a long price history, and still finds where the held price really began", () => {
    const day = (n: number): Date => new Date(Date.parse("2024-01-01T00:00:00Z") + n * 86_400_000);
    const history = Array.from({ length: 400 }, (_, i) =>
      event(1000 + i, { effectiveFrom: day(i), effectiveTo: day(i + 1), price: `${i + 1}.0000` }));
    // A Store price held through all of it: its start is 400 boundaries back.
    const held = event(100, { scope: "store", storeId: STORE, effectiveFrom: new Date("2023-01-01T00:00:00Z"), price: "5.0000" });
    const resolved = jest.spyOn(resolver, "resolvePrice");
    const floorMs = day(399).getTime() + 1;
    expect(rows(project(context({ floorMs }), history).entry)).toEqual(reference(context({ floorMs }), history));
    resolved.mockClear();
    project(context({ floorMs }), history);
    expect(resolved.mock.calls.length).toBeLessThan(6);
    expect(spans(project(context({ floorMs }), [...history, held]).entry)).toEqual([["2023-01-01T00:00:00.000Z", null, "5.0000"]]);
    resolved.mockRestore();
  });

  it("serves an error stretch as a gap, reports it, and keeps its neighbours; an error before the floor is not reported", () => {
    const store = { scope: "store", storeId: STORE } as const;
    const { entry, errors } = project(context(), [
      event(100, { ...store, effectiveFrom: new Date("2026-02-01T00:00:00Z"), effectiveTo: new Date("2026-04-01T00:00:00Z"), price: "1.0000" }),
      event(101, { ...store, effectiveFrom: new Date("2026-03-01T00:00:00Z"), effectiveTo: new Date("2026-05-01T00:00:00Z"), price: "2.0000" }),
      event(102, { ...store, effectiveFrom: new Date("2025-02-01T00:00:00Z"), effectiveTo: new Date("2025-04-01T00:00:00Z") }),
      event(103, { ...store, effectiveFrom: new Date("2025-02-01T00:00:00Z"), effectiveTo: new Date("2025-04-01T00:00:00Z") }),
    ]);
    expect(spans(entry)).toEqual([
      ["2026-02-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z", "1.0000"],
      ["2026-04-01T00:00:00.000Z", "2026-05-01T00:00:00.000Z", "2.0000"],
    ]);
    expect(errors).toEqual(["overlap_violation"]);
  });

  it("a key with nothing left is not an entry, and an instant past year 9999 never reaches the wire", () => {
    expect(project(context(), []).entry).toBeNull();
    expect(project(context(), [event(100, { effectiveFrom: new Date("2025-01-01T00:00:00Z"), effectiveTo: new Date("2025-02-01T00:00:00Z") })]).entry).toBeNull();
    // 23:00 in New York is the next day in UTC: year 10000.
    const endOfTime = { timeBasis: "store_local", effectiveFromLocal: local("2026-01-01T00:00:00"), effectiveToLocal: local("9999-12-31T23:00:00") };
    expect(spans(project(context(), [event(100, endOfTime)]).entry)).toEqual([["2026-01-01T05:00:00.000Z", null, "10.0000"]]);
    expect(project(context(), [event(100, { timeBasis: "store_local", effectiveFromLocal: local("9999-12-31T23:00:00") })]).entry).toBeNull();
  });

  it("the golden vectors hash to their pinned values", () => {
    const file = resolve(__dirname, "../../../../packages/contracts/fixtures/pos-pricing/content-hash-vectors.json");
    const { vectors } = JSON.parse(readFileSync(file, "utf8")) as {
      vectors: { name: string; entries: ProjectionEntry[]; expected: { entryCount: number; contentHash: string } }[];
    };
    for (const v of vectors) {
      const hasher = new ProjectionHasher();
      const ordered = [...v.entries].sort((x, y) => (x.productId < y.productId ? -1 : 1));
      for (const entry of ordered) hasher.add(entry);
      expect([v.name, hasher.finish()]).toEqual([v.name, { entryCount: v.expected.entryCount, contentHash: v.expected.contentHash }]);
    }
  });
});

describe("manifest tag", () => {
  const parts = { storeId: STORE, storeRevision: 7, authority: "legacy", policyRevisionId: null } as const;

  it("changes with each covered value, fits the contract pattern and gives the pair back to its own Store only", () => {
    const tags = [
      parts, { ...parts, storeRevision: 8 }, { ...parts, storeRevision: null }, { ...parts, authority: "pricing" as const },
      { ...parts, policyRevisionId: id(9) }, { ...parts, storeId: id(8) },
    ].map(manifestTag);
    expect(new Set(tags).size).toBe(tags.length);
    for (const tag of tags) {
      expect(IF_NONE_MATCH.exec(tag)?.[1]).toBe(tag);
      expect(IF_NONE_MATCH.exec(`W/${tag}`)?.[1]).toBe(tag);
    }
    expect(tags.map((tag) => appliedRevisionOf(tag, STORE))).toEqual([7, 8, null, 7, 7, null]);
  });

  it("an unknown tag names nothing; a wildcard, a list or an unquoted value is not one tag", () => {
    for (const tag of [null, '"x"', `"7.1.l.-.${STORE}"`, `"7.0.z.-.${STORE}"`, `"99999999999999999999.0.l.-.${STORE}"`]) {
      expect(appliedRevisionOf(tag, STORE)).toBeNull();
    }
    for (const header of ["*", '"a", "b"', '"a","b"', "a", '""', `"${"a".repeat(129)}"`]) expect(IF_NONE_MATCH.test(header)).toBe(false);
  });
});

describe("ack fold", () => {
  const T1 = new Date("2026-12-01T00:00:00Z");
  const T2 = new Date("2026-12-02T00:00:00Z");
  const EMPTY: DeviceState = { received: null, applied: null, failed: null, clockState: null };
  const base = { timeBasisEpoch: 0, clockState: "anchored" } as const;
  const applied = (storeRevision: number, over = {}): PricingAck => ({ status: "applied", storeRevision, ...base, deviceAppliedAt: T1, ...over });
  const failed = (storeRevision: number, failureCode: "storage" | "transport"): PricingAck => ({ status: "failed", storeRevision, ...base, failureCode });

  it("moves forward only, and a repeat changes nothing", () => {
    const first = foldAck(EMPTY, applied(5), T1)!;
    expect(first).toEqual({ ...EMPTY, applied: { revision: 5, epoch: 0, deviceAppliedAt: T1, at: T1 }, clockState: "anchored" });
    expect(foldAck(first, applied(5, { deviceAppliedAt: T2 }), T2)).toBeNull();
    expect(foldAck(first, applied(4), T2)).toBeNull();
    expect(foldAck(first, applied(6), T2)!.applied).toMatchObject({ revision: 6, at: T2 });
  });

  it("`failed` keeps `applied`, and a repeated `failed` records only a new code", () => {
    const state = foldAck(foldAck(EMPTY, applied(5), T1)!, failed(6, "storage"), T1)!;
    expect(state.applied).toMatchObject({ revision: 5 });
    expect(foldAck(state, failed(6, "storage"), T2)).toBeNull();
    expect(foldAck(state, failed(6, "transport"), T2)!.failed).toEqual({ revision: 6, epoch: 0, code: "transport", at: T2 });
  });

  it("a late ack that still records something does not bring back an old clock state", () => {
    const state = foldAck(EMPTY, applied(6), T1)!;
    const late = foldAck(state, { status: "received", storeRevision: 5, timeBasisEpoch: 0, clockState: "suspect" }, T2)!;
    expect(late.received).toMatchObject({ revision: 5 });
    expect(late.clockState).toBe("anchored");
  });
});

describe("request rules", () => {
  const ack = { status: "received", storeRevision: 7, timeBasisEpoch: 0, clockState: "anchored" };
  const incident = {
    kind: "ran_ahead", untrustedEpisode: 1, byMs: 5, trustedFloor: "2026-12-01T00:00:00Z", from: "2026-12-01T00:00:00Z", anchoredAt: "2026-12-01T00:00:00Z",
  };
  const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, value: unknown): boolean => schema.safeParse(value).success;

  it("acks: `failureCode` only with failed, `deviceAppliedAt` only with applied, nothing the database cannot hold", () => {
    const at = { deviceAppliedAt: "2026-12-01T00:00:00.000Z" };
    const cases: [unknown, boolean][] = [
      [ack, true],
      [{ ...ack, status: "applied", ...at }, true],
      [{ ...ack, status: "failed", failureCode: "storage" }, true],
      [{ ...ack, status: "applied" }, false],
      [{ ...ack, ...at }, false],
      [{ ...ack, status: "failed" }, false],
      [{ ...ack, failureCode: "storage" }, false],
      [{ ...ack, status: "failed", failureCode: "other" }, false],
      [{ ...ack, storeRevision: 0 }, false],
      [{ ...ack, storeRevision: 1.5 }, false],
      [{ ...ack, storeRevision: 2 ** 53 }, false],
      [{ ...ack, storeRevision: "7" }, false],
      [{ ...ack, clockState: "ok" }, false],
      [{ ...ack, extra: 1 }, false],
      [{ ...ack, status: "applied", deviceAppliedAt: "0000-01-01T00:00:00Z" }, false],
      [{ ...ack, status: "applied", deviceAppliedAt: "2026-02-31T00:00:00Z" }, false],
    ];
    for (const [value, ok] of cases) expect([value, accepts(PricingAckSchema, value)]).toEqual([value, ok]);
  });

  it("incidents: 1 to 100, one per kind and episode, all or nothing", () => {
    const cases: [unknown[], boolean][] = [
      [[incident], true],
      [[incident, { ...incident, kind: "rolled_back" }], true],
      [[incident, incident], false],
      [[incident, { ...incident, untrustedEpisode: 2, byMs: -1 }], false],
      [[{ ...incident, byMs: 2 ** 53 }], false],
      [[], false],
      [Array.from({ length: 101 }, (_, i) => ({ ...incident, untrustedEpisode: i + 1 })), false],
    ];
    for (const [incidents, ok] of cases) expect([incidents.length, accepts(ClockIncidentReportSchema, { incidents })]).toEqual([incidents.length, ok]);
  });

  it("snapshot query: whole numbers in range, one value each, no unknown parameter", () => {
    const query = { revision: "7", epoch: "0" };
    expect(SnapshotQuerySchema.parse({ ...query, limit: "1000" })).toEqual({ revision: 7, epoch: 0, limit: 1000 });
    for (const bad of [
      { epoch: "0" }, { revision: "7" }, { ...query, revision: "0" }, { ...query, revision: "7.0" }, { ...query, revision: ["7", "8"] },
      { ...query, epoch: "-1" }, { ...query, limit: "0" }, { ...query, limit: "1001" }, { ...query, limit: "" }, { ...query, page_token: "" },
      { ...query, branch: "x" }, { ...query, revision: "9999999999999999" },
    ]) {
      expect([bad, accepts(SnapshotQuerySchema, bad)]).toEqual([bad, false]);
    }
  });
});

describe("projection summaries", () => {
  const key = (storeId: string) => ({ tenantId: TENANT, storeId, timezone: "UTC", revision: 1, floorMs: 0 });

  /** A pool whose tenant has no Book (an empty projection), holding each build until released. */
  function gatedPool(fail = false) {
    const state = { open: 0, most: 0, connects: 0 };
    let release = (): void => undefined;
    const gate = new Promise<void>((go) => { release = go; });
    const client = {
      query: async (sql: string) => {
        if (typeof sql === "string" && sql.includes("price_books")) {
          await gate;
          if (fail) throw new Error("connection lost");
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => { state.open -= 1; },
    };
    const connect = async () => {
      state.connects += 1;
      state.open += 1;
      state.most = Math.max(state.most, state.open);
      return client;
    };
    return { pool: { connect } as unknown as Pool, state, release: () => release() };
  }

  it("one build per projection, at most two at a time, and the result is kept", async () => {
    const { pool, state, release } = gatedPool();
    const summaries = new ProjectionSummaries(pool);
    const stores = [id(20), id(21), id(22), id(23)];
    const asked = stores.flatMap((s) => [summaries.get(key(s)), summaries.get(key(s))]);
    release();
    const answers = await Promise.all(asked);
    expect(new Set(answers.map((a) => a.contentHash)).size).toBe(1);
    expect(state).toEqual({ open: 0, most: 2, connects: 4 });
    expect(summaries.peek(key(stores[0]!))).toEqual(answers[0]);
    expect(summaries.peek({ ...key(stores[0]!), timezone: "Africa/Cairo" })).toBeUndefined();
  });

  it("a failed build is not kept and frees its slot", async () => {
    const broken = gatedPool(true);
    const summaries = new ProjectionSummaries(broken.pool);
    broken.release();
    const results = await Promise.allSettled([id(20), id(21), id(22)].map((s) => summaries.get(key(s))));
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(summaries.peek(key(id(20)))).toBeUndefined();
    await expect(summaries.get(key(id(20)))).rejects.toThrow("connection lost");
  });
});
