import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { Setup } from "@/next/org/Setup";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

/**
 * RTV-151 Organization > Shop setup on screen: the states, the next step, the links and the words in
 * both languages, over the real hooks with the API wrappers mocked.
 */
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: { active_tenant: { id: "t1", name: "Nile" }, active_role_code: "owner" },
  }),
}));
const api = vi.hoisted(() => ({
  access: vi.fn(),
  stores: vi.fn(),
  vat: vi.fn(),
  warehouses: vi.fn(),
  products: vi.fn(),
  items: vi.fn(),
  devices: vi.fn(),
  members: vi.fn(),
}));
vi.mock("@/lib/tenant-access-queries", () => ({ consoleGetTenantAccessEntitlement: api.access }));
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: api.stores,
}));
vi.mock("@/lib/vat-setting-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/vat-setting-queries")>()),
  consoleGetTenantVatSetting: api.vat,
}));
vi.mock("@/lib/erp-mapping-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/erp-mapping-queries")>()),
  tenantAdminListErpnextWarehouseMappings: api.warehouses,
}));
vi.mock("@/lib/catalog-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/catalog-queries")>()),
  consoleListCatalogProducts: api.products,
}));
vi.mock("@/lib/item-setup-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/item-setup-queries")>()),
  consoleGetItemSetup: api.items,
}));
vi.mock("@/lib/device-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/device-queries")>()),
  consoleListDevices: api.devices,
}));
vi.mock("@/lib/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/client")>()),
  listMembers: api.members,
}));

const ok = (data: unknown) => ({ status: 200, data });
const ALLOWED = [
  "/settings",
  "/stores",
  "/operators",
  "/devices",
  "/erp-connection",
  "/catalog/products",
  "/catalog/import",
];

beforeEach(() => {
  setLocale("en");
  api.access.mockResolvedValue(ok({ state: "unrestricted", unlock_requested_at: null }));
  api.stores.mockResolvedValue(
    ok([{ id: "s1", code: "M", name: "Maadi", timezone: "UTC", is_active: true }]),
  );
  api.vat.mockResolvedValue(
    ok({
      tenantId: "t1",
      vatRegistered: true,
      latestRevisionId: "v1",
      latestRevision: { revisionId: "v1" },
      apply: { status: "applied" },
    }),
  );
  api.warehouses.mockResolvedValue(ok({ items: [] }));
  api.products.mockResolvedValue(
    ok({
      items: [{ productId: "p1", name: "Tea", defaultPrice: { amount: "5", currencyCode: "EGP" } }],
      nextCursor: null,
    }),
  );
  api.items.mockResolvedValue(
    ok({
      mode: "check",
      lastReport: null,
      counts: { waiting: 1, ready: 0, suggested: 0, linked: 0, needsDecision: 0 },
      reasons: [],
    }),
  );
  api.devices.mockResolvedValue(ok({ items: [], nextCursor: null }));
  api.members.mockResolvedValue(ok([]));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLocale("ar");
});

function mount(limited = false) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <Setup tenantId="t1" limited={limited} allowed={new Set(ALLOWED)} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const row = (name: string) =>
  within(screen.getByRole("heading", { level: 3, name }).closest("li") as HTMLElement);

test("shows what is done, marks the next step and links to its screen", async () => {
  mount();
  expect(await screen.findByText("Done: 5 of 9")).toBeTruthy();
  expect(screen.getByText("Next step: Set each store's time zone")).toBeTruthy();
  const zone = row("Set each store's time zone");
  expect(zone.getByText("To do")).toBeTruthy();
  expect(zone.getByText(/Still on UTC, the starting value: .*Maadi/)).toBeTruthy();
  expect(zone.getByRole("link").getAttribute("href")).toBe("/next/network/stores/s1");
  expect(document.querySelectorAll('[aria-current="step"]')).toHaveLength(1);
  expect(row("Choose the VAT setting").getByText("Done")).toBeTruthy();
  expect(row("Add your logo").getByText("Optional")).toBeTruthy();
  expect(row("Account activated").queryByRole("link")).toBeNull();
});

test("nothing is claimed while the reads are on their way", () => {
  api.access.mockReturnValue(new Promise(() => {}));
  mount();
  expect(row("Account activated").getByText("Checking…")).toBeTruthy();
  expect(screen.queryByText("Retail Tower has activated this organization.")).toBeNull();
});

test("a refused or broken read is not checked, and Check again reads it once more", async () => {
  api.vat.mockResolvedValue({ status: 500, error: {} });
  api.access.mockResolvedValue({ status: 404, error: {} });
  mount();
  expect(await screen.findByText(/Done: 3 of 9 · Not checked here: 2/)).toBeTruthy();
  const vat = row("Choose the VAT setting");
  expect(vat.getByText("Not checked here")).toBeTruthy();
  expect(vat.queryByText("Done")).toBeNull();
  api.vat.mockResolvedValue({ status: 500, error: {} });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(api.vat).toHaveBeenCalledTimes(2));
});

test("a 200 without the contract's shape is not checked, and does not break the page", async () => {
  for (const read of [api.stores, api.items, api.members]) read.mockResolvedValue(ok({}));
  mount();
  await waitFor(() => expect(screen.queryByText("Checking…")).toBeNull(), { timeout: 5000 });
  for (const name of ["Add a store", "Link products to ERPNext Items", "Invite your team"]) {
    expect(row(name).getByText("Not checked here")).toBeTruthy();
  }
});

test("an answer that later fails to refresh stops counting as done", async () => {
  mount();
  await screen.findByText("Done: 5 of 9");
  api.stores.mockResolvedValue({ status: 500, error: {} });
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  await waitFor(() => expect(row("Add a store").getByText("Not checked here")).toBeTruthy());
});

test("a member of some stores: tills and item setup are not judged", async () => {
  mount(true);
  await screen.findByText(/Not checked here: 2/);
  expect(row("Pair a till").getByText("Not checked here")).toBeTruthy();
  expect(row("Link products to ERPNext Items").queryByRole("link")).toBeNull();
});

test("Arabic copy", async () => {
  setLocale("ar");
  mount();
  expect(await screen.findByText("تم: 5 من 9")).toBeTruthy();
  expect(row("إضافة متجر").getByText("تم")).toBeTruthy();
  expect(row("إضافة الشعار").getByText("اختياري")).toBeTruthy();
});
