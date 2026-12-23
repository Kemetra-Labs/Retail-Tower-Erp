import { openShiftsOf } from "@/attention/todayPanels";
import type { PanelState } from "@/attention/usePanelQuery";
import type { DeviceHealthView } from "@/lib/device-health-queries";
import type { ConsoleSystemStatus } from "@/lib/system-status-queries";
import { targetHref } from "@/next/today/RecordPanel";
import { rowCopyOf, todayCopyFor } from "@/next/today/copy";
import {
  type Ctx,
  type QueueRow,
  type Reading,
  type Readings,
  SOURCES,
  type SignalReason,
  type SourceId,
  buildQueue,
  dotTone,
  typesForStore,
} from "@/next/today/queue";
import { systemReadings } from "@/next/today/system";
import { openShiftsFound, tillsFound } from "@/next/today/useTodayReads";
import { describe, expect, test, vi } from "vitest";

/**
 * RTV-27: "Needs you" tells the truth both ways. A reported failure, or a check that did not answer,
 * is never "all clear" and never a green store; a normal live shift is never an alarm.
 */
const owner: Ctx = { role: "owner", access: "all" };
const manager: Ctx = { role: "store_manager", access: "specific" };

type Component = { state: string; reason: string; facts?: unknown };
const OK = {
  server: { state: "ok", reason: "answered" },
  saleSync: { state: "ok", reason: "keeping_up", facts: null },
  erpConnector: { state: "ok", reason: "heartbeat_fresh", facts: null },
  shipmentTransfers: { state: "ok", reason: "keeping_up", facts: null },
};
const status = (
  over: Record<string, Component | undefined> = {},
): PanelState<ConsoleSystemStatus> =>
  ({
    status: "ready",
    data: { asOf: "2026-12-23T10:00:00Z", overall: "ok", components: { ...OK, ...over } },
  }) as unknown as PanelState<ConsoleSystemStatus>;

const NONE: Reading = { status: "ready", count: { kind: "none" }, storeIds: [] };
const quiet = Object.fromEntries(SOURCES.map((s) => [s.id, NONE])) as Record<SourceId, Reading>;
const withSystem = (state: PanelState<ConsoleSystemStatus>, retry = () => {}): Readings => ({
  ...quiet,
  ...systemReadings(state, retry),
});
const rowsOf = (ctx: Ctx, r: Readings): QueueRow[] => {
  const m = buildQueue(ctx, r);
  return [...m.tiers.flatMap((t) => t.rows), ...m.others];
};

const sync = { undeliveredCount: 40, oldestUndeliveredAgeSeconds: 7200, needsRepairCount: 0 };
const erp = {
  registeredCount: 4,
  enabledCount: 3,
  healthyCount: 1,
  staleCount: 1,
  neverSeenCount: 1,
  erpUnreachableReportedCount: 1,
};
const moves = {
  openTransferCount: 9,
  delayedTransferCount: 2,
  delayedThresholdDays: 3,
  stuckPostingCount: 4,
  postingsNeedingAttentionCount: 5,
  unreleasedReceiptCount: 1,
};

const CASES: [string, Component, SourceId, string, number, string, string | null][] = [
  [
    "saleSync",
    { state: "down", reason: "queue_stalled", facts: sync },
    "salesync",
    "crit",
    40,
    "sales",
    null,
  ],
  [
    "saleSync",
    { state: "degraded", reason: "queue_behind", facts: sync },
    "salesync",
    "warn",
    40,
    "sales",
    null,
  ],
  [
    "saleSync",
    {
      state: "degraded",
      reason: "needs_repair",
      facts: { ...sync, undeliveredCount: 0, needsRepairCount: 3 },
    },
    "repair",
    "warn",
    3,
    "sales",
    "/next/books/repair",
  ],
  [
    "erpConnector",
    { state: "down", reason: "heartbeat_stale", facts: { ...erp, healthyCount: 0 } },
    "erp",
    "crit",
    3,
    "connections",
    "/erp-connection",
  ],
  [
    "erpConnector",
    { state: "degraded", reason: "some_instances_stale", facts: erp },
    "erp",
    "warn",
    2,
    "connections",
    "/erp-connection",
  ],
  [
    "erpConnector",
    { state: "degraded", reason: "erp_unreachable_reported", facts: erp },
    "erp",
    "warn",
    1,
    "connections",
    "/erp-connection",
  ],
  [
    "erpConnector",
    { state: "unknown", reason: "never_seen", facts: erp },
    "erp",
    "info",
    1,
    "connections",
    "/erp-connection",
  ],
  [
    "shipmentTransfers",
    { state: "degraded", reason: "transfers_delayed", facts: moves },
    "transfers",
    "warn",
    2,
    "transfers",
    "/next/stock/transfers",
  ],
  [
    "shipmentTransfers",
    { state: "degraded", reason: "postings_stuck", facts: moves },
    "transfers",
    "warn",
    4,
    "records",
    "/next/stock/transfers",
  ],
  [
    "shipmentTransfers",
    { state: "degraded", reason: "postings_need_attention", facts: moves },
    "transfers",
    "warn",
    6,
    "records",
    "/next/stock/transfers",
  ],
];

describe("system failures reach Needs you", () => {
  test("a healthy tenant is all clear, and its stores are green", () => {
    const r = withSystem(status());
    expect(buildQueue(owner, r).allClear).toBe(true);
    expect(dotTone(typesForStore("s1", owner, r), true)).toBe("ok");
  });

  test.each(CASES)("%s %o", (component, value, id, tier, n, unit, href) => {
    const r = withSystem(status({ [component]: value }));
    const m = buildQueue(owner, r);
    expect(m.allClear).toBe(false);
    const rows = rowsOf(owner, r);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: "row", tier, n, unit, def: { id } });
    expect(m.tiers.map((t) => t.tier)).toEqual([tier]);
    // It covers the whole business: no store is blamed, and none is proven healthy.
    const types = typesForStore("s1", owner, r);
    expect(types).toMatchObject({ n: 0, wide: true });
    expect(dotTone(types, true)).toBe("off");
    expect(targetHref(id, [], "")).toBe(href);
    for (const locale of ["ar", "en"] as const) {
      const copy = rowCopyOf(todayCopyFor(locale), rows[0], null);
      expect(copy.title).not.toBe("");
      expect(copy.why).not.toBe("");
      // A row that opens a screen names it; one that cannot claims none.
      expect(copy.target === "").toBe(href === null);
    }
  });

  test("a store's own issue keeps its colour beside a business-wide failure", () => {
    const r: Readings = {
      ...withSystem(status({ saleSync: { state: "down", reason: "queue_stalled", facts: sync } })),
      variance: { status: "ready", count: { kind: "exact", count: 1 }, storeIds: ["s1"] },
    };
    expect(dotTone(typesForStore("s1", owner, r), true)).toBe("warn");
    expect(typesForStore("s1", owner, r).n).toBe(1);
  });

  test("a late queue never hides the sales that need a repair", () => {
    const facts = { ...sync, needsRepairCount: 3 };
    for (const [state, reason] of [
      ["down", "queue_stalled"],
      ["degraded", "queue_behind"],
    ]) {
      const rows = rowsOf(owner, withSystem(status({ saleSync: { state, reason, facts } })));
      expect(rows.map((r) => [r.def.id, r.n]).sort()).toEqual([
        ["repair", 3],
        ["salesync", 40],
      ]);
    }
  });

  test("trouble the known components do not explain is not all clear", () => {
    const state = status() as Extract<PanelState<ConsoleSystemStatus>, { status: "ready" }>;
    for (const overall of ["degraded", "down"] as const) {
      const r = withSystem({ status: "ready", data: { ...state.data, overall } });
      expect(rowsOf(owner, r)).toMatchObject([{ state: "error", def: { id: "system" } }]);
    }
  });

  test("an unknown overall is not all clear unless a setup state is the whole reason", () => {
    const state = status() as Extract<PanelState<ConsoleSystemStatus>, { status: "ready" }>;
    const unknown = (components: object) =>
      withSystem({
        status: "ready",
        data: { ...state.data, overall: "unknown", components: { ...OK, ...components } },
      } as unknown as PanelState<ConsoleSystemStatus>);
    const setup = { erpConnector: { state: "unknown", reason: "not_configured", facts: erp } };
    expect(rowsOf(owner, unknown({}))).toMatchObject([{ state: "error", def: { id: "system" } }]);
    expect(
      rowsOf(owner, unknown({ ...setup, server: { state: "down", reason: "x" } })),
    ).toHaveLength(1);
    expect(buildQueue(owner, unknown(setup)).allClear).toBe(true);
  });

  test("one unreadable component is one row, whatever the overall says", () => {
    const state = status({ saleSync: { state: "degraded", reason: "brand_new" } });
    if (state.status !== "ready") throw new Error("fixture");
    const r = withSystem({ status: "ready", data: { ...state.data, overall: "degraded" } });
    expect(rowsOf(owner, r).map((x) => x.def.id)).toEqual(["salesync"]);
  });

  test("late transfers name the limit the server applied", () => {
    const value = { state: "degraded", reason: "transfers_delayed", facts: moves };
    const [row] = rowsOf(owner, withSystem(status({ shipmentTransfers: value })));
    expect(rowCopyOf(todayCopyFor("en"), row, null).why).toContain("more than 3 days");
    expect(rowCopyOf(todayCopyFor("ar"), row, null).why).toContain("أكثر من 3 أيام");
  });

  test("a missing or zero count is a dash, never zero and never clear", () => {
    for (const facts of [null, undefined, { undeliveredCount: 0 }, { undeliveredCount: "40" }]) {
      const r = withSystem(status({ saleSync: { state: "down", reason: "queue_stalled", facts } }));
      const [row] = rowsOf(owner, r);
      expect(row.state).toBe("row");
      expect(row.n).toBeUndefined();
      expect(row.signal?.ageSeconds).toBeUndefined();
    }
  });

  test.each(["not_configured", "all_disabled"])(
    "%s is a setup state: no row, all clear",
    (reason) => {
      const r = withSystem(status({ erpConnector: { state: "unknown", reason, facts: erp } }));
      expect(rowsOf(owner, r)).toEqual([]);
      expect(buildQueue(owner, r).allClear).toBe(true);
    },
  );

  test.each([
    ["a check that timed out", { state: "unknown", reason: "check_timed_out", facts: null }],
    [
      "a reason this Console does not know",
      { state: "degraded", reason: "brand_new", facts: null },
    ],
    ["a reason that is a property of every object", { state: "down", reason: "constructor" }],
    ["a reason that contradicts its state", { state: "ok", reason: "queue_stalled", facts: sync }],
  ])("%s could not be checked: an error row with a retry", (_n, value) => {
    const retry = vi.fn();
    const r = withSystem(status({ saleSync: value }), retry);
    const [row] = rowsOf(owner, r);
    expect(row).toMatchObject({ state: "error", def: { id: "salesync" } });
    row.retry?.();
    expect(retry).toHaveBeenCalledOnce();
    expect(buildQueue(owner, r).allClear).toBe(false);
    expect(dotTone(typesForStore("s1", owner, r), true)).toBe("off");
  });

  test("an older server without transfer health has no transfer row", () => {
    const r = withSystem(status({ shipmentTransfers: undefined }));
    expect(r.transfers.status).toBe("hidden");
    expect(buildQueue(owner, r).allClear).toBe(true);
  });

  test("a failed read is one row with its request id, not three", () => {
    const retry = vi.fn();
    const failed = {
      status: "error",
      requestId: "req-9",
      retry,
    } as unknown as PanelState<ConsoleSystemStatus>;
    const rows = rowsOf(owner, withSystem(failed));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "error",
      requestId: "req-9",
      retry,
      def: { id: "system" },
    });
  });

  test("loading is not all clear; a refused read has no row", () => {
    expect(buildQueue(owner, withSystem({ status: "loading" })).allClear).toBe(false);
    expect(rowsOf(owner, withSystem({ status: "hidden" }))).toEqual([]);
  });

  test("a store manager never sees a system row", () => {
    const r = withSystem(
      status({ erpConnector: { state: "down", reason: "heartbeat_stale", facts: erp } }),
    );
    expect(rowsOf(manager, r)).toEqual([]);
    expect(typesForStore("s1", manager, r).wide).toBe(false);
  });
});

describe("silent tills", () => {
  const till = (deviceId: string, storeId: string, liveness: string) =>
    ({ deviceId, storeId, liveness }) as DeviceHealthView;

  test("only a till with no signal for over a day counts, and it names its store", () => {
    const f = tillsFound({
      devices: [till("a", "s1", "offline"), till("b", "s2", "stale"), till("c", "s2", "unknown")],
      more: false,
    });
    expect(f.count).toEqual({ kind: "exact", count: 1 });
    expect(f.storeIds).toEqual(["s1"]);
    const r: Readings = { ...quiet, tills: { status: "ready", ...f } };
    for (const ctx of [owner, manager]) {
      const [row] = rowsOf(ctx, r);
      expect(row).toMatchObject({ tier: "info", n: 1, def: { id: "tills" } });
      expect(buildQueue(ctx, r).others).toEqual([]);
    }
    expect(dotTone(typesForStore("s1", owner, r), true)).toBe("off");
    expect(dotTone(typesForStore("s2", owner, r), true)).toBe("ok");
  });

  test("no silent till on a page with more to come is not proven, never clear", () => {
    const f = tillsFound({ devices: [till("a", "s1", "online")], more: true });
    expect(f.count).toEqual({ kind: "unproven" });
    const r: Readings = { ...quiet, tills: { status: "ready", ...f } };
    expect(buildQueue(owner, r).allClear).toBe(false);
    // The words must not claim a silent till that nobody saw.
    const [row] = rowsOf(owner, r);
    for (const locale of ["ar", "en"] as const) {
      const c = todayCopyFor(locale);
      expect(rowCopyOf(c, row, null)).toMatchObject(c.unproven.tills ?? {});
      expect(rowCopyOf(c, row, null).title).not.toBe(c.source.tills.title);
    }
  });

  test("the row opens the tills of the one store it names", () => {
    expect(targetHref("tills", ["s1"], "")).toBe("/next/network/devices?store=s1");
    expect(targetHref("tills", ["s1", "s2"], "")).toBe("/next/network/devices");
  });
});

describe("a read that proved nothing", () => {
  test("never carries the source's failure words", () => {
    const open: Reading = { status: "ready", count: { kind: "unproven" }, storeIds: [] };
    for (const id of ["stockdiff", "variance", "unknown", "quarantine"] as const) {
      const [row] = rowsOf(owner, { ...quiet, [id]: open });
      for (const locale of ["ar", "en"] as const) {
        const c = todayCopyFor(locale);
        const words = rowCopyOf(c, row, null);
        expect(words.why).not.toBe(c.source[id].why);
        expect(words.title).toBe(c.notConfirmed(c.source[id].title).title);
      }
    }
  });
});

describe("open shifts", () => {
  const body = (stale: number, eligible: number) => ({
    openShiftCount: 1,
    staleShiftCount: stale,
    eligibleShiftCount: eligible,
    staleThresholdMinutes: 15,
    truncated: false,
    stores: [
      { storeId: "s1", openShiftCount: 1, staleShiftCount: stale, eligibleShiftCount: eligible },
    ],
  });
  const found = (b: unknown) => {
    const os = openShiftsOf(b);
    if (!os) throw new Error("malformed");
    return openShiftsFound(os, null);
  };

  test("a live shift past the threshold is no alarm", () => {
    expect(found(body(1, 0))).toEqual({ count: { kind: "none" }, storeIds: [] });
  });
  test("a shift with nobody signed in is", () => {
    expect(found(body(1, 1))).toEqual({ count: { kind: "exact", count: 1 }, storeIds: ["s1"] });
  });
  test("a cut-off summary with none found claims no stuck shift", () => {
    const f = found({ ...body(1, 0), truncated: true });
    const [row] = rowsOf(owner, { ...quiet, stale: { status: "ready", ...f } });
    expect(rowCopyOf(todayCopyFor("en"), row, 15).title).toBe("Not every open shift was checked");
  });
  test("an answer without the verdict is malformed, never zero", () => {
    const { eligibleShiftCount: _, ...rest } = body(1, 0);
    expect(openShiftsOf(rest)).toBeUndefined();
  });
});

describe("how long a sale has waited, in words", () => {
  const why = (locale: "ar" | "en", seconds: number, reason: SignalReason = "queue_stalled") =>
    todayCopyFor(locale).signal[reason].why({ ageSeconds: seconds });
  test("minutes, then hours, then days", () => {
    expect(why("en", 1)).toContain("waited 1 minute.");
    expect(why("en", 45 * 60)).toContain("waited 45 minutes.");
    expect(why("en", 2 * 3600)).toContain("waited 2 hours.");
    expect(why("en", 3 * 86400, "queue_behind")).toContain("waited 3 days.");
  });
  test("Arabic number agreement", () => {
    const ar = (s: number) => why("ar", s);
    expect(ar(2 * 3600)).toContain("منذ ساعتين.");
    expect(ar(5 * 3600)).toContain("منذ 5 ساعات.");
    expect(ar(12 * 3600)).toContain("منذ 12 ساعة.");
    expect(ar(2 * 86400)).toContain("منذ يومين.");
    expect(ar(4 * 86400)).toContain("منذ 4 أيام.");
    expect(ar(12 * 86400)).toContain("منذ 12 يومًا.");
    expect(ar(100 * 86400)).toContain("منذ 100 يوم.");
  });
});
