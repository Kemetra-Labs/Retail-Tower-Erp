import { type LowStockFound, lowStockFoundOf } from "@/attention/todayPanels";
import type { PanelState } from "@/attention/usePanelQuery";
import type { LowStockList } from "@/lib/low-stock-queries";
import { LowStockBand } from "@/next/stock/LowStock";
import { stockCopyFor } from "@/next/stock/copy";
import { StoresNow } from "@/next/today/StoresNow";
import { todayCopyFor } from "@/next/today/copy";
import type { StoreFigures } from "@/next/today/figures";
import {
  type Ctx,
  type Readings,
  SOURCES,
  type SourceId,
  type StoreTypes,
  buildQueue,
  dotTone,
} from "@/next/today/queue";
import { lowReadingOf } from "@/next/today/useTodayReads";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

/**
 * RT-1810 Residue R1 (UX/UI council 2026-12-13, owner-approved P1 truth fixes):
 * a figure is shown only when it is a known fact. Known zero, unknown, not configured, loading and
 * failed stay apart; green means healthy was established, never "nothing was found to say".
 */
afterEach(cleanup);

const LOCALES = ["ar", "en"] as const;

const list = (over: Partial<LowStockList> = {}): LowStockList =>
  ({
    asOf: "2026-12-13T10:00:00Z",
    completeness: "received_only",
    storeId: null,
    limit: 50,
    evaluatedCount: 5,
    belowReorderCount: 0,
    salesLowerStock: true,
    criticalCount: 0,
    unknownOnHandCount: 0,
    negativeOnHandCount: 0,
    truncated: false,
    items: [],
    ...over,
  }) as LowStockList;

const item = {
  storeId: "s1",
  storeName: "Nasr City",
  storeStatus: "active",
  productId: "p1",
  productName: "Olive oil 1L",
  stockingUnit: "bottle",
  sellableOnHand: "2.0000",
  reorderLevel: "10.0000",
  criticalLevel: "3.0000",
  levelRatio: "0.2000",
  trust: {
    state: "trusted",
    reason: null,
    salesLowerStock: true,
    lastCountedAt: "2026-12-01T08:00:00Z",
  },
  thresholdSource: "store",
  band: "critical",
};

/** The five server states of a low-stock read, as `viewOf` sorts them. */
const UNCONFIGURED = list({ evaluatedCount: 0 });
const UNCHECKED = list({ evaluatedCount: 5, unknownOnHandCount: 3, negativeOnHandCount: 2 });
const NONE = list({ evaluatedCount: 5 });
const NONE_CHECKED = list({ evaluatedCount: 5, unknownOnHandCount: 2 });
const LISTED = list({
  evaluatedCount: 40,
  belowReorderCount: 87,
  criticalCount: 5,
  unknownOnHandCount: 3,
  negativeOnHandCount: 2,
  truncated: true,
  items: [item] as LowStockList["items"],
});

describe("Stock › Low stock band (finding 1)", () => {
  test.each(LOCALES)("%s: no figures at all when no reorder level is configured", (l) => {
    const c = stockCopyFor(l);
    const { container } = render(<LowStockBand c={c} list={UNCONFIGURED} />);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByText(c.critical)).toBeNull();
    expect(screen.queryByText("0")).toBeNull();
  });

  test.each(LOCALES)(
    "%s: nothing judgeable keeps the band, with Critical and Below level unknown, never 0",
    (l) => {
      const c = stockCopyFor(l);
      render(<LowStockBand c={c} list={UNCHECKED} />);
      const band = screen.getByRole("region", { name: c.tLow });
      // the two judgements are unknown, said in words for assistive technology
      expect(within(band).getAllByText(c.unknown)).toHaveLength(2);
      expect(within(band).queryByText("0")).toBeNull();
      // what qualifies the judgement is a known count and stays a figure
      expect(within(band).getByText("5")).toBeTruthy();
      expect(within(band).getByText("3")).toBeTruthy();
      expect(within(band).getByText("2")).toBeTruthy();
    },
  );

  test.each(LOCALES)("%s: a judged empty list shows known zeros", (l) => {
    const c = stockCopyFor(l);
    render(<LowStockBand c={c} list={NONE} />);
    const band = screen.getByRole("region", { name: c.tLow });
    expect(within(band).queryByText(c.unknown)).toBeNull();
    expect(within(band).getAllByText("0").length).toBeGreaterThanOrEqual(2);
  });

  test.each(LOCALES)("%s: a partly judged empty list shows its known zeros", (l) => {
    const c = stockCopyFor(l);
    render(<LowStockBand c={c} list={NONE_CHECKED} />);
    const band = screen.getByRole("region", { name: c.tLow });
    expect(within(band).queryByText(c.unknown)).toBeNull();
    expect(within(band).getByText(c.critical)).toBeTruthy();
  });

  test.each(LOCALES)("%s: a list keeps the server's totals", (l) => {
    const c = stockCopyFor(l);
    render(<LowStockBand c={c} list={LISTED} />);
    const band = screen.getByRole("region", { name: c.tLow });
    expect(within(band).getByText("87")).toBeTruthy();
    expect(within(band).getByText("5")).toBeTruthy();
  });
});

const ready = (data: LowStockFound): PanelState<LowStockFound> =>
  ({ status: "ready", data }) as PanelState<LowStockFound>;
const owner: Ctx = { role: "owner", access: "all" };
const hidden = { status: "hidden" } as const;
function readings(over: Partial<Record<SourceId, Readings[SourceId]>> = {}): Readings {
  const base = Object.fromEntries(SOURCES.map((s) => [s.id, hidden])) as Record<
    SourceId,
    Readings[SourceId]
  >;
  return { ...base, ...over };
}
function lowRow(r: Readings[SourceId]) {
  const m = buildQueue(owner, readings({ low: r }));
  return [...m.tiers.flatMap((t) => t.rows), ...m.others].find((x) => x.def.id === "low");
}

describe("Today › reorder row (finding 3)", () => {
  test("not configured: the row is left out, not shown as unknown", () => {
    const f = lowStockFoundOf(UNCONFIGURED);
    expect(f?.configured).toBe(false);
    const r = lowReadingOf(ready(f as LowStockFound));
    expect(r.status).toBe("hidden");
    expect(lowRow(r)).toBeUndefined();
  });

  test("nothing judgeable: the row stays, as unknown (a dash), never 0", () => {
    const f = lowStockFoundOf(UNCHECKED) as LowStockFound;
    expect(f.configured).toBe(true);
    const r = lowReadingOf(ready(f));
    expect(r.status).toBe("ready");
    expect(r.status === "ready" && r.count.kind).toBe("unproven");
    const row = lowRow(r);
    expect(row).toBeTruthy();
    expect(row?.n).toBeUndefined();
  });

  test("a partly judged empty list stays unknown on Today; a judged one is a known none", () => {
    const partly = lowReadingOf(ready(lowStockFoundOf(NONE_CHECKED) as LowStockFound));
    expect(partly.status === "ready" && partly.count.kind).toBe("unproven");
    const judged = lowReadingOf(ready(lowStockFoundOf(NONE) as LowStockFound));
    expect(judged.status === "ready" && judged.count.kind).toBe("none");
  });

  test("a list keeps the server's own total", () => {
    const r = lowReadingOf(ready(lowStockFoundOf(LISTED) as LowStockFound));
    expect(r.status === "ready" && r.count).toEqual({ kind: "exact", count: 87 });
  });

  test.each([
    ["loading", { status: "loading" }],
    ["hidden by role", { status: "hidden" }],
  ] as const)("%s passes through unchanged", (_n, state) => {
    expect(lowReadingOf(state as PanelState<LowStockFound>).status).toBe(state.status);
  });

  test("a failed read stays an error with its retry, never hidden", () => {
    const retry = () => {};
    const r = lowReadingOf({
      status: "error",
      requestId: "req_1",
      retry,
    } as PanelState<LowStockFound>);
    expect(r).toMatchObject({ status: "error", requestId: "req_1" });
  });
});

const types = (over: Partial<StoreTypes>): StoreTypes => ({
  n: 0,
  unsure: false,
  top: null,
  none: true,
  wide: false,
  ...over,
});

describe("Stores now dot (finding 4)", () => {
  test("green only when every read succeeded, none names the store, and the store is listed", () => {
    expect(dotTone(types({}), true)).toBe("ok");
  });
  test("a failed, loading or partial read is neutral, never green", () => {
    expect(dotTone(types({ none: false, unsure: true }), true)).toBe("off");
  });
  test("a store the list no longer names is neutral, never green", () => {
    expect(dotTone(types({}), false)).toBe("off");
  });
  test("only a Worth-a-look issue is neutral, never green", () => {
    expect(dotTone(types({ n: 1, top: "info", none: false }), true)).toBe("off");
  });
  test.each([true, false])(
    "confirmed warnings and critical stay, listed=%s, even if unsure",
    (l) => {
      expect(dotTone(types({ n: 1, top: "warn", none: false }), l)).toBe("warn");
      expect(dotTone(types({ n: 2, top: "crit", none: false, unsure: true }), l)).toBe("crit");
    },
  );
});

const S_OK = "0190f000-0000-7000-8000-0000000000a1";
const S_GONE = "0190f000-0000-7000-8000-0000006c9733";
const S_CRIT = "0190f000-0000-7000-8000-0000000000c3";
const fig = (storeRef: string): StoreFigures => ({
  storeRef,
  date: "2026-12-13",
  lines: [],
  receipts: 0,
  failedInWindow: 0,
});

function mountStores(l: "ar" | "en", r: Readings) {
  const c = todayCopyFor(l);
  const names = new Map([
    [S_OK, "Lab Main"],
    [S_CRIT, "Downtown"],
  ]);
  const view = render(
    <StoresNow
      c={c}
      ctx={owner}
      readings={r}
      stores={[fig(S_OK), fig(S_GONE), fig(S_CRIT)]}
      loading={false}
      name={(id) => names.get(id) ?? `${c.unlistedStore} (1)`}
      listed={(id) => names.has(id)}
      openShifts={{ status: "hidden" } as never}
      showShift={false}
      tills={() => null}
      onPick={() => {}}
    />,
  );
  return { c, view };
}

function dotOf(container: HTMLElement, name: string): string {
  const btn = within(container.querySelector("table") as HTMLElement).getByRole("button", { name });
  const dot = btn.parentElement?.querySelector(".d-dot");
  return dot?.className ?? "";
}

describe("Stores now renders the tones in both languages (finding 4)", () => {
  const ok = { status: "ready", count: { kind: "none" }, storeIds: [] } as const;
  const crit = { status: "ready", count: { kind: "exact", count: 1 }, storeIds: [S_CRIT] } as const;

  test.each(LOCALES)("%s: listed and clean is green; removed is neutral; critical is red", (l) => {
    const { c, view } = mountStores(l, readings({ posting: crit, quarantine: ok }));
    expect(dotOf(view.container, "Lab Main")).toBe("d-dot");
    expect(dotOf(view.container, `${c.unlistedStore} (1)`)).toBe("d-dot d-dot--off");
    expect(dotOf(view.container, "Downtown")).toBe("d-dot d-dot--crit");
  });

  test.each(LOCALES)("%s: a failed read turns the clean store neutral, keeps the red", (l) => {
    const failed = { status: "error", retry: () => {} } as const;
    const { view } = mountStores(l, readings({ posting: crit, quarantine: failed }));
    expect(dotOf(view.container, "Lab Main")).toBe("d-dot d-dot--off");
    expect(dotOf(view.container, "Downtown")).toBe("d-dot d-dot--crit");
  });
});
