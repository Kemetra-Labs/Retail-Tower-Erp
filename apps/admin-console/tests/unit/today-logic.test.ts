import { canOpenToday, openShiftsAllowed } from "@/attention/gates";
import { todayCopyFor } from "@/next/today/copy";
import { averageOf, percentOf, storeFigures, todayFromSummary } from "@/next/today/figures";
import { distinctRef, shortRef } from "@/next/today/format";
import {
  type Ctx,
  FORCE_CLOSED_AUDIT_READ_ENABLED,
  type Readings,
  SOURCES,
  type SourceId,
  buildQueue,
  typesForStore,
} from "@/next/today/queue";
import { tillStats } from "@/next/today/tills";
import { describe, expect, test } from "vitest";

const hidden = { status: "hidden" } as const;
function readings(over: Partial<Record<SourceId, Readings[SourceId]>> = {}): Readings {
  const base = Object.fromEntries(
    SOURCES.map((s) => [s.id, { status: "ready", count: { kind: "none" }, storeIds: [] }]),
  ) as unknown as Record<SourceId, Readings[SourceId]>;
  return { ...base, ...over };
}
const found = (count: number, storeIds: string[] = []) =>
  ({ status: "ready", count: { kind: "exact", count }, storeIds }) as const;
const owner: Ctx = { role: "owner", access: "all" };

describe("exact figures", () => {
  test("percent is exact integer math, half up, null without a whole", () => {
    expect(percentOf("50.00", "200")).toBe(25);
    expect(percentOf("1", "3")).toBe(33);
    expect(percentOf("2", "3")).toBe(67);
    expect(percentOf("5", "0")).toBeNull();
  });
  test("average receipt is two decimals, null for no receipts", () => {
    expect(averageOf("100", 3)).toBe("33.33");
    expect(averageOf("0.10", 4)).toBe("0.03");
    expect(averageOf("10", 0)).toBeNull();
  });
});

describe("gates", () => {
  test("open shifts: owner, or tenant admin with all stores only", () => {
    expect(openShiftsAllowed("owner", undefined)).toBe(true);
    expect(openShiftsAllowed("tenant_admin", "all")).toBe(true);
    expect(openShiftsAllowed("tenant_admin", "specific")).toBe(false);
    expect(openShiftsAllowed("store_manager", "all")).toBe(false);
  });
  test("Today opens for the three console roles only", () => {
    expect(canOpenToday("store_manager")).toBe(true);
    expect(canOpenToday("cashier")).toBe(false);
    expect(canOpenToday(null)).toBe(false);
  });
});

describe("the force-closed audit read (RT-1720)", () => {
  test("is off, so no role reads it and it has no row", () => {
    expect(FORCE_CLOSED_AUDIT_READ_ENABLED).toBe(false);
    const forced = SOURCES.find((s) => s.id === "forced");
    for (const role of ["owner", "tenant_admin", "store_manager"]) {
      expect(forced?.canRead({ role, access: "all" })).toBe(false);
    }
    const m = buildQueue(owner, readings({ forced: found(3) }));
    expect(m.tiers.flatMap((g) => g.rows).some((r) => r.def.id === "forced")).toBe(false);
  });
});

describe("the queue", () => {
  test("a source with nothing found has no row; all clear needs every read ok", () => {
    const m = buildQueue(owner, readings());
    expect(m.allClear).toBe(true);
    expect(m.tiers).toEqual([]);
  });
  test("rows sit in their fixed tier; a failed read keeps its row and the chip says N+", () => {
    const m = buildQueue(
      owner,
      readings({
        posting: found(2),
        quarantine: { status: "error", retry: () => {} },
        variance: found(1),
      }),
    );
    const crit = m.tiers.find((g) => g.tier === "crit");
    expect(crit?.rows.map((r) => r.def.id)).toEqual(["posting", "quarantine"]);
    expect(crit?.chip).toEqual({ n: 1, plus: true });
    expect(m.allClear).toBe(false);
  });
  test("a refused read is omitted, never zero", () => {
    const m = buildQueue(owner, readings({ posting: hidden, quarantine: hidden }));
    expect(m.tiers.flatMap((g) => g.rows).length).toBe(0);
  });
  test("a store manager sees only what the role may read", () => {
    const ctx: Ctx = { role: "store_manager", access: "specific" };
    const m = buildQueue(ctx, readings({ posting: found(5), variance: found(2) }));
    const ids = [...m.tiers.flatMap((g) => g.rows), ...m.others].map((r) => r.def.id);
    expect(ids).toEqual(["variance"]);
  });
  test("every source hidden for the role says so", () => {
    const m = buildQueue(
      { role: "cashier", access: undefined },
      readings(Object.fromEntries(SOURCES.map((s) => [s.id, hidden])) as Partial<Readings>),
    );
    expect(m.nothingForRole).toBe(true);
    expect(m.allClear).toBe(false);
  });
  test("loading is not all clear", () => {
    const m = buildQueue(owner, readings({ posting: { status: "loading" } }));
    expect(m.loading).toBe(true);
    expect(m.allClear).toBe(false);
  });
});

describe("issue types per store", () => {
  test("counts different types naming the store and the most urgent tier", () => {
    const r = readings({ posting: found(2, ["a"]), variance: found(1, ["a", "b"]) });
    expect(typesForStore("a", owner, r)).toMatchObject({ n: 2, top: "crit", unsure: false });
    expect(typesForStore("b", owner, r)).toMatchObject({ n: 1, top: "warn" });
    expect(typesForStore("c", owner, r)).toMatchObject({ n: 0, none: true });
  });
  test("a failed read makes the store count unsure, never none", () => {
    const r = readings({ posting: { status: "error", retry: () => {} } });
    const t = typesForStore("c", owner, r);
    expect(t.unsure).toBe(true);
    expect(t.none).toBe(false);
  });
});

describe("capped low-stock lists", () => {
  test("a store the capped list does not name stays uncertain, never None", () => {
    const low = {
      status: "ready",
      count: { kind: "exact", count: 11 },
      storeIds: ["a"],
      partial: true,
    } as const;
    const r = readings({ low });
    expect(typesForStore("a", owner, r)).toMatchObject({ n: 1, unsure: false });
    expect(typesForStore("b", owner, r)).toMatchObject({ n: 0, unsure: true, none: false });
  });
  test("an unproven reading is a row, never all clear", () => {
    const m = buildQueue(
      owner,
      readings({ low: { status: "ready", count: { kind: "unproven" }, storeIds: [] } }),
    );
    expect(m.allClear).toBe(false);
    expect(m.tiers.flatMap((g) => g.rows).map((r) => r.def.id)).toContain("low");
  });
});

describe("tills", () => {
  const d = (storeId: string, liveness: string) => ({ storeId, liveness }) as never;
  test("counts online and silent, narrowed to a store, with the page flag", () => {
    const list = [d("a", "online"), d("a", "offline"), d("b", "online"), d("a", "unknown")];
    expect(tillStats(list, false, "a")).toEqual({ online: 1, total: 3, silent: 1, more: false });
    expect(tillStats(list, true)).toEqual({ online: 2, total: 4, silent: 1, more: true });
  });
});

describe("labels that were blank or ambiguous (RT-1721 corrective)", () => {
  test("a total column with no single currency has no empty brackets", () => {
    for (const locale of ["en", "ar"] as const) {
      const c = todayCopyFor(locale);
      expect(c.totalCol("")).not.toContain("()");
      expect(c.totalCol("EGP")).toContain("EGP");
    }
  });
  test("ids made close together still read differently", () => {
    const a = "0190f000-0000-7000-8000-0000000005a1";
    const b = "0190f000-0000-7000-8000-0000000005a2";
    expect(a.slice(0, 8)).toBe(b.slice(0, 8));
    expect(shortRef(a)).not.toBe(shortRef(b));
    expect(shortRef("abc")).toBe("abc");
  });
  test("ids that even share their last characters are widened until they differ", () => {
    const a = "0190f000-0000-7000-8000-00000abcdef1";
    const b = "0190f000-0000-7000-8000-00001abcdef1";
    expect(shortRef(a)).toBe(shortRef(b));
    expect(distinctRef(a, [a, b])).not.toBe(distinctRef(b, [a, b]));
    expect(distinctRef(a, [a])).toBe(shortRef(a));
  });
});

describe("number agreement in Arabic and English (RT-1721 corrective)", () => {
  const ar = todayCopyFor("ar");
  const en = todayCopyFor("en");
  test("issue types: one, two, 3 to 10 and 11 or more", () => {
    expect([1, 2, 3, 10, 11, 25].map((n) => ar.typesN(n, false))).toEqual([
      "نوع واحد",
      "نوعان",
      "3 أنواع",
      "10 أنواع",
      "11 نوعًا",
      "25 نوعًا",
    ]);
    expect(ar.typesN(5, true)).toBe("5+ أنواع");
    expect(en.typesN(1, false)).toBe("1 type");
    expect(en.typesN(2, false)).toBe("2 types");
  });
  test("units follow the number", () => {
    expect([1, 2, 3, 11].map((n) => ar.unit("shifts", n))).toEqual([
      "وردية",
      "ورديتان",
      "ورديات",
      "وردية",
    ]);
    expect([1, 2, 3, 11].map((n) => ar.unit("stores", n))).toEqual([
      "متجر",
      "متجران",
      "متاجر",
      "متجرًا",
    ]);
    expect([1, 2].map((n) => en.unit("items", n))).toEqual(["item", "items"]);
  });
  test("minutes read correctly after 'since' and in English", () => {
    expect(ar.staleBanner(1)).toContain("منذ دقيقة واحدة");
    expect(ar.staleBanner(2)).toContain("منذ دقيقتين");
    expect(ar.staleBanner(5)).toContain("منذ 5 دقائق");
    expect(ar.staleBanner(15)).toContain("منذ 15 دقيقة");
    expect(en.staleBanner(1)).toContain("1 minute ago");
    expect(en.staleBanner(2)).toContain("2 minutes ago");
    expect(en.staleWhy(1)).toContain("more than 1 minute,");
    expect(ar.seen(150)).toBe("آخر اتصال منذ 3 دقائق");
  });
  test("tills that stop sending agree with the count", () => {
    expect([1, 2, 3, 11].map((n) => ar.notSending(n))).toEqual([
      "جهاز لا يرسل بيانات",
      "جهازان لا يرسلان بيانات",
      "3 أجهزة لا ترسل بيانات",
      "11 جهازًا لا يرسل بيانات",
    ]);
  });
});

describe("headline and store rows come from the same figures", () => {
  const kpis = (count: number, total: string) => ({
    receivedSales: { count, byCurrency: [{ currencyCode: "EGP", count, total }] },
    voids: { count: 0, byCurrency: [] },
    returns: { count: 0, byCurrency: [] },
    legacyRefunds: { count: 0, byCurrency: [] },
    syncStatus: { captured: 0, synced: count, failedRetryable: 0, failedNeedsRepair: 0 },
    erpPosting: { posted: count, pending: 0, failed: 0, unknown: 0 },
    shiftCloses: {
      count: 0,
      normal: 0,
      forced: 0,
      withVariance: 0,
      approvalMissing: { yes: 0, no: 0, unknown: 0 },
    },
  });
  const day = (date: string, count: number, total: string) => ({
    businessDate: date,
    kpis: kpis(count, total),
  });
  const store = (ref: string, count: number, total: string) => ({
    storeRef: ref,
    storeTimezone: "Africa/Cairo",
    currentBusinessDate: "2026-12-06",
    days: [day("2026-11-29", count, total), day("2026-12-06", count, total)],
    rangeTotals: kpis(count * 2, total),
  });
  test("with every store on one day, the headline equals the sum of the rows", () => {
    const summary = {
      scope: "all_in_scope",
      storeRef: null,
      from: "2026-11-22",
      to: "2026-12-07",
      asOf: "2026-12-06T10:00:00Z",
      completeness: "received_only",
      stores: [store("s1", 54, "12900.5000"), store("s2", 68, "17800.2500")],
      nextCursor: null,
      scopeTotals: {
        storeCount: 2,
        days: [day("2026-11-29", 122, "30700.7500"), day("2026-12-06", 122, "30700.7500")],
        rangeTotals: kpis(244, "30700.7500"),
      },
    } as unknown as Parameters<typeof todayFromSummary>[0];
    const head = todayFromSummary(summary);
    expect(head.state).toBe("ready");
    if (head.state !== "ready") return;
    const rows = summary.stores.map(storeFigures);
    expect(head.receipts).toBe(rows.reduce((a, r) => a + (r.receipts ?? 0), 0));
    const cents = (v: string) => Math.round(Number(v) * 10000);
    expect(cents(head.lines[0].total)).toBe(rows.reduce((a, r) => a + cents(r.lines[0].total), 0));
  });
  test("a further page of stores is never presented as one total", () => {
    const summary = {
      scope: "all_in_scope",
      stores: [store("s1", 1, "1.0000")],
      nextCursor: "more",
      scopeTotals: { storeCount: 1, days: [], rangeTotals: kpis(0, "0.0000") },
    } as unknown as Parameters<typeof todayFromSummary>[0];
    expect(todayFromSummary(summary).state).toBe("mixed");
  });
});
