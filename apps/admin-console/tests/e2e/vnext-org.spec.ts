import { orgCopyFor } from "../../src/next/org/copy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";
import { sideways, smallTargets } from "./vnext-write-checks";

/**
 * RT-1788 (O1): Organization > Overview and Audit log in the real built shell (owner preview),
 * against a mocked Backend-Core on synthetic data only ("Nile Demo Retail", 12 stores, 120 audit
 * rows with the four support-session actions and one refused cross-tenant row). Nothing is read
 * before Apply; the request carries D3 and D9; no sideways scroll and 44px targets at 390; axe in
 * light and dark. When `ORG_SHOTS_DIR` is set the matrix test writes the AC2 previews (D12-A).
 * Role, state and request evidence is in tests/unit/vnext-org-audit.test.tsx.
 */
const SHOTS = process.env.ORG_SHOTS_DIR;
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: "u1",
    email: "owner@example.test",
    display_name: "Demo Owner",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Nile Demo Retail" },
  active_store: null,
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Nile Demo Retail",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
};
const storeId = (i: number) => `0190f000-0000-7000-8000-${String(100 + i).padStart(12, "0")}`;
const STORES = Array.from({ length: 12 }, (_, i) => ({
  id: storeId(i),
  tenant_id: "t1",
  code: `ND-${i + 1}`,
  name: `Demo Store ${i + 1}`,
  timezone: "Africa/Cairo",
  is_active: true,
}));
const ACTIONS = [
  "shift.close.submitted",
  "catalog.product.updated",
  "auth.login.succeeded",
  "inventory.count.approved",
  "platform.support_session.opened",
  "platform.support_session.renewed",
  "platform.support_session.ended",
  "platform.cross_tenant.accessed",
];
const ROWS = Array.from({ length: 120 }, (_, i) => {
  const action = ACTIONS[i % ACTIONS.length] ?? "shift.close.submitted";
  return {
    id: `0190f000-0000-7000-9000-${String(i).padStart(12, "0")}`,
    occurred_at: new Date(Date.UTC(2026, 11, 10, 18, 0) - i * 7 * 60_000).toISOString(),
    actor_user_id: "0190f000-0000-7000-8000-0000000000a1",
    actor_label: action.startsWith("platform.") ? "Platform support" : null,
    store_id: action.startsWith("platform.") ? null : storeId(i % 12),
    action,
    target_type: "record",
    target_id: `0190f000-0000-7000-a000-${String(i).padStart(12, "0")}`,
    request_id: `0190f000-0000-7000-b000-${String(i).padStart(12, "0")}`,
    metadata:
      i === 7
        ? { outcome: "rejected", reason: "no open support session" }
        : { reason: "synthetic", line_count: i },
  };
});

async function mockOrg(page: Page, context: unknown = ctx): Promise<URL[]> {
  const reads: URL[] = [];
  await mockRealisticApi(page, context);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(STORES)));
  await page.route(/\/api\/v1\/audit\/events(\?.*)?$/, (r) => {
    const url = new URL(r.request().url());
    reads.push(url);
    const from = Number(url.searchParams.get("cursor") ?? "0");
    const items = ROWS.slice(from, from + 50);
    const next = from + 50 < ROWS.length ? String(from + 50) : null;
    return r.fulfill(json({ items, next_cursor: next }));
  });
  return reads;
}

const AUDIT = "/next/org/audit";
const RUN = `${AUDIT}?run=1`;
const RECORD = `${RUN}&sel=${ROWS[4]?.id}`;

test.describe("VNext Organization (owner)", () => {
  test("Overview reads no settings and no audit; Apply runs the audit read", async ({
    page,
    appLocale,
  }) => {
    const c = orgCopyFor(appLocale);
    const reads = await mockOrg(page);
    const settings: string[] = [];
    page.on("request", (r) => {
      if (/cash-variance-policy|vat-setting|tracked-selling|\/logo/.test(r.url()))
        settings.push(r.url());
    });
    await page.goto("/next/org");
    await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(reads).toHaveLength(0);
    expect(settings).toEqual([]);

    await page.getByRole("link", { name: c.tAudit, exact: true }).click();
    await expect(page.getByText(c.prequery("Nile Demo Retail"))).toBeVisible();
    expect(reads).toHaveLength(0);

    await page.getByLabel(c.from).fill("2026-12-01T00:00");
    await page.getByLabel(c.changesOnly).check();
    await page.getByRole("button", { name: c.apply }).click();
    await expect(page.getByRole("table")).toBeVisible();
    expect(reads).toHaveLength(1);
    expect(reads[0]?.searchParams.get("kind")).toBe("change");
    expect(reads[0]?.searchParams.get("from")).toBe("2026-12-01T00:00:00Z");

    await page.getByRole("button", { name: c.loadMore }).click();
    await expect(page.locator(".d-org-table tbody tr")).toHaveCount(100);
    expect(reads[1]?.searchParams.get("cursor")).toBe("50");
  });

  test("the record panel opens from a row and closes with Escape, back to the row", async ({
    page,
    appLocale,
  }) => {
    const c = orgCopyFor(appLocale);
    await mockOrg(page);
    await page.goto(RUN);
    const link = page.locator(".d-org-rowlink").nth(4);
    await link.click();
    const panel = page.getByRole("complementary", { name: c.record });
    await expect(panel).toBeFocused();
    await expect(panel).toContainText("platform.support_session.opened");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(link).toBeFocused();
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockOrg(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of ["/next/org", AUDIT, RUN, RECORD]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(await sideways(page), `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) expect(await smallTargets(page), `${path} targets at 390`).toEqual([]);
      }
    }
  });

  test("a store-limited owner opening an audit link is blocked, and nothing is read", async ({
    page,
    appLocale,
  }) => {
    const c = orgCopyFor(appLocale);
    const limited = {
      ...ctx,
      memberships: [
        { ...ctx.memberships[0], store_access_kind: "specific", store_ids: [storeId(0)] },
      ],
    };
    const reads = await mockOrg(page, limited);
    await page.goto(`${RUN}&action=shift.`);
    await expect(page.getByText(c.auditNoAccess)).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(reads).toHaveLength(0);
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockOrg(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of ["/next/org", AUDIT, RUN, RECORD]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `org ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: matrix at 1440, 1280, 1024, 768 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "ORG_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockOrg(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto("/next/org");
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1280, 800],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["overview", "/next/org"],
        ["audit-prequery", AUDIT],
        ["audit-rows", RUN],
        ["audit-record", RECORD],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        if (theme === "dark")
          await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
        else await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
        await page.screenshot({
          path: `${SHOTS}/matrix-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
