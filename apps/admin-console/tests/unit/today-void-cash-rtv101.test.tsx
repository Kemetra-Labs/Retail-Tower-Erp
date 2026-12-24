import type { OverviewSession } from "@/attention/useOverviewPanels";
import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { RecordPanel } from "@/next/today/RecordPanel";
import { todayCopyFor } from "@/next/today/copy";
import { type Ctx, type Readings, SOURCES, buildQueue } from "@/next/today/queue";
import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";

/** RTV-101: a close whose drawer agrees says why Today lists it. */
const STORE = "0190f000-0000-7000-8000-0000000000a1";
const close = (shiftId: string, over: object) => ({
  shiftId,
  storeId: STORE,
  closedAt: "2026-12-24T08:00:00Z",
  currencyCode: "EGP",
  variance: "0.0000",
  ...over,
});

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

test("the variance row's records say void cash to check only where the server says so", () => {
  const found = {
    count: { kind: "exact" as const, count: 2 },
    storeIds: [STORE],
    sample: [
      close("s1", { voidCashToCheck: true }),
      close("s2", { variance: "-40.0000", voidCashToCheck: false }),
    ],
  };
  const ctx: Ctx = { role: "owner", access: "all" };
  const readings = {
    ...Object.fromEntries(SOURCES.map((d) => [d.id, { status: "hidden" }])),
    variance: { status: "ready", count: found.count, storeIds: [STORE] },
  } as unknown as Readings;
  const model = buildQueue(ctx, readings);
  const row = [...model.tiers.flatMap((tier) => tier.rows), ...model.others][0];
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <RecordPanel
          c={todayCopyFor("en")}
          locale="en"
          row={row}
          ctx={ctx}
          session={{ tenantId: "t1", activeStoreId: null, role: "owner" } as OverviewSession}
          loadedAt={0}
          found={found}
          openShifts={{ status: "hidden" }}
          storeIds={[STORE]}
          name={() => "Dubai Mall"}
          href="/shift-closes"
          staleMinutes={null}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const marks = screen.getAllByText("Void cash to check", { exact: false, selector: ".d-muted" });
  expect(marks).toHaveLength(1);
  expect(marks[0].parentElement?.textContent).toContain("0.00 EGP");
});
