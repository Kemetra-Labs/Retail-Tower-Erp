import { Receipts } from "@/next/sales/Receipts";
import { salesCopyFor } from "@/next/sales/copy";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, useNavigate } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1729 correctness round: the record panel (and the posting-repair state inside it) belongs to ONE
 * receipt. Opening another receipt mounts a fresh panel, so a pending send, a kept idempotency key or a
 * shown outcome of receipt A can never appear on, or be retried for, receipt B.
 */
const A = "0190f000-0000-7000-8000-0000000007a1";
const B = "0190f000-0000-7000-8000-0000000007a2";
const STORE = "0190f000-0000-7000-8000-0000000005a1";

const mounts: string[] = [];
vi.mock("@/next/sales/RecordPanel", () => ({
  RecordPanel: ({ saleRef }: { saleRef: string }) => {
    // The initializer runs once per mounted instance.
    useState(() => mounts.push(saleRef));
    return <div data-testid="panel">{saleRef}</div>;
  },
}));
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleList: () => ({
    rows: [],
    isLoading: false,
    ended: true,
    hasMore: false,
    isFetchingNextPage: false,
    retry: () => {},
    loadMore: () => {},
  }),
}));

afterEach(() => {
  cleanup();
  mounts.length = 0;
});

const scope = { tenantId: "t1", tenantName: "T", activeStoreId: STORE, role: "owner" };

function Switch({ to }: Readonly<{ to: string }>) {
  const go = useNavigate();
  return (
    <button type="button" onClick={() => go(`/next/sales/receipts?sel=${to}`, { replace: true })}>
      switch
    </button>
  );
}

describe("record panel isolation", () => {
  test("each selected receipt gets its own panel instance", () => {
    const { getByTestId, getByText } = render(
      <MemoryRouter initialEntries={[`/next/sales/receipts?sel=${A}`]}>
        <Switch to={B} />
        <Receipts
          c={salesCopyFor("en")}
          scope={scope}
          sys
          stores={[{ id: STORE }]}
          storesState="ready"
          storesRetry={() => {}}
          today="2026-12-06"
          allowed={new Set()}
        />
      </MemoryRouter>,
    );
    expect(getByTestId("panel").textContent).toBe(A);
    fireEvent.click(getByText("switch"));
    expect(getByTestId("panel").textContent).toBe(B);
    // Mounted once per receipt: a reused instance would have kept A's repair state for B.
    expect(mounts).toEqual([A, B]);
  });
});
