/**
 * RT-1485 PR-16a-2b — the pure §4.3 diff of the repeatable legacy import (spec 044 §4.3 step 3,
 * spec 041 §3.1, Q-6). Example cases for every outcome, then a seeded randomized check that
 * applying the plan to any valid timeline gives, per key, no overlap, exactly the legacy value from
 * `T` on (open-ended), and an untouched history before `T`.
 */
import { earliestChangeAt, isEmptyDelta, planLegacyDelta, type BookEvent, type DeltaContext, type DeltaPlan } from "../../src/pricing/legacy-import/legacy-import-delta";
import type { PlannedEvent } from "../../src/pricing/legacy-import/legacy-import-plan";

const AT = new Date("2026-11-23T10:00:00.000Z");
/** `AT` in Cairo (UTC+2) and London (UTC+0), as wall clocks. */
const CAIRO_T = new Date("2026-11-23T12:00:00.000Z");
const LONDON_T = new Date("2026-11-23T10:00:00.000Z");
const S1 = "s1";
const S2 = "s2";
const Z1 = "z1";
const ctx: DeltaContext = { at: AT, bookCurrency: "EGP", bookZone: "Europe/London", storeZones: new Map([[S1, "Africa/Cairo"], [S2, "Europe/London"]]) };

const local = (iso: string): Date => new Date(`${iso}Z`);
let seq = 0;
function ev(over: Partial<BookEvent> & Pick<BookEvent, "scope" | "productId">): BookEvent {
  seq += 1;
  return {
    id: over.id ?? `e${seq}`,
    zoneId: null,
    storeId: null,
    price: "10.0000",
    currencyCode: "EGP",
    timeBasis: "store_local",
    from: local("2026-11-01T00:00:00"),
    to: null,
    ...over,
  };
}
const book = (productId: string, price: string): PlannedEvent => ({ scope: "book", storeId: null, productId, price, fromLocal: LONDON_T });
const store = (storeId: string, productId: string, price: string): PlannedEvent => ({
  scope: "store",
  storeId,
  productId,
  price,
  fromLocal: storeId === S1 ? CAIRO_T : LONDON_T,
});

const outcomesOf = (p: DeltaPlan) => Object.fromEntries(Object.entries(p.outcomes).filter(([, n]) => n > 0));

describe("planLegacyDelta", () => {
  it("first import: every planned row is new from its MC-1 start, nothing ended", () => {
    const p = planLegacyDelta([book("p1", "10.0000"), store(S1, "p1", "9.0000")], [], ctx);
    expect(p.events).toEqual([
      { scope: "book", storeId: null, productId: "p1", price: "10.0000", timeBasis: "store_local", from: LONDON_T, supersedes: null },
      { scope: "store", storeId: S1, productId: "p1", price: "9.0000", timeBasis: "store_local", from: CAIRO_T, supersedes: null },
    ]);
    expect([p.supersede, p.cancel, p.heads]).toEqual([[], [], []]);
    expect(outcomesOf(p)).toEqual({ new: 2 });
  });

  it("unchanged: an open-ended row with the same price and currency is kept, whatever its source; an empty diff", () => {
    const p = planLegacyDelta([book("p1", "10.0000")], [ev({ scope: "book", productId: "p1" })], ctx);
    expect(isEmptyDelta(p)).toBe(true);
    expect(outcomesOf(p)).toEqual({ unchanged: 1 });
  });

  it("changed: supersedes the covering row with a head [from, T) and writes the new value from T, naming the replaced row", () => {
    const old = ev({ id: "old", scope: "store", storeId: S1, productId: "p1", price: "9.0000" });
    const p = planLegacyDelta([store(S1, "p1", "9.5000")], [old], ctx);
    expect(p.supersede).toEqual(["old"]);
    expect(p.heads).toEqual([{ replaced: "old", until: CAIRO_T }]);
    expect(p.events).toEqual([{ scope: "store", storeId: S1, productId: "p1", price: "9.5000", timeBasis: "store_local", from: CAIRO_T, supersedes: "old" }]);
    expect(outcomesOf(p)).toEqual({ changed: 1 });
  });

  it("a different currency on the row is a change", () => {
    const p = planLegacyDelta([book("p1", "10.0000")], [ev({ id: "old", scope: "book", productId: "p1", currencyCode: "USD" })], ctx);
    expect(p.supersede).toEqual(["old"]);
    expect(outcomesOf(p)).toEqual({ changed: 1 });
  });

  it("gone: legacy no longer has the price, so the row ends at T (head kept)", () => {
    const p = planLegacyDelta([], [ev({ id: "old", scope: "store", storeId: S1, productId: "p1" })], ctx);
    expect(p.supersede).toEqual(["old"]);
    expect(p.heads).toEqual([{ replaced: "old", until: CAIRO_T }]);
    expect(p.events).toEqual([]);
    expect(outcomesOf(p)).toEqual({ gone: 1 });
  });

  it("a bounded row with the same value does not match: it is replaced by an open one at T", () => {
    const bounded = ev({ id: "b", scope: "book", productId: "p1", to: local("2026-12-31T00:00:00") });
    const p = planLegacyDelta([book("p1", "10.0000")], [bounded], ctx);
    expect(p.supersede).toEqual(["b"]);
    expect(p.heads).toEqual([{ replaced: "b", until: LONDON_T }]);
    expect(p.events).toHaveLength(1);
    expect(p.events[0]).toMatchObject({ price: "10.0000", from: LONDON_T, supersedes: "b" });
  });

  it("a future-dated row is cancelled; history ending at or before T stays", () => {
    const history = ev({ id: "h", scope: "book", productId: "p1", price: "8.0000", to: local("2026-11-10T00:00:00") });
    const current = ev({ id: "c", scope: "book", productId: "p1", from: local("2026-11-10T00:00:00"), to: local("2026-12-01T00:00:00") });
    const future = ev({ id: "f", scope: "book", productId: "p1", price: "11.0000", from: local("2026-12-01T00:00:00") });
    const p = planLegacyDelta([book("p1", "10.0000")], [history, current, future], ctx);
    expect(p.cancel).toEqual(["f"]);
    expect(p.supersede).toEqual(["c"]);
    expect(p.heads).toEqual([{ replaced: "c", until: LONDON_T }]);
    expect(p.events).toEqual([{ scope: "book", storeId: null, productId: "p1", price: "10.0000", timeBasis: "store_local", from: LONDON_T, supersedes: "c" }]);
  });

  it("a future-only key that legacy also prices gets its value from T and the future row is cancelled", () => {
    const future = ev({ id: "f", scope: "book", productId: "p1", from: local("2026-12-01T00:00:00") });
    const p = planLegacyDelta([book("p1", "10.0000")], [future], ctx);
    expect(p.cancel).toEqual(["f"]);
    expect(p.events[0]).toMatchObject({ from: LONDON_T, supersedes: null });
    expect(outcomesOf(p)).toEqual({ changed: 1 });
  });

  it("Zone rows are not representable in legacy: ended at T, or cancelled when they start later", () => {
    const current = ev({ id: "zc", scope: "zone", zoneId: Z1, productId: "p1" });
    const future = ev({ id: "zf", scope: "zone", zoneId: Z1, productId: "p2", from: local("2026-12-01T00:00:00") });
    const p = planLegacyDelta([], [current, future], ctx);
    expect(p.supersede).toEqual(["zc"]);
    expect(p.heads).toEqual([{ replaced: "zc", until: LONDON_T }]);
    expect(p.cancel).toEqual(["zf"]);
    expect(outcomesOf(p)).toEqual({ not_representable: 2 });
  });

  it("an absolute key keeps its basis: the head and the replacement are bounded at the instant T", () => {
    const abs = ev({ id: "a", scope: "store", storeId: S2, productId: "p1", timeBasis: "absolute", from: new Date("2026-11-01T00:00:00Z") });
    const p = planLegacyDelta([store(S2, "p1", "12.0000")], [abs], ctx);
    expect(p.heads).toEqual([{ replaced: "a", until: AT }]);
    expect(p.events).toEqual([{ scope: "store", storeId: S2, productId: "p1", price: "12.0000", timeBasis: "absolute", from: AT, supersedes: "a" }]);
  });

  it("a key with mixed bases: every active row ends without a head, and one MC-1 store_local replacement is written", () => {
    const a = ev({ id: "a", scope: "book", productId: "p1", timeBasis: "absolute", from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-05T00:00:00Z") });
    const l = ev({ id: "l", scope: "book", productId: "p1", from: local("2026-11-05T00:00:00") });
    const f = ev({ id: "f", scope: "book", productId: "p1", timeBasis: "absolute", from: new Date("2026-12-24T00:00:00Z") });
    const p = planLegacyDelta([book("p1", "10.0000")], [a, l, f], ctx);
    expect(new Set(p.supersede)).toEqual(new Set(["a", "l"]));
    expect(p.cancel).toEqual(["f"]);
    expect(p.heads).toEqual([]);
    expect(p.events).toEqual([{ scope: "book", storeId: null, productId: "p1", price: "10.0000", timeBasis: "store_local", from: LONDON_T, supersedes: null }]);
    expect(outcomesOf(p)).toEqual({ mixed_basis: 1 });
  });

  it("a store key is bounded in its own Store's zone, a book key in the MC-1 book zone", () => {
    const p = planLegacyDelta([], [ev({ id: "s", scope: "store", storeId: S1, productId: "p" }), ev({ id: "b", scope: "book", productId: "p" })], ctx);
    expect(p.heads).toEqual([
      { replaced: "b", until: LONDON_T },
      { replaced: "s", until: CAIRO_T },
    ]);
  });

  describe("DST fall-back (Europe/London, 2026-10-25 02:00 BST → 01:00 GMT)", () => {
    const run1 = new Date("2026-10-25T00:50:00Z"); // 01:50 BST, the first 01:50
    const run2 = new Date("2026-10-25T01:10:00Z"); // 01:10 GMT, the second 01:10
    const london: DeltaContext = { ...ctx, at: run2, bookZone: "Europe/London", storeZones: new Map([[S2, "Europe/London"]]) };
    const wrote = ev({ id: "r1", scope: "store", storeId: S2, productId: "p", from: local("2026-10-25T01:50:00") });
    const planned = (price: string): PlannedEvent => ({ scope: "store", storeId: S2, productId: "p", price, fromLocal: local("2026-10-25T01:10:00") });

    it("a re-run in the repeated hour with no legacy change is a no-op (the earlier run's start resolves before T)", () => {
      expect(run1.getTime()).toBeLessThan(run2.getTime());
      const p = planLegacyDelta([planned("10.0000")], [wrote], london);
      expect(isEmptyDelta(p)).toBe(true);
      expect(outcomesOf(p)).toEqual({ unchanged: 1 });
    });

    // Run 0 at 00:30Z (01:30 BST, first occurrence) retired the price: the head ends at local 01:30.
    const ended = ev({ id: "h", scope: "store", storeId: S2, productId: "p", from: local("2026-10-01T00:00:00"), to: local("2026-10-25T01:30:00") });

    it("a rerun in the repeated hour leaves a head that already ended before T alone (gone stays a no-op)", () => {
      const p = planLegacyDelta([], [ended], london);
      expect(isEmptyDelta(p)).toBe(true);
      expect(outcomesOf(p)).toEqual({});
    });

    it("a price back in the repeated hour starts after the head's wall-clock end, never overlapping it", () => {
      const p = planLegacyDelta([planned("12.0000")], [ended], london);
      expect([p.supersede, p.cancel, p.heads]).toEqual([[], [], []]);
      // 01:30 local resolves to 00:30Z (Q-2), before T = 01:10Z: the price is served from T.
      expect(p.events).toEqual([expect.objectContaining({ price: "12.0000", from: local("2026-10-25T01:30:00"), supersedes: null })]);
      expect(outcomesOf(p)).toEqual({ new: 1 });
    });

    it("a changed price over a row an earlier run started in the repeated hour replaces it whole, from its start", () => {
      const p = planLegacyDelta([planned("11.0000")], [wrote], london);
      expect(p.supersede).toEqual(["r1"]);
      expect(p.heads).toEqual([]);
      expect(p.events).toEqual([expect.objectContaining({ price: "11.0000", from: local("2026-10-25T01:50:00"), supersedes: "r1" })]);
    });
  });

  it("fails loudly on a Store with no known zone (a defect, never a guess)", () => {
    expect(() => planLegacyDelta([], [ev({ scope: "store", storeId: "unknown", productId: "p" })], ctx)).toThrow(/no zone for store unknown/);
  });
});

describe("earliestChangeAt", () => {
  it("is the earliest change: a store_local bound minus 14 hours, an absolute bound as is; null for an empty plan", () => {
    const abs = ev({ id: "a", scope: "store", storeId: S2, productId: "p1", timeBasis: "absolute", from: new Date("2026-11-01T00:00:00Z") });
    const p = planLegacyDelta([store(S2, "p1", "12.0000"), store(S1, "p2", "1.0000")], [abs], ctx);
    // Absolute: AT (10:00Z). store_local Cairo 12:00 local - 14 h = 22:00Z the day before: the earliest.
    expect(earliestChangeAt(p, [abs])).toEqual(new Date("2026-11-22T22:00:00.000Z"));
    expect(earliestChangeAt(planLegacyDelta([], [], ctx), [])).toBeNull();
  });

  it("counts a cancelled row's start and handles far more rows than a call can take as arguments", () => {
    const rows = Array.from({ length: 150_000 }, (_, i) =>
      ev({ id: `x${i}`, scope: "book", productId: `p${i}`, timeBasis: "absolute", from: new Date(AT.getTime() + (i + 1) * 60_000) }),
    );
    const p = planLegacyDelta([], rows, ctx);
    expect(p.cancel).toHaveLength(150_000);
    expect(earliestChangeAt(p, rows)).toEqual(new Date(AT.getTime() + 60_000));
  });

  it("counts the start of a superseded row with no head: a mixed-basis key ends its rows whole", () => {
    const rows = [
      ev({ id: "a", scope: "store", storeId: S2, productId: "p", timeBasis: "absolute", from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-06-01T00:00:00Z") }),
      ev({ id: "l", scope: "store", storeId: S2, productId: "p", from: local("2026-06-01T01:00:00") }),
    ];
    const p = planLegacyDelta([store(S2, "p", "12.0000")], rows, ctx);
    expect([...p.supersede].sort()).toEqual(["a", "l"]);
    expect(earliestChangeAt(p, rows)).toEqual(new Date("2026-01-01T00:00:00.000Z"));
  });

  it("counts a gone row that starts exactly at Tk", () => {
    const row = ev({ id: "g", scope: "store", storeId: S2, productId: "p", from: LONDON_T });
    const p = planLegacyDelta([], [row], ctx);
    expect([p.supersede, p.heads]).toEqual([["g"], []]);
    expect(earliestChangeAt(p, [row])).toEqual(new Date(LONDON_T.getTime() - 14 * 3_600_000));
  });
});

// ---------------------------------------------------------------------------------------------
// Randomized: apply the plan to a generated valid timeline and check the §4.3 postconditions.
// ---------------------------------------------------------------------------------------------

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Row {
  readonly id: string;
  readonly key: string;
  readonly basis: "absolute" | "store_local";
  readonly from: number;
  readonly to: number | null;
  readonly price: string;
}

const DAY = 86_400_000;
const PRICES = ["5.0000", "7.5000", "10.0000"];

function generate(r: () => number): { active: BookEvent[]; planned: PlannedEvent[] } {
  const active: BookEvent[] = [];
  const planned: PlannedEvent[] = [];
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  for (let p = 0; p < 6; p++) {
    const keys: Array<{ scope: "book" | "store" | "zone"; storeId: string | null; zoneId: string | null }> = [
      { scope: "book", storeId: null, zoneId: null },
      { scope: "store", storeId: S1, zoneId: null },
      { scope: "store", storeId: S2, zoneId: null },
      { scope: "zone", storeId: null, zoneId: Z1 },
    ];
    for (const k of keys) {
      const mixed = r() < 0.1;
      const basis = pick(["absolute", "store_local"] as const);
      // Non-overlapping segments around AT, some open-ended, some gaps.
      let cursor = AT.getTime() - Math.floor(r() * 20) * DAY;
      const n = Math.floor(r() * 4);
      for (let i = 0; i < n; i++) {
        const from = cursor + Math.floor(r() * 3) * DAY;
        const last = i === n - 1 && r() < 0.6;
        const to = last ? null : from + (1 + Math.floor(r() * 10)) * DAY;
        const b = mixed && i % 2 === 1 ? (basis === "absolute" ? "store_local" : "absolute") : basis;
        active.push(
          ev({
            id: `${p}-${k.scope}-${k.storeId ?? k.zoneId ?? "-"}-${i}`,
            scope: k.scope,
            storeId: k.storeId,
            zoneId: k.zoneId,
            productId: `p${p}`,
            price: pick(PRICES),
            currencyCode: r() < 0.05 ? "USD" : "EGP",
            timeBasis: b,
            from: new Date(from),
            to: to === null ? null : new Date(to),
          }),
        );
        if (to === null) break;
        cursor = to;
      }
      if (k.scope !== "zone" && r() < 0.7) {
        planned.push(k.scope === "book" ? book(`p${p}`, pick(PRICES)) : store(k.storeId!, `p${p}`, pick(PRICES)));
      }
    }
  }
  return { active, planned };
}

const keyOfEvent = (e: { scope: string; storeId: string | null; zoneId?: string | null; productId: string }) =>
  `${e.scope}|${e.scope === "zone" ? e.zoneId : (e.storeId ?? "-")}|${e.productId}`;

function apply(active: readonly BookEvent[], p: DeltaPlan): Row[] {
  const ended = new Set([...p.supersede, ...p.cancel]);
  const byId = new Map(active.map((e) => [e.id, e]));
  const rows: Row[] = active
    .filter((e) => !ended.has(e.id))
    .map((e) => ({ id: e.id, key: keyOfEvent(e), basis: e.timeBasis, from: e.from.getTime(), to: e.to?.getTime() ?? null, price: e.price }));
  for (const h of p.heads) {
    const o = byId.get(h.replaced)!;
    rows.push({ id: `${o.id}-head`, key: keyOfEvent(o), basis: o.timeBasis, from: o.from.getTime(), to: h.until.getTime(), price: o.price });
  }
  for (const e of p.events) {
    rows.push({ id: `new-${keyOfEvent({ ...e, zoneId: null })}`, key: keyOfEvent({ ...e, zoneId: null }), basis: e.timeBasis, from: e.from.getTime(), to: null, price: e.price });
  }
  return rows;
}

describe("planLegacyDelta: randomized postconditions (500 seeded timelines)", () => {
  it.each(Array.from({ length: 500 }, (_, i) => i + 1))("seed %i", (seed) => {
    const { active, planned } = generate(rng(seed));
    const p = planLegacyDelta(planned, active, ctx);
    // Every id is ended at most once, and only active ids.
    const ids = new Set(active.map((e) => e.id));
    expect(new Set([...p.supersede, ...p.cancel]).size).toBe(p.supersede.length + p.cancel.length);
    for (const x of [...p.supersede, ...p.cancel]) expect(ids.has(x)).toBe(true);
    const rows = apply(active, p);
    const want = new Map(planned.map((d) => [keyOfEvent({ ...d, zoneId: null }), d]));
    const byKey = new Map<string, Row[]>();
    for (const r of rows) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r]);
    const tOf = (key: string, basis: "absolute" | "store_local") =>
      basis === "absolute" ? AT.getTime() : (key.startsWith("store|s1|") ? CAIRO_T : LONDON_T).getTime();
    for (const key of new Set([...want.keys(), ...byKey.keys()])) {
      const krows = byKey.get(key) ?? [];
      // Q-6: one basis per key afterwards.
      expect(new Set(krows.map((r) => r.basis)).size).toBeLessThanOrEqual(1);
      // No overlap.
      const sorted = [...krows].sort((a, b) => a.from - b.from);
      for (let i = 1; i < sorted.length; i++) expect(sorted[i - 1]!.to).not.toBeNull();
      for (let i = 1; i < sorted.length; i++) expect(sorted[i - 1]!.to! <= sorted[i]!.from).toBe(true);
      // From T on: exactly the legacy value, open-ended; nothing at or after T otherwise.
      const after = krows.filter((r) => r.to === null || r.to > tOf(key, r.basis));
      const d = want.get(key);
      if (d === undefined) {
        expect(after).toEqual([]);
      } else {
        expect(after).toHaveLength(1);
        expect(after[0]!.to).toBeNull();
        expect(after[0]!.price).toBe(d.price);
        expect(after[0]!.from <= tOf(key, after[0]!.basis)).toBe(true);
      }
    }
    // History before T is unchanged: every active row that ended at or before its key's T is kept.
    for (const e of active) {
      const mixed = new Set(active.filter((x) => keyOfEvent(x) === keyOfEvent(e)).map((x) => x.timeBasis)).size > 1;
      if (!mixed && e.to !== null && e.to.getTime() <= tOf(keyOfEvent(e), e.timeBasis)) {
        expect([...p.supersede, ...p.cancel]).not.toContain(e.id);
      }
    }
    // A second run against the result is a no-op (idempotence), when no key mixed bases.
    const after: BookEvent[] = rows.map((r) => {
      const [scope, target, productId] = r.key.split("|") as ["book" | "store" | "zone", string, string];
      return {
        id: r.id,
        scope,
        zoneId: scope === "zone" ? target : null,
        storeId: scope === "store" ? target : null,
        productId,
        price: r.price,
        currencyCode: "EGP",
        timeBasis: r.basis,
        from: new Date(r.from),
        to: r.to === null ? null : new Date(r.to),
      };
    });
    expect(isEmptyDelta(planLegacyDelta(planned, after, ctx))).toBe(true);
    // ...and so is a later run with the same legacy state (the planner's starts move to the new T).
    const later = new Date(AT.getTime() + 15 * 60_000);
    const shift = (d: PlannedEvent): PlannedEvent => ({ ...d, fromLocal: new Date(d.fromLocal.getTime() + 15 * 60_000) });
    expect(isEmptyDelta(planLegacyDelta(planned.map(shift), after, { ...ctx, at: later }))).toBe(true);
  });
});
