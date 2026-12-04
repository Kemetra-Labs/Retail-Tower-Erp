import { expect, test } from "./fixtures";

/**
 * RT-270 (UX-09: no dead destinations) against the BUILT SPA (production
 * preview, C-5 mocked Backend-Core): the sidebar lists only live destinations,
 * with no RF-* gated placeholder.
 */
const ctx = {
  user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: null,
  active_role_code: "owner",
  memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: "owner" }],
};

test("production sidebar shows no RF-* placeholder entries", async ({ page, t }) => {
  await page.route("**/api/v1/**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  );
  await page.route("**/api/v1/context/me", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ctx) }),
  );

  await page.goto("/");
  const nav = page.getByRole("navigation", { name: t("shell.nav.label") });
  await expect(nav.getByRole("link", { name: t("shell.nav.audit") })).toBeVisible();
  // RT-1708 phase 1: the seven areas of DESIGN.md §13.5, then the held-back Management group
  // (tenants, payer accounts, vouchers, offers: their placement is INVENTED, the owner decides).
  await expect(nav.locator(".nav-entry__label")).toHaveText([
    t("shell.nav.overview"),
    t("alerts.nav.label"),
    t("search.nav.label"),
    t("sales.nav.label"),
    t("shell.nav.shiftCloses"),
    t("catalog.nav.label"),
    t("shell.nav.unknownItems"),
    t("brands.nav.label"),
    t("inventory.nav.label"),
    t("shell.nav.stockDiscrepancies"),
    t("reports.nav.label"),
    t("erp.nav.label"),
    t("saleSync.nav.label"),
    t("saleQuarantine.nav.label"),
    t("productRecon.nav.label"),
    t("shell.nav.stores"),
    t("shell.nav.operators"),
    t("devices.nav.label"),
    t("shell.nav.audit"),
    t("settings.nav.label"),
    t("shell.nav.tenants"),
    t("payers.nav.label"),
    t("vouchers.nav.label"),
    t("offers.nav.label"),
    t("shell.signOut"),
  ]);
  await expect(nav.locator(".nav-section")).toHaveText([
    t("shell.nav.area.home"),
    t("shell.nav.area.sales"),
    t("shell.nav.area.items"),
    t("shell.nav.area.stock"),
    t("shell.nav.area.reports"),
    t("shell.nav.area.accounting"),
    t("shell.nav.area.settings"),
    t("shell.nav.section.management"),
  ]);
  await expect(nav.locator("[aria-disabled='true']")).toHaveCount(0);
  await expect(nav.getByText(/^RF-/)).toHaveCount(0);
});
