import { tFor } from "@/i18n";
import type { LostDemandSummary } from "@/lib/lost-demand-queries";
import { createQueryClient } from "@/lib/query";
import { cardsFor } from "@/next/insights/catalog";
import { insightsCopyFor } from "@/next/insights/copy";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CAIRO_SCOPE, mountInsights, pathsFor } from "./vnext-insights-harness";

/**
 * RT-1835 Insights › Lost demand: gated by the `/lost-demand` navigator entry (owner, tenant_admin,
 * store_manager), one read with the URL's range, grouping and reason and the active store, the
 * received-only notice always in words, a missing value Unknown and never 0, the empty, truncated and
 * failure states, product names only from the catalog, and the low-stock link only where it opens.
 */
const consoleGetLostDemandSummary = vi.fn();
vi.mock("@/lib/lost-demand-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/lost-demand-queries")>()),
  consoleGetLostDemandSummary: (...a: unknown[]) => consoleGetLostDemandSummary(...a),
}));
const consoleGetCatalogProduct = vi.fn();
vi.mock("@/lib/catalog-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/catalog-queries")>()),
  consoleGetCatalogProduct: (...a: unknown[]) => consoleGetCatalogProduct(...a),
}));
let role = "owner";
let activeStoreId: string | null = null;
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleScope: () => ({ tenantId: "t1", tenantName: "Delta", activeStoreId, role }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

const c = insightsCopyFor("en");
const en = tFor("en");
const PATH = "/next/insights/lost-demand";
const RANGE = `${PATH}?from=2026-10-16&to=2026-10-23`;
const P1 = "0195a3c4-0000-7000-8000-00000000aa01";
const P2 = "0195a3c4-0000-7000-8000-00000000bb02";
const S1 = "0195a3c4-0000-7000-8000-0000000c5001";
const ok = (data: unknown) => ({ status: 200, data });

function summary(over: Partial<LostDemandSummary> = {}): LostDemandSummary {
  return {
    from: "2026-10-16",
    to: "2026-10-23",
    groupBy: "item",
    asOf: "2026-10-23T08:30:00Z",
    completeness: "received_only",
    scope: { storeCount: 2 },
    totals: { events: 9, quantity: 14 },
    rows: [
      {
        key: { productId: P1 },
        events: 5,
        quantity: 8,
        firstSeenDay: "2026-10-16",
        lastSeenDay: "2026-10-22",
      },
      {
        key: { barcode: "6221234567890" },
        events: 3,
        quantity: 4,
        firstSeenDay: "2026-10-18",
        lastSeenDay: "2026-10-23",
      },
      {
        key: { descriptionNormalized: "blue charger" },
        events: 1,
        quantity: 2,
        firstSeenDay: "2026-10-20",
        lastSeenDay: "2026-10-20",
      },
    ],
    truncated: false,
    gaps: ["terminals_may_hold_unsent_events"],
    ...over,
  };
}

const table = () => screen.findByRole("table", { name: en("lostDemand.table.caption") });

beforeEach(() => {
  role = "owner";
  activeStoreId = null;
  consoleGetLostDemandSummary.mockReset();
  consoleGetCatalogProduct.mockReset();
  consoleGetCatalogProduct.mockResolvedValue({ status: 404 });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-23T09:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("gating", () => {
  for (const r of ["owner", "tenant_admin", "store_manager"]) {
    test(`${r}: the card, the tab and the view are offered`, async () => {
      role = r;
      expect(cardsFor(pathsFor(r)).map((card) => card.id)).toContain("lost-demand");
      consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
      mountInsights(RANGE, pathsFor(r));
      expect(screen.getByRole("link", { name: c.tLostDemand })).toBeTruthy();
      await table();
      expect(consoleGetLostDemandSummary).toHaveBeenCalledTimes(1);
    });
  }

  for (const r of ["cashier", "store_staff"]) {
    test(`${r}: no card, no tab, no access and no read`, () => {
      role = r;
      expect(cardsFor(pathsFor(r)).map((card) => card.id)).not.toContain("lost-demand");
      mountInsights(PATH, pathsFor(r));
      expect(screen.queryByRole("link", { name: c.tLostDemand })).toBeNull();
      expect(screen.getByText(c.viewNoAccess)).toBeTruthy();
      expect(consoleGetLostDemandSummary).not.toHaveBeenCalled();
    });
  }

  test("the owner's home lists the card in the review group", () => {
    mountInsights("/next/insights", pathsFor("owner"));
    const card = document.querySelector('[data-card="lost-demand"]') as HTMLElement;
    expect(within(card).getByRole("link", { name: en("lostDemand.title") })).toBeTruthy();
    expect(card.closest("section")?.querySelector("h2")?.textContent).toBe(c.gReview);
    expect(consoleGetLostDemandSummary).not.toHaveBeenCalled();
  });
});

describe("query building", () => {
  test("a store switch reads again with the new store_id and never reuses the other scope's rows", async () => {
    const client = createQueryClient();
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    mountInsights(RANGE, pathsFor("owner"), undefined, client);
    await table();
    cleanup();
    activeStoreId = S1;
    consoleGetLostDemandSummary.mockResolvedValue(
      ok(summary({ rows: [], totals: { events: 0, quantity: 0 } })),
    );
    mountInsights(RANGE, pathsFor("owner"), CAIRO_SCOPE(S1), client);
    await screen.findByText(en("lostDemand.empty.title"));
    expect(consoleGetLostDemandSummary).toHaveBeenCalledTimes(2);
    expect(consoleGetLostDemandSummary).toHaveBeenLastCalledWith({
      from: "2026-10-16",
      to: "2026-10-23",
      group_by: "item",
      store_id: S1,
    });
  });

  test("default: the Insights 7 completed days and today, grouped by item, the whole scope", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    const client = createQueryClient();
    mountInsights(PATH, pathsFor("owner"), undefined, client);
    await table();
    const query = { from: "2026-10-16", to: "2026-10-23", group_by: "item" };
    expect(consoleGetLostDemandSummary).toHaveBeenCalledWith(query);
    expect(client.getQueryData(["lost-demand", "t1", null, query])).toBeTruthy();
  });

  test("group_by, reason and the active store come from the URL and the scope", async () => {
    activeStoreId = S1;
    consoleGetLostDemandSummary.mockResolvedValue(
      ok(summary({ groupBy: "day", rows: [], totals: { events: 0, quantity: 0 } })),
    );
    mountInsights(
      `${RANGE}&group_by=day&reason=out_of_stock`,
      pathsFor("store_manager"),
      CAIRO_SCOPE(S1),
    );
    await screen.findByText(en("lostDemand.empty.title"));
    expect(consoleGetLostDemandSummary).toHaveBeenCalledWith({
      from: "2026-10-16",
      to: "2026-10-23",
      group_by: "day",
      reason: "out_of_stock",
      store_id: S1,
    });
  });

  test("changing the grouping writes the URL and reads again", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    mountInsights(RANGE, pathsFor("owner"));
    await table();
    const select = screen.getByLabelText(en("lostDemand.groupBy.label"));
    expect(select.closest("form")?.getAttribute("data-dirty-guard")).toBe("off");
    act(() => {
      fireEvent.change(select, { target: { value: "reason" } });
    });
    expect(screen.getByTestId("where").textContent).toBe(`${RANGE}&group_by=reason`);
    expect(consoleGetLostDemandSummary).toHaveBeenLastCalledWith({
      from: "2026-10-16",
      to: "2026-10-23",
      group_by: "reason",
    });
  });

  test("a range wider than 92 days is refused at To and nothing is read", () => {
    mountInsights(`${PATH}?from=2026-01-01&to=2026-10-23`, pathsFor("owner"));
    expect(screen.getByText(en("lostDemand.range.tooWide"))).toBeTruthy();
    expect(consoleGetLostDemandSummary).not.toHaveBeenCalled();
  });

  test("92 days inclusive is accepted", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    mountInsights(`${PATH}?from=2026-07-24&to=2026-10-23`, pathsFor("owner"));
    await table();
    expect(consoleGetLostDemandSummary).toHaveBeenCalledTimes(1);
  });

  test("a server 400 lands at the To field", async () => {
    consoleGetLostDemandSummary.mockResolvedValue({
      status: 400,
      error: { error: { code: "validation_error", message: "x" } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("lostDemand.range.rejected"))).toBeTruthy();
  });
});

describe("the report", () => {
  test("the received-only notice is always in words, also while loading and on failure", async () => {
    consoleGetLostDemandSummary.mockReturnValue(new Promise(() => {}));
    mountInsights(RANGE, pathsFor("owner"));
    expect(screen.getByText(en("lostDemand.notice.received"))).toBeTruthy();
    expect(screen.getByText(en("lostDemand.notice.notSales"))).toBeTruthy();
    cleanup();
    consoleGetLostDemandSummary.mockResolvedValue({
      status: 503,
      error: { error: { code: "x", message: "x" } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    await screen.findByRole("alert");
    expect(screen.getByText(en("lostDemand.notice.received"))).toBeTruthy();
  });

  test("rows: a catalog name, a neutral product handle, a bidi-isolated barcode, unverified text", async () => {
    consoleGetCatalogProduct.mockImplementation(async (id: string) =>
      id === P1 ? { status: 200, data: { summary: { name: "Rice 1 kg" } } } : { status: 404 },
    );
    consoleGetLostDemandSummary.mockResolvedValue(
      ok(
        summary({
          rows: [
            ...summary().rows,
            {
              key: { productId: P2 },
              events: 1,
              quantity: 1,
              firstSeenDay: "2026-10-21",
              lastSeenDay: "2026-10-21",
            },
          ],
        }),
      ),
    );
    mountInsights(RANGE, pathsFor("owner"));
    const t = await table();
    expect(await within(t).findByText("Rice 1 kg")).toBeTruthy();
    // Unknown to the catalog: "Product …id", never an invented name.
    const unknown = t.querySelector('tr[data-row="3"] th') as HTMLElement;
    expect(unknown.textContent).toBe("Product …00bb02");
    const code = within(t).getByText("6221234567890");
    expect(code.tagName).toBe("BDI");
    expect(code.getAttribute("dir")).toBe("ltr");
    expect(within(t).getByText("blue charger").tagName).toBe("BDI");
    expect(within(t).getByText(en("lostDemand.subject.text"))).toBeTruthy();
  });

  test("while the catalog read is pending the product shows its neutral handle", async () => {
    consoleGetCatalogProduct.mockReturnValue(new Promise(() => {}));
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    mountInsights(RANGE, pathsFor("owner"));
    const t = await table();
    expect((t.querySelector('tr[data-row="0"] th') as HTMLElement).textContent).toBe(
      "Product …00aa01",
    );
  });

  test("counts and the served totals; a missing value is Unknown, never 0", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(
      ok(
        summary({
          rows: [
            {
              key: { productId: P1 },
              events: 5,
              quantity: null as unknown as number,
              firstSeenDay: null as unknown as string,
              lastSeenDay: "2026-10-22",
            },
          ],
          totals: { events: 9, quantity: null as unknown as number },
        }),
      ),
    );
    mountInsights(RANGE, pathsFor("owner"));
    const t = await table();
    const row = t.querySelector('tr[data-row="0"]') as HTMLElement;
    expect(within(row).getAllByText("Unknown")).toHaveLength(2);
    expect(within(row).queryByText("0")).toBeNull();
    const foot = t.querySelector("tfoot") as HTMLElement;
    expect(within(foot).getByText("9")).toBeTruthy();
    expect(within(foot).getByText("Unknown")).toBeTruthy();
  });

  test("context: store count and as-of; store rows named from the scope's store list", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(
      ok(
        summary({
          groupBy: "store",
          rows: [
            {
              key: { storeId: S1 },
              events: 4,
              quantity: 6,
              firstSeenDay: "2026-10-16",
              lastSeenDay: "2026-10-23",
            },
            {
              key: { storeId: "0195a3c4-0000-7000-8000-0000000c5999" },
              events: 1,
              quantity: 1,
              firstSeenDay: "2026-10-17",
              lastSeenDay: "2026-10-17",
            },
          ],
        }),
      ),
    );
    mountInsights(`${RANGE}&group_by=store`, pathsFor("owner"), undefined, undefined, null, [
      { id: S1, name: "Cairo Downtown" },
    ]);
    const t = await table();
    expect(within(t).getByText("Cairo Downtown")).toBeTruthy();
    expect((t.querySelector('tr[data-row="1"] th') as HTMLElement).textContent).toBe(
      "Store …0c5999",
    );
    expect(screen.getByText(/Stores that sent requests: 2/)).toBeTruthy();
    expect(screen.getByText(/As of/)).toBeTruthy();
  });

  test("reason rows use the words of each reason", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(
      ok(
        summary({
          groupBy: "reason",
          rows: [
            {
              key: { reason: "out_of_stock" },
              events: 6,
              quantity: 9,
              firstSeenDay: "2026-10-16",
              lastSeenDay: "2026-10-23",
            },
            {
              key: { reason: "not_carried" },
              events: 3,
              quantity: 5,
              firstSeenDay: "2026-10-17",
              lastSeenDay: "2026-10-22",
            },
          ],
        }),
      ),
    );
    mountInsights(`${RANGE}&group_by=reason`, pathsFor("owner"));
    const t = await table();
    expect(within(t).getByText(en("lostDemand.reason.outOfStock"))).toBeTruthy();
    expect(within(t).getByText(en("lostDemand.reason.notCarried"))).toBeTruthy();
  });

  test("empty: said in words, no table", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(
      ok(summary({ rows: [], totals: { events: 0, quantity: 0 }, scope: { storeCount: 0 } })),
    );
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(en("lostDemand.empty.title"))).toBeTruthy();
    expect(screen.getByText(en("lostDemand.empty.body"))).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("truncated: the notice names how many groups are shown", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary({ truncated: true })));
    mountInsights(RANGE, pathsFor("owner"));
    await table();
    expect(screen.getByText(en("lostDemand.truncated", { shown: "3" }))).toBeTruthy();
  });

  test("not truncated: no such notice", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    mountInsights(RANGE, pathsFor("owner"));
    await table();
    expect(screen.queryByText(en("lostDemand.truncated", { shown: "3" }))).toBeNull();
  });

  test("a 404 is the non-disclosing no-access line", async () => {
    consoleGetLostDemandSummary.mockResolvedValue({ status: 404 });
    mountInsights(RANGE, pathsFor("owner"));
    expect(await screen.findByText(c.viewNoAccess)).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("a 5xx shows the request id and a retry that reads again", async () => {
    consoleGetLostDemandSummary.mockResolvedValue({
      status: 503,
      error: { error: { code: "unavailable", message: "x", request_id: "req-ld-1" } },
    });
    mountInsights(RANGE, pathsFor("owner"));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("req-ld-1")).toBeTruthy();
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    act(() => {
      fireEvent.click(within(alert).getByRole("button", { name: c.retry }));
    });
    await table();
    expect(consoleGetLostDemandSummary).toHaveBeenCalledTimes(2);
  });

  test("a 429 says so with a retry", async () => {
    consoleGetLostDemandSummary.mockResolvedValue({ status: 429 });
    mountInsights(RANGE, pathsFor("owner"));
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(new RegExp(c.rateLimitedBody))).toBeTruthy();
    expect(within(alert).getByRole("button", { name: c.retry })).toBeTruthy();
  });
});

describe("low-stock link", () => {
  const reasonRows = summary({
    groupBy: "reason",
    rows: [
      {
        key: { reason: "out_of_stock" },
        events: 6,
        quantity: 9,
        firstSeenDay: "2026-10-16",
        lastSeenDay: "2026-10-23",
      },
      {
        key: { reason: "not_carried" },
        events: 3,
        quantity: 5,
        firstSeenDay: "2026-10-17",
        lastSeenDay: "2026-10-22",
      },
    ],
  });

  test("the out_of_stock reason row links to Stock › Low stock; not_carried does not", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(reasonRows));
    mountInsights(`${RANGE}&group_by=reason`, pathsFor("store_manager"));
    const t = await table();
    const links = within(t).getAllByRole("link", { name: en("lostDemand.lowStock") });
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute("href")).toBe("/next/stock/low");
    expect(links[0].closest("tr")?.getAttribute("data-row")).toBe("0");
  });

  test("filtered to out_of_stock: product rows link, barcode and text rows do not", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    mountInsights(`${RANGE}&reason=out_of_stock`, pathsFor("owner"));
    const t = await table();
    const links = within(t).getAllByRole("link", { name: en("lostDemand.lowStock") });
    expect(links.map((l) => l.closest("tr")?.getAttribute("data-row"))).toEqual(["0"]);
  });

  test("no reason filter on item rows: no link", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(summary()));
    mountInsights(RANGE, pathsFor("owner"));
    const t = await table();
    expect(within(t).queryByRole("link", { name: en("lostDemand.lowStock") })).toBeNull();
  });

  test("no link where the member may not open Stock › Low stock", async () => {
    consoleGetLostDemandSummary.mockResolvedValue(ok(reasonRows));
    // The report gate without any Stock destination: the Stock workspace is not offered.
    mountInsights(`${RANGE}&group_by=reason`, new Set(["/reports", "/lost-demand"]));
    const t = await table();
    expect(within(t).queryByRole("link", { name: en("lostDemand.lowStock") })).toBeNull();
  });
});
