import { availability } from "../unit/availability-fixtures";
import { expectNoAxeViolations } from "./axe";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-728 inventory read views E2E against mocked Backend-Core (C-5).
 * S1 (happy path): owner → "Stock movements" → the store → its locations and
 * whole-store ledger (`scope=all`, Load more follows the cursor) → a movement's
 * product → its derived on-hand and tracking identities. Every request is a
 * GET to a Backend-Core route on the app's own origin; nothing is written.
 * S2: store_manager reaches on-hand but never requests tracking identities.
 * RT-399: runs in both locales; copy comes from the catalog (`t`).
 */
const CAIRO = "0190f000-0000-7000-8000-0000000007a1";
const PRODUCT = "0190f000-0000-7000-8000-0000000007c1";
const LOCATION = "0190f000-0000-7000-8000-0000000007d1";
const INV = "/api/inventory/v1";

function ctx(role: string) {
  return {
    user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
    active_tenant: { id: "t1", name: "Northstar Retail" },
    active_store: null,
    active_role_code: role,
    memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: role }],
  };
}

const store = {
  id: CAIRO,
  tenant_id: "t1",
  code: "CAI",
  name: "Cairo Festival",
  timezone: "Africa/Cairo",
  is_active: true,
};

function movement(id: string, quantity: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    storeId: CAIRO,
    movementType: "inbound",
    quantity,
    stockingUnit: "kg",
    tenantProductRef: PRODUCT,
    reason: null,
    occurredAt: "2026-10-18T09:00:00Z",
    receivedAt: "2026-10-18T09:00:01Z",
    createdBy: "0190f000-0000-7000-8000-000000000a01",
    origin: "retail",
    integrationState: "confirmed",
    erpConfirmedAt: "2026-10-18T09:05:00Z",
    stockLocationId: LOCATION,
    inventoryStatus: "sellable",
    positionInterpreted: false,
    trackingIdentityId: null,
    ...overrides,
  };
}

const firstPage = {
  items: [movement("0190f000-0000-7000-8000-000000000f01", "12.0000")],
  nextCursor: "cursor-2",
};
const secondPage = {
  items: [
    movement("0190f000-0000-7000-8000-000000000f02", "-3.0000", {
      movementType: "adjustment",
      tenantProductRef: null,
      reason: "damaged pack",
      integrationState: null,
    }),
  ],
  nextCursor: null,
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

const onHand = {
  storeId: CAIRO,
  productId: PRODUCT,
  quantity: "12.0000",
  stockingUnit: "kg",
  negativeBalance: false,
  sellableQuantity: "12.0000",
  statusQuantities: [{ inventoryStatus: "sellable", quantity: "12.0000" }],
  availability: availability({ primarySellable: "12.0000", availableToSell: "9.0000" }),
};

function json(body: unknown, status = 200) {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

interface Seen {
  movementQueries: URLSearchParams[];
  tracking: number;
  methods: string[];
}

async function mockBase(page: Page, role: string): Promise<Seen> {
  const seen: Seen = { movementQueries: [], tracking: 0, methods: [] };
  await page.route("**/api/v1/**", (r) => r.fulfill(json({})));
  await page.route("**/api/v1/context/me", (r) => r.fulfill(json(ctx(role))));
  await page.route("**/api/v1/stores", (r) => r.fulfill(json([store])));
  await page.route(`**${INV}/**`, (r) => {
    seen.methods.push(r.request().method());
    return r.fulfill(json({ error: { code: "not_found", message: "Not found." } }, 404));
  });
  await page.route(`**${INV}/stores/${CAIRO}/movements**`, (r) => {
    seen.methods.push(r.request().method());
    const query = new URL(r.request().url()).searchParams;
    seen.movementQueries.push(query);
    return r.fulfill(json(query.get("cursor") === "cursor-2" ? secondPage : firstPage));
  });
  await page.route(`**${INV}/stores/${CAIRO}/locations`, (r) => {
    seen.methods.push(r.request().method());
    return r.fulfill(json(locations));
  });
  await page.route(`**${INV}/on-hand/${CAIRO}/${PRODUCT}`, (r) => {
    seen.methods.push(r.request().method());
    return r.fulfill(json(onHand));
  });
  await page.route(`**${INV}/products/${PRODUCT}/tracking-identities**`, (r) => {
    seen.methods.push(r.request().method());
    seen.tracking += 1;
    return r.fulfill(json({ items: [], nextCursor: null }));
  });
  return seen;
}

test("S1: owner → store ledger → product on-hand, read-only", async ({ page: p, t }) => {
  const seen = await mockBase(p, "owner");
  await p.goto("/");
  await p.waitForLoadState("networkidle");
  const requested: URL[] = [];
  p.on("request", (r) => requested.push(new URL(r.url())));

  await p.getByRole("link", { name: t("inventory.nav.label") }).click();
  await expect(p.getByRole("heading", { level: 1, name: t("inventory.nav.label") })).toBeVisible();
  await p.getByRole("link", { name: "Cairo Festival" }).click();

  await expect(p.getByRole("heading", { level: 1, name: "Cairo Festival" })).toBeVisible();
  const locs = p.getByRole("table", { name: t("inventory.locations.caption") });
  await expect(locs).toContainText("Main floor");
  await expect(locs).toContainText(t("inventory.locations.kind.primary"));
  const ledger = p.getByRole("table", { name: t("inventory.movements.caption") });
  await expect(ledger.getByTestId("movement-quantity")).toHaveText(["12.0000 kg"]);
  // Modern concept 2/6 (rule 1): the ERP state and the reason sit behind the
  // details toggle — the default four columns carry only when, type, product
  // and quantity.
  await p.getByRole("button", { name: t("inventory.movements.showMore") }).click();
  await expect(ledger).toContainText(t("inventory.integration.confirmed"));
  await expectNoAxeViolations(p, "inventory store ledger");

  await p.getByRole("button", { name: t("inventory.movements.loadMore") }).click();
  await expect(ledger.getByTestId("movement-quantity")).toHaveText(["12.0000 kg", "-3.0000 kg"]);
  await expect(ledger).toContainText(t("inventory.movements.adhoc"));
  await expect(ledger).toContainText("damaged pack");
  await expect(p.getByRole("button", { name: t("inventory.movements.loadMore") })).toHaveCount(0);
  expect(seen.movementQueries.map((q) => q.get("scope"))).toEqual(["all", "all"]);
  expect(seen.movementQueries.map((q) => q.get("cursor"))).toEqual([null, "cursor-2"]);
  expect(seen.movementQueries.every((q) => !q.has("productId"))).toBe(true);

  await ledger
    .getByRole("link", { name: t("inventory.movements.openProduct", { ref: PRODUCT }) })
    .click();
  await expect(p).toHaveURL(new RegExp(`/inventory/stores/${CAIRO}/products/${PRODUCT}$`));
  await expect(p.getByTestId("on-hand-quantity")).toHaveText("12.0000 kg");
  // RT-1579: Available To Sell is its own figure beside the physical one.
  await expect(p.getByTestId("availability-ats")).toHaveText("9.0000 kg");
  await expect(p.getByTestId("availability-on-order")).toHaveText(
    t("inventory.availability.onOrderNone"),
  );
  await expect(p.getByText(t("inventory.tracking.empty"))).toBeVisible();
  await expectNoAxeViolations(p, "inventory product on-hand");
  expect(seen.tracking).toBe(1);

  // Reads only, all on the app's own origin: no write, no ERPNext / Frappe call.
  expect(seen.methods.every((m) => m === "GET")).toBe(true);
  const origin = new URL(p.url()).origin;
  expect(requested.filter((url) => url.origin !== origin)).toEqual([]);
  const api = [
    ...new Set(requested.filter((u) => u.pathname.startsWith("/api/")).map((u) => u.pathname)),
  ];
  for (const path of api) {
    expect(path).toMatch(
      /^\/api\/(v1\/(stores|context)|inventory\/v1\/(stores|on-hand|products))(\/|$)/,
    );
  }
});

test("S2: store_manager sees on-hand but never requests tracking identities", async ({
  page: p,
  t,
}) => {
  const seen = await mockBase(p, "store_manager");
  await p.goto(`/inventory/stores/${CAIRO}/products/${PRODUCT}`);
  await expect(p.getByTestId("on-hand-quantity")).toHaveText("12.0000 kg");
  await expect(p.getByRole("heading", { name: t("inventory.tracking.title") })).toHaveCount(0);
  expect(seen.tracking).toBe(0);
});

/**
 * RT-436: the on-hand page labels Physical / Sellable / ERP Book separately
 * (ERP Book is only a link to the store's ERPNext snapshot view, never a
 * number), and the status-disposition action posts one status move.
 */
const STATUS_MOVES = `**${INV}/stores/${CAIRO}/status-moves`;

test("S3: owner records a Sellable → Damaged move; the on-hand is re-read", async ({
  page: p,
  t,
}) => {
  const seen = await mockBase(p, "owner");
  const posts: { key: string | undefined; body: unknown }[] = [];
  await p.route(STATUS_MOVES, (r) => {
    posts.push({
      key: r.request().headers()["idempotency-key"],
      body: r.request().postDataJSON(),
    });
    return r.fulfill(
      json({ id: "0190f000-0000-7000-8000-000000000b01", kind: "status_move" }, 201),
    );
  });
  await p.goto(`/inventory/stores/${CAIRO}/products/${PRODUCT}`);
  await expect(p.getByTestId("on-hand-quantity")).toHaveText("12.0000 kg");
  await expect(p.getByTestId("on-hand-sellable")).toHaveText("12.0000 kg");
  const erp = p.getByTestId("on-hand-erp-book");
  await expect(erp).toContainText(t("inventory.onHand.erpBookLink"));
  await expect(erp.getByRole("link")).toHaveAttribute("href", `/next/stock/diff/${CAIRO}`);
  // A single-location store: no location field (simple-retailer UX).
  await expect(p.getByLabel(t("inventory.move.location"))).toHaveCount(0);
  await expectNoAxeViolations(p, "inventory status move form");

  await p.getByLabel(t("inventory.move.quantity"), { exact: false }).fill("2.5");
  await p.getByRole("button", { name: t("inventory.move.submit") }).click();
  await expect(p.getByText(t("inventory.move.recorded"))).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0].key).toMatch(/^[\x21-\x7E]{16,128}$/);
  expect(posts[0].body).toEqual({
    tenantProductRef: PRODUCT,
    quantity: "2.5",
    stockingUnit: "kg",
    fromStatus: "sellable",
    toStatus: "damaged",
    reasonCode: "damage",
  });
  expect(seen.methods.filter((m) => m !== "GET")).toEqual([]);
});

test("S4: a known refusal reads in the console's language, with its code", async ({
  page: p,
  t,
}) => {
  await mockBase(p, "store_manager");
  await p.route(STATUS_MOVES, (r) =>
    r.fulfill(
      json(
        {
          error: {
            code: "tracking_identity_required",
            message: "This product is tracked; tracked moves are not supported yet.",
            request_id: "0190f000-0000-7000-8000-0000000007e1",
          },
        },
        409,
      ),
    ),
  );
  await p.goto(`/inventory/stores/${CAIRO}/products/${PRODUCT}`);
  await expect(p.getByTestId("on-hand-quantity")).toHaveText("12.0000 kg");
  // A store_manager is not offered damaged / expired as a source.
  await expect(p.getByLabel(t("inventory.move.from")).locator("option")).toHaveCount(2);
  await p.getByLabel(t("inventory.move.quantity"), { exact: false }).fill("1");
  await p.getByRole("button", { name: t("inventory.move.submit") }).click();
  const box = p.getByTestId("move-rejection");
  await expect(box).toContainText(t("inventory.move.refusal.tracked"));
  await expect(box).not.toContainText("tracked moves are not supported yet");
  await expect(box).toContainText("tracking_identity_required");
  await expect(p.getByText(t("inventory.move.recorded"))).toHaveCount(0);
});

test("S5: a cashier gets no status-move form", async ({ page: p, t }) => {
  await mockBase(p, "cashier");
  await p.goto(`/inventory/stores/${CAIRO}/products/${PRODUCT}`);
  await expect(p.getByRole("heading", { name: t("inventory.move.title") })).toHaveCount(0);
});

test("S6: a store with a second active location offers it", async ({ page: p, t }) => {
  await mockBase(p, "owner");
  await p.route(`**${INV}/stores/${CAIRO}/locations`, (r) =>
    r.fulfill(
      json({
        items: [
          ...locations.items,
          {
            id: "0190f000-0000-7000-8000-0000000007d2",
            storeId: CAIRO,
            code: "BACK",
            name: "Back room",
            kind: "storage",
            isActive: true,
          },
        ],
      }),
    ),
  );
  await p.goto(`/inventory/stores/${CAIRO}/products/${PRODUCT}`);
  await expect(p.getByLabel(t("inventory.move.location"))).toBeVisible();
  await expect(p.getByLabel(t("inventory.move.location")).locator("option")).toHaveCount(2);
});
