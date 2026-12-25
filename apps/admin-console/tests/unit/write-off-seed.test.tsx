/**
 * RTV-143 "Write off" on an expired batch: the form opens with the store, the product and the batch
 * filled in from the history state, and records nothing by itself. Anything less than a whole,
 * well-formed seed opens the ordinary blank form.
 */
import { writeOffSeedDraft, writeOffSeedLink } from "@/next/stock/writeOffSeed";
import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ALEX, BATCH_A, CAIRO, ME, MILK, listOf } from "./write-off-fixtures";
import { LIST, STORES, mount } from "./write-off-harness";

const OTHER_BATCH = "0a000000-0000-7000-8000-0000000000b8";
let role = "owner";
let activeStore: { id: string; name: string } | null = null;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: false },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: activeStore,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map() }));
let client: QueryClient | undefined;
vi.mock("@/lib/query", async (orig) => {
  const real = await orig<typeof import("@/lib/query")>();
  return {
    ...real,
    createQueryClient: () => {
      client = real.createQueryClient();
      return client;
    },
  };
});
const create = vi.hoisted(() => vi.fn());
const identities = vi.hoisted(() => vi.fn());
vi.mock("@/lib/write-off-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/write-off-queries")>()),
  listWriteOffRequests: async () => listOf([]),
  listWriteOffBatches: async () => ({ status: 200, data: { items: [], nextCursor: null } }),
  createWriteOffRequest: create,
}));
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  getOnHand: async () => ({ status: 200, data: undefined }),
  listStockLocations: async () => ({ status: 200, data: { items: [] } }),
  listTrackingIdentities: identities,
}));
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: async () => ({ status: 200, data: STORES }),
}));

const page = (items: unknown[]) => ({ status: 200, data: { items, nextCursor: null } });
beforeEach(() => {
  role = "owner";
  activeStore = null;
  identities.mockReset();
  identities.mockResolvedValue(page([]));
});
afterEach(cleanup);

const SEED = {
  storeId: CAIRO,
  productId: MILK,
  productName: "Milk 1L",
  identityId: BATCH_A,
  identityCode: "LOT-7",
};

describe("the seed in a history state", () => {
  test("fills one batch line with no quantity, reason or time", () => {
    const draft = writeOffSeedDraft(writeOffSeedLink(SEED).state);
    expect(draft).toMatchObject({ storeId: CAIRO, reason: "", at: "", nextId: 2 });
    expect(draft?.lines).toEqual([
      expect.objectContaining({
        productId: MILK,
        name: "Milk 1L",
        trackingMode: "batch",
        identityId: BATCH_A,
        identityCode: "LOT-7",
        quantity: "",
      }),
    ]);
  });

  test.each([
    null,
    "x",
    {},
    { vnextPanelData: "x" },
    writeOffSeedLink({ ...SEED, storeId: "nope" }).state,
    writeOffSeedLink({ ...SEED, identityId: "" }).state,
    writeOffSeedLink({ ...SEED, productName: "" }).state,
    writeOffSeedLink({ ...SEED, identityCode: "" }).state,
  ])("%j is ignored", (state) => {
    expect(writeOffSeedDraft(state)).toBeNull();
  });
});

const PANEL = `${LIST}?panel=writeoff-new`;

describe("the record form", () => {
  test("opens filled, and nothing is sent", async () => {
    const link = writeOffSeedLink(SEED);
    mount({ pathname: LIST, search: "?panel=writeoff-new", state: link.state });
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText("Milk 1L")).toBeTruthy();
    expect(
      (within(sheet).getByRole("combobox", { name: /Store/ }) as HTMLSelectElement).value,
    ).toBe(CAIRO);
    expect(create).not.toHaveBeenCalled();
  });

  // The sheet is mounted again once the page has settled, so these look at the whole screen.
  const openSeeded = async () => {
    mount({ pathname: LIST, search: "?panel=writeoff-new", state: writeOffSeedLink(SEED).state });
    await screen.findByRole("dialog");
  };
  const keptRadio = async () =>
    (await screen.findByRole("radio", { name: /LOT-7/ })) as HTMLInputElement;

  test.each([
    [
      "is not on the loaded page",
      async () => page([]),
      /The batch chosen before, not in this list/,
    ],
    ["cannot be loaded", async () => ({ status: 500 }), "Could not load the product's batches."],
    ["is still being read", () => new Promise(() => {}), "Loading…"],
  ])("a batch that %s stays chosen in sight, with its code", async (_name, read, state) => {
    identities.mockImplementation(read);
    await openSeeded();
    expect(await screen.findByText(state)).toBeTruthy();
    const kept = await keptRadio();
    expect(kept.checked).toBe(true);
    expect(kept.closest("label")?.textContent).toContain("The batch chosen before");
    expect(screen.queryByText("No batch is recorded for this product.")).toBeNull();
  });

  test("a batch on the loaded page is chosen there, once", async () => {
    identities.mockResolvedValue(
      page([{ id: BATCH_A, productId: MILK, kind: "batch", code: "LOT-7", expiryDate: null }]),
    );
    await openSeeded();
    const listed = (await screen.findByRole("radio", { name: "LOT-7" })) as HTMLInputElement;
    expect(listed.checked).toBe(true);
    expect(screen.getAllByRole("radio", { name: /LOT-7/ })).toHaveLength(1);
    expect(screen.queryByText(/The batch chosen before/)).toBeNull();
  });

  test("another chosen batch keeps its own code, never the first one's", async () => {
    const other = {
      id: OTHER_BATCH,
      productId: MILK,
      kind: "batch",
      code: "LOT-8",
      expiryDate: null,
    };
    identities.mockResolvedValue(page([other]));
    await openSeeded();
    fireEvent.click(await screen.findByRole("radio", { name: "LOT-8" }));
    identities.mockResolvedValue(page([]));
    await act(() => (client as QueryClient).invalidateQueries());
    const kept = (await screen.findByRole("radio", {
      name: /The batch chosen before/,
    })) as HTMLInputElement;
    expect(kept.checked).toBe(true);
    expect(kept.closest("label")?.textContent).toContain("LOT-8");
    expect(kept.closest("label")?.textContent).not.toContain("LOT-7");
  });

  test("a store manager sees the kept batch's code too", async () => {
    role = "store_manager";
    await openSeeded();
    expect(await screen.findByText(/The batch chosen before, not in this list/)).toBeTruthy();
    expect((await keptRadio()).checked).toBe(true);
  });

  // Browser Forward after the active store changed.
  test("a batch of another store than the active one is not filled in", async () => {
    activeStore = { id: ALEX, name: "Alexandria" };
    await openSeeded();
    expect(screen.queryByText("Milk 1L")).toBeNull();
    expect(screen.queryByText(/LOT-7/)).toBeNull();
  });

  test("a plain link opens a blank form", async () => {
    mount(PANEL);
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).queryByText("Milk 1L")).toBeNull();
  });
});
