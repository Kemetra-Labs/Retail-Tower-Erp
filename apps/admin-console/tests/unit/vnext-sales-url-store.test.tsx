import { Receipts } from "@/next/sales/Receipts";
import { salesCopyFor } from "@/next/sales/copy";
import type { ScopeStoreRow } from "@/next/types";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1729 final scope correction: a store named in the URL is queried only after it is verified in
 * the loaded store directory. Before that (directory loading or failed) and when it is not a store of
 * the scope, `useSaleList` gets no query, so no read (and no audit event) is made for it.
 */
const IN_SCOPE = "0190f000-0000-7000-8000-0000000005a1";
const FOREIGN = "0190f000-0000-7000-8000-0000000005ff";

const queries: Array<unknown> = [];
vi.mock("@/next/sales/RecordPanel", () => ({ RecordPanel: () => null }));
vi.mock("@/sales-core/useSales", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/sales-core/useSales")>()),
  useSaleList: (_scope: unknown, query: unknown) => {
    queries.push(query);
    return {
      rows: [],
      isLoading: false,
      ended: true,
      hasMore: false,
      isFetchingNextPage: false,
      retry: () => {},
      loadMore: () => {},
    };
  },
}));

beforeEach(() => {
  queries.length = 0;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const scope = { tenantId: "t1", tenantName: "T", activeStoreId: null, role: "owner" };
const directory: ScopeStoreRow[] = [{ id: IN_SCOPE, name: "Nasr City" } as ScopeStoreRow];

function mount(
  storeParam: string,
  stores: readonly ScopeStoreRow[],
  state: "loading" | "ready" | "error",
) {
  return render(
    <MemoryRouter initialEntries={[`/next/sales/receipts?store=${storeParam}`]}>
      <Receipts
        c={salesCopyFor("en")}
        scope={scope}
        sys={false}
        stores={stores}
        storesState={state}
        storesRetry={() => {}}
        today="2026-12-06"
        allowed={new Set()}
      />
    </MemoryRouter>,
  );
}

describe("URL-selected store", () => {
  test("is not queried while the directory is loading", () => {
    mount(IN_SCOPE, [], "loading");
    expect(queries.every((q) => q === null)).toBe(true);
  });

  test("is not queried when the directory failed", () => {
    mount(IN_SCOPE, [], "error");
    expect(queries.every((q) => q === null)).toBe(true);
  });

  test("is not queried when the directory does not list it, and a picker is offered", () => {
    mount(FOREIGN, directory, "ready");
    expect(queries.every((q) => q === null)).toBe(true);
    expect(screen.getByText("Nasr City")).toBeTruthy();
  });

  test("is queried once the directory lists it", () => {
    mount(IN_SCOPE, directory, "ready");
    expect(queries.some((q) => q !== null)).toBe(true);
  });
});
