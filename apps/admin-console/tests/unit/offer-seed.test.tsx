/**
 * RTV-143 "Prepare an offer": the new-offer form arriving with one product and one store in the
 * history state. Only a whole, well-formed seed for a store the person may choose fills anything;
 * a filled form is unsaved work, says what this kind of offer cannot do, and saves nothing itself.
 */
import { setLocale } from "@/i18n/locale";
import { offerSeedFrom, offerSeedState } from "@/lib/offerSeed";
import { createQueryClient } from "@/lib/query";
import { OfferPage } from "@/offers/OfferPage";
import { DirtyGuardProvider } from "@/shell/dirty-guard";
import { NavigationBlocker } from "@/shell/navigation-blocker";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, Outlet, RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PRODUCT_Z, STORE_A, STORE_B, draftOffer } from "./offer-fixtures";

const create = vi.fn();
vi.mock("@/lib/offer-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/offer-queries")>()),
  consoleCreateOfferDraft: (...a: unknown[]) => create(...a),
  consoleGetOffer: async () => ({ status: 200, data: draftOffer() }),
  consoleListOfferVersions: async () => ({ status: 200, data: { versions: [] } }),
}));
vi.mock("@/lib/brand-queries", () => ({
  consoleListCatalogBrands: async () => ({ status: 200, data: { brands: [] } }),
}));
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogCategories: async () => ({ status: 200, data: { categories: [] } }),
  consoleGetCatalogProduct: async () => ({
    status: 200,
    data: { summary: { productId: PRODUCT_Z, name: "Fig Jam" } },
  }),
}));
let role = "owner";
let membership: Record<string, unknown> = { store_access_kind: "all" };
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      active_tenant: { id: "t1", name: "Northstar Retail" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", ...membership }],
    },
  }),
}));
let storesLoading = false;
let storesFailure: "answer" | "network" | null = null;
const refetch = vi.fn();
const storeRows = {
  kind: "rows",
  rows: [
    { id: STORE_A, name: "Maadi" },
    { id: STORE_B, name: "Zamalek" },
  ],
};
vi.mock("@/lib/useStoreList", () => ({
  useStoreList: (tenantId: string | null) => {
    const answered = tenantId && !storesLoading && storesFailure !== "network";
    const result = storesFailure === "answer" ? { kind: "error" } : storeRows;
    return {
      result: answered ? result : undefined,
      isLoading: storesLoading,
      isError: storesFailure === "network",
      refetch,
    };
  },
}));

function Layout() {
  return (
    <DirtyGuardProvider>
      <NavigationBlocker />
      <main data-dirty-scope>
        <Outlet />
        <Link to="/elsewhere">Go elsewhere</Link>
      </main>
    </DirtyGuardProvider>
  );
}

function renderAt(state: unknown) {
  const router = createMemoryRouter(
    [
      {
        element: <Layout />,
        children: [
          { path: "/offers/new", element: <OfferPage /> },
          { path: "/offers/:offerId", element: <OfferPage /> },
          { path: "/elsewhere", element: <h1>Elsewhere</h1> },
        ],
      },
    ],
    { initialEntries: [{ pathname: "/offers/new", state }] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const SEED = offerSeedState({ productId: PRODUCT_Z, storeId: STORE_A });
const NOTE = /a single piece doesn't get cheaper/;
const SKIPPED = /The form wasn't filled in/;
const checkbox = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const leave = () => fireEvent.click(screen.getByRole("link", { name: "Go elsewhere" }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(() => {
  role = "owner";
  membership = { store_access_kind: "all" };
  storesLoading = false;
  storesFailure = null;
  refetch.mockReset();
  create.mockReset();
});
afterEach(() => {
  cleanup();
  setLocale("en");
});

describe("the seed in a history state", () => {
  test.each([
    null,
    undefined,
    "offerSeed",
    {},
    { offerSeed: null },
    { offerSeed: "x" },
    { offerSeed: { productId: PRODUCT_Z } },
    { offerSeed: { productId: "1; drop", storeId: STORE_A } },
    { offerSeed: { productId: PRODUCT_Z, storeId: 7 } },
  ])("%j is ignored", (state) => {
    expect(offerSeedFrom(state)).toBeNull();
  });

  test("a whole one is read, and nothing else with it", () => {
    expect(offerSeedFrom({ offerSeed: { ...SEED.offerSeed, percentOff: "99" } })).toEqual(
      SEED.offerSeed,
    );
  });
});

describe("the new offer form", () => {
  test("is filled with the product and the store, and everything else stays blank", async () => {
    renderAt(SEED);
    expect(await screen.findByText("Fig Jam")).toBeTruthy();
    expect((screen.getByRole("radio", { name: "Chosen stores" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(checkbox("Maadi").checked).toBe(true);
    expect(checkbox("Zamalek").checked).toBe(false);
    await waitFor(() => expect(screen.getByText(NOTE)).toBeTruthy());
    expect(screen.getByText(/We don't check whether the price is below cost/)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  test("counts as unsaved: leaving asks, and Stay keeps it", async () => {
    const router = renderAt(SEED);
    await screen.findByText("Fig Jam");
    await settle();
    leave();
    fireEvent.click(await screen.findByRole("button", { name: "Stay on this page" }));
    expect(router.state.location.pathname).toBe("/offers/new");
    expect(screen.getByText("Fig Jam")).toBeTruthy();
    // The blocker resets a task after the answer.
    await settle();
    leave();
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(await screen.findByRole("heading", { name: "Elsewhere" })).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  test("waits for the store list before filling", async () => {
    storesLoading = true;
    renderAt(SEED);
    expect(screen.queryByRole("radio", { name: "Chosen stores" })).toBeNull();
  });

  test.each([
    ["no state", null, false],
    ["junk", { offerSeed: { productId: "nope", storeId: "nope" } }, false],
    [
      "a store that is not the tenant's",
      offerSeedState({ productId: PRODUCT_Z, storeId: PRODUCT_Z }),
      true,
    ],
  ])("%s opens the ordinary blank form, not unsaved", async (_name, state, told) => {
    renderAt(state);
    await screen.findByRole("button", { name: "Save draft" });
    await settle();
    expect(
      (screen.getByRole("radio", { name: /All of the tenant/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.queryByText("Fig Jam")).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
    if (told) await waitFor(() => expect(screen.getByText(SKIPPED)).toBeTruthy());
    else expect(screen.queryByText(SKIPPED)).toBeNull();
    leave();
    expect(await screen.findByRole("heading", { name: "Elsewhere" })).toBeTruthy();
  });

  test("a store outside the person's access is not filled in", async () => {
    membership = { store_access_kind: "specific", accessible_store_ids: [STORE_B] };
    renderAt(SEED);
    await screen.findByRole("button", { name: "Save draft" });
    expect(screen.queryByText("Fig Jam")).toBeNull();
    expect(checkbox("Zamalek").checked).toBe(false);
    await waitFor(() => expect(screen.getByText(SKIPPED)).toBeTruthy());
  });

  test.each(["answer", "network"] as const)(
    "a store list that failed (%s) shows Retry, never a blank form",
    async (failure) => {
      storesFailure = failure;
      const router = renderAt(SEED);
      expect(await screen.findByText(/Couldn't load your stores/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
      expect(screen.queryByText(SKIPPED)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(refetch).toHaveBeenCalledTimes(1);
      // The list answers: the same seed fills the form.
      storesFailure = null;
      await router.navigate("/offers/new", { replace: true, state: SEED });
      expect(await screen.findByText("Fig Jam")).toBeTruthy();
      expect(checkbox("Maadi").checked).toBe(true);
    },
  );

  test("a failed store list without a seed leaves the ordinary blank form", async () => {
    storesFailure = "network";
    renderAt(null);
    expect(await screen.findByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(screen.queryByText(/Couldn't load your stores/)).toBeNull();
  });

  test("a store manager still cannot open it", () => {
    role = "store_manager";
    renderAt(SEED);
    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
  });

  test("Save sends the filled definition and the redirect is not blocked", async () => {
    create.mockResolvedValue({ status: 201, data: draftOffer() });
    const router = renderAt(SEED);
    await screen.findByText("Fig Jam");
    await settle();
    fireEvent.change(screen.getByLabelText(/Name in Arabic/), { target: { value: "عرض التين" } });
    fireEvent.change(screen.getByLabelText(/Starts/), { target: { value: "2027-01-01T09:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(create.mock.calls[0])).toContain(`"productIds":["${PRODUCT_Z}"]`);
    expect(JSON.stringify(create.mock.calls[0])).toContain(`"storeIds":["${STORE_A}"]`);
    await waitFor(() => expect(router.state.location.pathname).not.toBe("/offers/new"));
    expect(screen.queryByRole("button", { name: "Discard changes" })).toBeNull();
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
  });

  test("Arabic: the note", async () => {
    setLocale("ar");
    renderAt(SEED);
    expect(await screen.findByText(/فالقطعة الواحدة لا يقل سعرها/)).toBeTruthy();
  });
});
