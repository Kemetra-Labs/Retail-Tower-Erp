import { type Page, expect, test } from "./fixtures";

/**
 * RT-965 (DESIGN.md §8): a failed load reads What → Safety → Action → Evidence, in both locales,
 * against mocked Backend-Core (C-5). The sales list is the surface (RT-1750 retired the classic
 * device list it used before): a 500 whose body carries `request_id`, and a network failure (the
 * request is aborted).
 */
const REQUEST_ID = "req-rt965-0001";
const STORE = "11111111-1111-4111-8111-111111111111";
const SALES = `/sales?store=${STORE}&from=2026-10-01&to=2026-10-07`;

function json(body: unknown, status = 200) {
  return { status, contentType: "application/json", body: JSON.stringify(body) };
}

async function mockBase(page: Page): Promise<void> {
  await page.route("**/api/v1/**", (r) => r.fulfill(json({})));
  await page.route("**/api/v1/device-health**", (r) => r.fulfill({ status: 404 }));
  await page.route("**/api/v1/context/me", (r) =>
    r.fulfill(
      json({
        user: { id: "u1", email: "amal@northstar.eg", display_name: "Amal Saleh" },
        active_tenant: { id: "t1", name: "Northstar Retail" },
        active_store: null,
        active_role_code: "owner",
        memberships: [{ tenant_id: "t1", tenant_name: "Northstar Retail", role_code: "owner" }],
      }),
    ),
  );
  await page.route("**/api/v1/stores", (r) =>
    r.fulfill(
      json([
        {
          id: STORE,
          tenant_id: "t1",
          name: "Cairo Festival City",
          code: "CFC",
          timezone: "Africa/Cairo",
          is_active: true,
        },
      ]),
    ),
  );
}

test("a 500 on the sales list: cause, nothing changed, a retry, and the request id", async ({
  page,
  t,
}) => {
  await mockBase(page);
  await page.route("**/api/v1/sales?**", (r) =>
    r.fulfill(json({ error: { code: "internal", message: "boom", request_id: REQUEST_ID } }, 500)),
  );

  await page.goto(SALES);
  const alert = page.getByRole("alert").filter({ hasText: t("sales.list.loadFailed") });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(t("errors.load.cause.server"));
  await expect(alert).toContainText(t("errors.load.safety"));
  await expect(alert).toContainText(REQUEST_ID);
  await expect(alert.getByRole("button", { name: t("sales.list.retry") })).toBeVisible();
});

test("a network failure on the sales list: cause, nothing changed, a retry that recovers", async ({
  page,
  t,
}) => {
  await mockBase(page);
  let failing = true;
  await page.route("**/api/v1/sales?**", (r) =>
    failing ? r.abort("connectionfailed") : r.fulfill(json({ items: [], nextCursor: null })),
  );

  await page.goto(SALES);
  const alert = page.getByRole("alert").filter({ hasText: t("sales.list.loadFailed") });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(t("errors.load.cause.network"));
  await expect(alert).toContainText(t("errors.load.safety"));
  const retry = alert.getByRole("button", { name: t("sales.list.retry") });
  await expect(retry).toBeVisible();

  failing = false;
  await retry.click();
  await expect(page.getByText(t("sales.list.emptyHint"))).toBeVisible();
  await expect(alert).toHaveCount(0);
});
