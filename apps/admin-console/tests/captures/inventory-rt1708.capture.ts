import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { type Page, expect, test } from "../e2e/fixtures";
import { availability, negativeAvailability } from "../unit/availability-fixtures";
import { PROPOSAL_ID, STORE_A, STORE_B, proposal, summary } from "../unit/redistribution-fixtures";
import { FAILED, FIXED_NOW, json } from "./screen-data";

/**
 * RT-1708 phase 3 (Premium Living, Inventory): evidence captures, run in CI only (the
 * `admin-captures` workflow; no browser on a developer machine). Test code only. In the locale of the
 * Playwright project, mocked Backend-Core with synthetic data, for light and dark and for desktop
 * (1280) and compact (390): the stores list, one store's ledger, the product on-hand (physical,
 * sellable and available to sell; a negative balance; an unknown balance after a failed read), the
 * shipment transfers, the stock differences (stores, one store, and the manager's no-access view),
 * the tracking holds, the count sessions, purchasing and the redistribution proposals, each as the
 * role the state names (the context answers that exact role, so an owner state is the owner), and
 * the store_staff role, which has no Console read access. Each state saves a screenshot, the axe
 * results (WCAG 2.1 A/AA) as JSON, and a findings file with what the page rendered (the scope
 * classes, the headings). A capture never fails on what a page shows or on an axe finding; it fails
 * only when the route crashes. The files do not end `__meta.json`, so `build-index.mjs` ignores them.
 */

const OUT = process.env.CAPTURE_DIR ?? "playwright-report/captures";
const TICKET = "RT-1708";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const THEMES = ["light", "dark"] as const;
const WIDTHS = [1280, 390] as const;
const HEIGHT = 800;
const INV = "**/api/inventory/v1";

mkdirSync(OUT, { recursive: true });

const CAIRO = "0190f000-0000-7000-8000-0000000007a1";
const ALEX = "0190f000-0000-7000-8000-0000000007a2";
const PRODUCT = "0190f000-0000-7000-8000-0000000007c1";
const LOCATION = "0190f000-0000-7000-8000-0000000007d1";
const SESSION = "0190f000-0000-7000-8000-0000000008a1";
const TRANSFER = "0190f000-0000-7000-8000-00000000a001";
const LINE = "0190f000-0000-7000-8000-00000000b001";
const IDENTITY = "0190f000-0000-7000-8000-0000000007b1";
const HOLD = "0190f000-0000-7000-8000-0000000007e1";
const OMAR = "0190f000-0000-7000-8000-0000000000c1";
const SUPPLIER = "0190f000-0000-7000-8000-0000000000d1";

function context(role: string) {
  return {
    user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
    active_tenant: { id: "t1", name: "Northstar Retail" },
    active_store: null,
    active_role_code: role,
    memberships: [
      {
        tenant_id: "t1",
        tenant_name: "Northstar Retail",
        role_code: role,
        store_access_kind: "all",
      },
    ],
  };
}

const stores = [
  {
    id: CAIRO,
    tenant_id: "t1",
    code: "CAI",
    name: "Cairo Festival",
    timezone: "Africa/Cairo",
    is_active: true,
  },
  {
    id: ALEX,
    tenant_id: "t1",
    code: "ALX",
    name: "Alexandria",
    timezone: "Africa/Cairo",
    is_active: true,
  },
  {
    id: STORE_A,
    tenant_id: "t1",
    code: "MAA",
    name: "Maadi",
    timezone: "Africa/Cairo",
    is_active: true,
  },
  {
    id: STORE_B,
    tenant_id: "t1",
    code: "ZAM",
    name: "Zamalek",
    timezone: "Africa/Cairo",
    is_active: true,
  },
];

const movement = {
  id: "0190f000-0000-7000-8000-000000000f01",
  storeId: CAIRO,
  movementType: "outbound",
  quantity: "-2.5000",
  stockingUnit: "kg",
  tenantProductRef: PRODUCT,
  reason: null,
  occurredAt: "2026-10-18T09:00:00Z",
  receivedAt: "2026-10-18T09:00:01Z",
  createdBy: "0190f000-0000-7000-8000-000000000a01",
  origin: "retail",
  integrationState: "pending",
  erpConfirmedAt: null,
  stockLocationId: LOCATION,
  inventoryStatus: "sellable",
  positionInterpreted: false,
  trackingIdentityId: null,
};
const locations = {
  items: [
    {
      id: LOCATION,
      storeId: CAIRO,
      code: "MAIN",
      name: "Main floor",
      kind: "primary",
      isActive: true,
    },
  ],
};
const onHand = (negative: boolean) => ({
  storeId: CAIRO,
  productId: PRODUCT,
  quantity: negative ? "-1.2500" : "11.0000",
  stockingUnit: "kg",
  negativeBalance: negative,
  sellableQuantity: negative ? "-1.2500" : "10.0000",
  statusQuantities: [
    { inventoryStatus: "sellable", quantity: negative ? "-1.2500" : "10.0000" },
    { inventoryStatus: "damaged", quantity: negative ? "0.0000" : "1.0000" },
  ],
  availability: negative ? negativeAvailability() : availability(),
});
const transfer = {
  id: TRANSFER,
  sourceStoreId: CAIRO,
  destinationStoreId: ALEX,
  state: "in_transit",
  lines: [
    {
      id: LINE,
      lineSeq: 1,
      tenantProductRef: PRODUCT,
      stockingUnit: "kg",
      trackingIdentityId: null,
      quantity: "10.0000",
      dispatchedQuantity: "10.0000",
      receivedQuantity: "4.0000",
      shortClosedQuantity: "0.0000",
      inTransitQuantity: "6.0000",
      dispatchMovementId: null,
    },
  ],
  reason: "Weekend restock",
  createdBy: OMAR,
  createdAt: "2026-11-20T08:00:00Z",
  approval: { by: OMAR, at: "2026-11-20T09:00:00Z" },
  reservation: null,
  dispatch: { by: OMAR, at: "2026-11-20T10:00:00Z" },
  dispatchIntegrationState: "confirmed",
  shortClose: null,
  closure: null,
  cancellation: null,
  receiptCount: 1,
  updatedAt: "2026-11-20T10:00:00Z",
};
const snapshot = (over: Record<string, unknown> = {}) => ({
  status: "fresh",
  erpnextWarehouseRef: "Stores - NSR",
  runId: "0190f000-0000-7000-8000-0000000000a9",
  readAt: "2026-10-04T07:58:12.000Z",
  recordedAt: "2026-10-04T08:00:03.000Z",
  staleAfterSeconds: 86400,
  reportedEntryCount: 42,
  pendingRequest: null,
  ...over,
});
const noSnapshot = { runId: null, readAt: null, recordedAt: null, reportedEntryCount: null };
const countSession = {
  id: SESSION,
  storeId: CAIRO,
  state: "submitted",
  scope: { kind: "products", productIds: [PRODUCT] },
  note: null,
  cut: null,
  openedBy: OMAR,
  openedAt: "2026-11-16T08:00:00Z",
  counterIds: [],
  submittedBy: OMAR,
  submittedAt: "2026-11-16T09:00:00Z",
  approval: null,
  cancellation: null,
  lateEventFindingCount: 0,
  updatedAt: "2026-11-16T09:00:00Z",
};
const activeHold = {
  kind: "active_tracking_hold",
  severity: "critical",
  holdId: HOLD,
  holdKind: "quality_hold",
  recallId: null,
  trackingIdentityId: IDENTITY,
  tenantProductRef: PRODUCT,
  identityKind: "batch",
  identityCode: "LOT-2026-0912",
  expiryDate: "2027-03-12",
  placedAt: "2026-10-30T09:14:00Z",
  storeIds: [CAIRO],
};
const supplier = {
  supplierId: SUPPLIER,
  name: "Delta Foods",
  taxRegistrationNumber: null,
  phone: null,
  defaultPaymentTermsDays: 30,
  note: null,
  active: true,
  version: 1,
  createdAt: "2026-12-01T08:00:00Z",
  updatedAt: "2026-12-01T08:00:00Z",
  erpMirror: "not_enabled",
};

type Mock = (page: Page) => Promise<void>;
interface State {
  slug: string;
  route: string;
  /** The role the context answers: an owner state is the owner, never the tenant_admin default. */
  role: string;
  mock?: Mock;
}

const NOT_FOUND = json({ error: { code: "not_found", message: "Not found." } }, 404);

/** The base mocks every state shares: the role's context, the stores, and an empty answer elsewhere. */
async function base(page: Page, role: string): Promise<void> {
  await page.route("**/api/v1/**", (r) => r.fulfill(json({})));
  await page.route(`${INV}/**`, (r) => r.fulfill(NOT_FOUND));
  await page.route("**/api/v1/context/me", (r) => r.fulfill(json(context(role))));
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(stores)));
  await page.route(`${INV}/stores/${CAIRO}/locations`, (r) => r.fulfill(json(locations)));
  await page.route(`${INV}/stores/${CAIRO}/movements**`, (r) =>
    r.fulfill(json({ items: [movement], nextCursor: null })),
  );
  await page.route(`${INV}/on-hand/${CAIRO}/${PRODUCT}`, (r) => r.fulfill(json(onHand(false))));
  await page.route(`${INV}/products/${PRODUCT}/tracking-identities**`, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route("**/api/v1/catalog/products/**", (r) =>
    r.fulfill(json({ summary: { productId: PRODUCT, name: "Mineral water 1.5L" } })),
  );
}

const stockDiffMocks: Mock = async (page) => {
  await page.route("**/api/v1/catalog/erpnext-reconciliation/negative-on-hand/stores**", (r) =>
    r.fulfill(
      json({
        items: [
          {
            storeId: CAIRO,
            storeName: "Cairo Festival",
            snapshot: snapshot(),
            negativeItemCount: 2,
          },
          {
            storeId: ALEX,
            storeName: "Alexandria",
            snapshot: snapshot({ status: "no_snapshot", ...noSnapshot }),
            negativeItemCount: 0,
          },
        ],
        nextCursor: null,
      }),
    ),
  );
  await page.route(
    `**/api/v1/catalog/erpnext-reconciliation/stores/${CAIRO}/negative-on-hand**`,
    (r) =>
      r.fulfill(
        json({
          storeId: CAIRO,
          snapshot: snapshot(),
          items: [
            {
              discrepancyKind: "erpnext_negative_on_hand",
              erpnextItemRef: { doctype: "Item", name: "ITM-0001" },
              mappingStatus: "mapped",
              tenantProduct: { id: PRODUCT, name: "Mineral water 1.5L" },
              erpnextWarehouseRef: "Stores - NSR",
              quantity: "-3.000000",
              stockUom: "Nos",
            },
          ],
          nextCursor: null,
        }),
      ),
  );
};

const trackingMocks: Mock = async (page) => {
  await page.route(`${INV}/settings/tracked-selling`, (r) =>
    r.fulfill(
      json({
        enabled: true,
        changedAt: "2026-11-08T18:00:00Z",
        changedBy: OMAR,
        preconditionsMet: true,
        unmetPreconditions: [],
      }),
    ),
  );
  await page.route("**/api/v1/catalog/tracking-summary", (r) =>
    r.fulfill(json({ hasTrackedProducts: true })),
  );
  await page.route(`${INV}/safety/findings`, (r) =>
    r.fulfill(json({ findings: [activeHold], generatedAt: "2026-11-03T12:32:00Z" })),
  );
  await page.route(`${INV}/tracking-holds**`, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(`${INV}/recalls**`, (r) => r.fulfill(json({ items: [], nextCursor: null })));
  await page.route(`${INV}/tracking-resolutions**`, (r) =>
    r.fulfill(json({ items: [], nextCursor: null, unresolvedCount: 0 })),
  );
  await page.route(`${INV}/safety/sale-line-findings**`, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route("**/api/v1/tenants/t1/members", (r) =>
    r.fulfill(
      json([
        {
          membership_id: "m1",
          user: { id: OMAR, email: "omar@nile.eg", display_name: "Omar Nabil" },
          role_code: "tenant_admin",
          store_access_kind: "all",
          revoked_at: null,
        },
      ]),
    ),
  );
};

const countMocks: Mock = async (page) => {
  await page.route(`${INV}/stores/${CAIRO}/count-sessions**`, (r) =>
    r.fulfill(json({ items: [countSession], nextCursor: null })),
  );
  await page.route(`${INV}/stores/${CAIRO}/count-sessions/${SESSION}`, (r) =>
    r.fulfill(json(countSession)),
  );
  await page.route(`${INV}/stores/${CAIRO}/count-sessions/${SESSION}/variance-lines**`, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(`${INV}/stores/${CAIRO}/count-sessions/${SESSION}/late-event-findings**`, (r) =>
    r.fulfill(json({ items: [], nextCursor: null })),
  );
  await page.route(`${INV}/settings/count-self-approval`, (r) =>
    r.fulfill(json({ enabled: false, reason: null, changedAt: null, changedBy: null })),
  );
  await page.route(`${INV}/settings/count-sessions`, (r) =>
    r.fulfill(
      json({
        enabled: false,
        changedAt: null,
        changedBy: null,
        readinessMet: true,
        unmetReadiness: [],
      }),
    ),
  );
};

const purchasingMocks: Mock = async (page) => {
  await page.route("**/api/v1/purchasing/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    return r.fulfill(json({ items: path.endsWith("/suppliers") ? [supplier] : [] }));
  });
};

const redistributionMocks: Mock = async (page) => {
  await page.route(`${INV}/redistribution-proposals**`, (r) => {
    const path = new URL(r.request().url()).pathname;
    return r.fulfill(
      path.endsWith(PROPOSAL_ID)
        ? json(proposal())
        : json({ items: [summary()], nextCursor: null }),
    );
  });
};

const transfersMocks: Mock = async (page) => {
  await page.route(`${INV}/shipment-transfers**`, (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path.endsWith("/receipts")) return r.fulfill(json({ items: [], nextCursor: null }));
    return r.fulfill(json({ items: [transfer], nextCursor: null }));
  });
  await page.route(`${INV}/settings/shipment-transfers`, (r) =>
    r.fulfill(
      json({
        enabled: true,
        changedAt: "2026-11-20T08:00:00Z",
        changedBy: null,
        delayedTransferThresholdDays: 3,
        readinessMet: true,
        unmetReadiness: [],
      }),
    ),
  );
};

const failing =
  (glob: string): Mock =>
  async (page) => {
    await page.route(glob, (r) => r.fulfill(FAILED));
  };

const STATES: State[] = [
  { slug: "stores-owner", route: "/inventory", role: "owner" },
  { slug: "stores-store-manager", route: "/inventory", role: "store_manager" },
  { slug: "stores-store-staff-denied", route: "/inventory", role: "store_staff" },
  { slug: "store-owner", route: `/inventory/stores/${CAIRO}`, role: "owner" },
  {
    slug: "store-error",
    route: `/inventory/stores/${CAIRO}`,
    role: "owner",
    mock: failing(`${INV}/stores/${CAIRO}/movements**`),
  },
  { slug: "product-owner", route: `/inventory/stores/${CAIRO}/products/${PRODUCT}`, role: "owner" },
  {
    slug: "product-store-manager",
    route: `/inventory/stores/${CAIRO}/products/${PRODUCT}`,
    role: "store_manager",
  },
  {
    slug: "product-negative-owner",
    route: `/inventory/stores/${CAIRO}/products/${PRODUCT}`,
    role: "owner",
    mock: async (page) => {
      await page.route(`${INV}/on-hand/${CAIRO}/${PRODUCT}`, (r) => r.fulfill(json(onHand(true))));
    },
  },
  {
    slug: "product-unknown-owner",
    route: `/inventory/stores/${CAIRO}/products/${PRODUCT}`,
    role: "owner",
    mock: failing(`${INV}/on-hand/${CAIRO}/${PRODUCT}`),
  },
  { slug: "transfers-owner", route: "/inventory/transfers", role: "owner", mock: transfersMocks },
  {
    slug: "transfers-store-manager",
    route: "/inventory/transfers",
    role: "store_manager",
    mock: transfersMocks,
  },
  {
    slug: "stock-differences-owner",
    route: "/stock-discrepancies",
    role: "owner",
    mock: stockDiffMocks,
  },
  {
    slug: "stock-differences-store-owner",
    route: `/stock-discrepancies/${CAIRO}`,
    role: "owner",
    mock: stockDiffMocks,
  },
  {
    slug: "stock-differences-store-manager-denied",
    route: "/stock-discrepancies",
    role: "store_manager",
    mock: stockDiffMocks,
  },
  { slug: "tracking-owner", route: "/tracking", role: "owner", mock: trackingMocks },
  {
    slug: "tracking-store-manager",
    route: "/tracking",
    role: "store_manager",
    mock: trackingMocks,
  },
  {
    slug: "counts-owner",
    route: `/inventory/stores/${CAIRO}/counts`,
    role: "owner",
    mock: countMocks,
  },
  {
    slug: "count-session-owner",
    route: `/inventory/stores/${CAIRO}/counts/${SESSION}`,
    role: "owner",
    mock: countMocks,
  },
  {
    slug: "purchasing-owner",
    route: "/purchasing/suppliers",
    role: "owner",
    mock: purchasingMocks,
  },
  {
    slug: "purchasing-store-manager",
    route: "/purchasing/suppliers",
    role: "store_manager",
    mock: purchasingMocks,
  },
  {
    slug: "redistribution-owner",
    route: "/inventory/redistribution",
    role: "owner",
    mock: redistributionMocks,
  },
  {
    slug: "redistribution-store-manager-denied",
    route: "/inventory/redistribution",
    role: "store_manager",
    mock: redistributionMocks,
  },
];

const stem = (slug: string, locale: string, theme: string, width: number) =>
  join(OUT, `${TICKET}__inventory-${slug}__${locale}__${theme}__${width}`);

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

async function prepare(page: Page, theme: (typeof THEMES)[number]): Promise<void> {
  await page.addInitScript(
    ({ userId, value }: { userId: string; value: string }) => {
      localStorage.setItem(`rt.theme.v1:user:${userId}`, value);
      localStorage.setItem("rt.theme.v1:last", value);
    },
    { userId: "u1", value: theme },
  );
  await page.clock.setFixedTime(FIXED_NOW);
}

async function findings(page: Page, role: string) {
  return page.evaluate((expectedRole: string) => {
    const text = (e: Element) => e.textContent?.trim() ?? "";
    return {
      path: location.pathname,
      role: expectedRole,
      theme: document.documentElement.dataset.theme ?? "light",
      scopedSurfaces: document.querySelectorAll(".surface.pl-scope.pl-ops").length,
      scopedViews: document.querySelectorAll(".pl-scope.pl-ops").length,
      headings: [...document.querySelectorAll("main h1")].map(text),
      listBand: document.querySelectorAll(".list-band").length,
      alerts: document.querySelectorAll("main .rtc-alert, main .glance-error").length,
    };
  }, role);
}

async function save(page: Page, base: string, role: string): Promise<void> {
  await page.screenshot({ path: `${base}.png`, fullPage: true, animations: "disabled" });
  const results = await new AxeBuilder({
    page: page as unknown as ConstructorParameters<typeof AxeBuilder>[0]["page"],
  })
    .withTags(AXE_TAGS)
    .analyze();
  const body = {
    ...(await findings(page, role)),
    axe: {
      tags: AXE_TAGS,
      violationCount: results.violations.length,
      incompleteCount: results.incomplete.length,
      violations: results.violations,
      incomplete: results.incomplete,
    },
  };
  writeFileSync(`${base}__findings.json`, `${JSON.stringify(body, null, 2)}\n`);
}

for (const theme of THEMES) {
  for (const state of STATES) {
    test.describe(`${TICKET} inventory ${state.slug} (${theme})`, () => {
      test("1280 and 390", async ({ page, appLocale }) => {
        test.setTimeout(90_000);
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await prepare(page, theme);
        await base(page, state.role);
        await state.mock?.(page);
        for (const width of WIDTHS) {
          await page.setViewportSize({ width, height: HEIGHT });
          await page.goto(state.route);
          // A page whose read failed shows its banner or panel error, not necessarily an h1.
          await expect(
            page.locator("main h1, main .rtc-alert, main .glance-error").first(),
          ).toBeVisible({ timeout: 20_000 });
          await settle(page);
          expect(errors, `${state.route} ${theme} ${width}`).toEqual([]);
          await save(page, stem(state.slug, appLocale, theme, width), state.role);
        }
      });
    });
  }
}
