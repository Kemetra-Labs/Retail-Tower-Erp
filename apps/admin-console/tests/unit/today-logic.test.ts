import { canOpenToday, openShiftsAllowed } from "@/attention/gates";
import { averageOf, percentOf } from "@/next/today/figures";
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
