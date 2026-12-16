import { Receipts } from "@/next/sales/Receipts";
import { salesCopyFor } from "@/next/sales/copy";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1838: the cashier exceptions drill-down opens Receipts with `operator` in the URL. A user id is
 * sent as `operator_user_id` (console-sales 1.5.0-draft) and the page says, in words, that it shows
 * one cashier, with a way back to every cashier. Anything else in `operator` is ignored, never sent.
 */
const STORE = "0190f000-0000-7000-8000-0000000005a1";
const OP = "0190f000-0000-7000-8000-00000000e001";
const ROW = {
  saleRef: "0190f000-0000-7000-8000-0000000007a1",
  storeRef: STORE,
  saleNumber: "R-0042",
  businessDate: "2026-12-10",
  occurredAt: "2026-12-10T10:00:00Z",
  device: { label: "Till 1" },
  operator: { userRef: OP, displayName: "Mona", nameSource: "membership" },
  currencyCode: "EGP",
  posTotal: "30.0000",
  syncStatus: "synced",
  voided: false,
  returnState: "none",
  erpPostingState: "posted",
};
let rows: unknown[] = [ROW];
const listQuery = vi.fn();
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleList: (_scope: unknown, query: unknown) => {
    listQuery(query);
    return {
      rows,
      isLoading: false,
      ended: true,
      hasMore: false,
      isFetchingNextPage: false,
      retry: () => {},
      loadMore: () => {},
    };
  },
}));

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.search}</output>;
}

function mount(search: string) {
  const c = salesCopyFor("en");
  render(
    <MemoryRouter initialEntries={[`/next/sales/receipts?${search}`]}>
      <Receipts
        c={c}
        scope={{ tenantId: "t1", tenantName: "T", activeStoreId: null, role: "owner" }}
        sys={false}
        stores={[{ id: STORE, name: "Lab Main Store" }]}
        storesState="ready"
        storesRetry={() => {}}
        today="2026-12-10"
        allowed={new Set()}
      />
      <Where />
    </MemoryRouter>,
  );
  return c;
}

beforeEach(() => {
  rows = [ROW];
  listQuery.mockReset();
});
afterEach(cleanup);

describe("Receipts narrowed to one cashier", () => {
  test("operator_user_id is sent, the line names the cashier, and Show every cashier clears it", () => {
    const c = mount(`store=${STORE}&date=2026-12-10&operator=${OP}`);
    expect(listQuery).toHaveBeenLastCalledWith(
      expect.objectContaining({ store_id: STORE, from: "2026-12-10", operator_user_id: OP }),
    );
    expect(screen.getByText(c.cashierOnly, { exact: false }).textContent).toContain("Mona");
    fireEvent.click(screen.getByRole("button", { name: c.cashierAll }));
    expect(screen.getByTestId("where").textContent).not.toContain("operator=");
    expect(listQuery).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ operator_user_id: expect.anything() }),
    );
  });

  test("no receipt names the cashier: a neutral short id, never blank", () => {
    rows = [];
    const c = mount(`store=${STORE}&date=2026-12-10&operator=${OP}`);
    const line = screen.getByText(c.cashierOnly, { exact: false });
    expect(line.textContent).toContain(c.cashierUnnamed);
    expect(line.querySelector("bdi[dir=ltr]")?.textContent?.length).toBeGreaterThan(0);
  });

  test("anything but a user id is ignored and never sent", () => {
    const c = mount(`store=${STORE}&date=2026-12-10&operator=not-a-uuid`);
    expect(listQuery).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ operator_user_id: expect.anything() }),
    );
    expect(screen.queryByText(c.cashierOnly, { exact: false })).toBeNull();
  });
});
