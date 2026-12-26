import { deflateSync } from "node:zlib";
import { aiPlanCopyFor } from "../../src/next/org/aiPlanCopy";
import { orgCopyFor } from "../../src/next/org/copy";
import { setupListCopyFor } from "../../src/next/org/setupCopy";
import { orgWriteCopyFor } from "../../src/next/org/writeCopy";
import { writeOffLimitCopyFor } from "../../src/next/org/writeOffLimitCopy";
import { expectNoAxeViolations } from "./axe";
import { mockRealisticApi, offlineTenant } from "./compact-shell-data";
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

/* ---------- RT-1790 (O2) settings fixtures (synthetic) ---------- */
const ACTOR = "0190f000-0000-7000-8000-0000000000a1";
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** A synthetic logo PNG: a dark rounded mark on white or transparent, drawn by `ink(x, y)`. */
function png(w: number, h: number, ink: (x: number, y: number) => boolean, opaque: boolean) {
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) {
      const on = ink(x, y);
      row.set(on ? [20, 60, 120, 255] : [255, 255, 255, opaque ? 255 : 0], 1 + x * 4);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]).toString("base64");
}
const mark = (w: number, h: number) => (x: number, y: number) =>
  (x > w * 0.08 && x < w * 0.3 && y > h * 0.15 && y < h * 0.85) ||
  (x > w * 0.36 && x < w * 0.92 && Math.abs(y - h / 2) < h * 0.12);
const LOGO = {
  revision: 4,
  tenant_display_name: "Nile Demo Retail",
  logo: {
    version: "v4",
    presentation: { card: false },
    warnings: [],
    screen: [
      {
        slot: "pairing",
        scale: 1,
        width_px: 160,
        height_px: 64,
        png_base64: png(160, 64, mark(160, 64), false),
      },
    ],
    receipt: {
      width_px: 300,
      height_px: 100,
      dpi: 203,
      png_base64: png(300, 100, mark(300, 100), true),
    },
    updated_at: "2026-11-28T09:30:00Z",
  },
};
const POLICY = {
  tenantDefault: {
    policyValue: { mode: "limit", limitAmount: "250.00", currencyCode: "EGP" },
    policySource: "tenant",
  },
  latestRevisionId: "r3",
  latestRevision: {
    revisionId: "r3",
    policyValue: { mode: "limit", limitAmount: "250.00", currencyCode: "EGP" },
    reason: "Tighter close for the holiday season",
    effectiveFrom: "2026-12-01T08:00:00Z",
    createdByUserId: ACTOR,
  },
};
const REVISIONS = Array.from({ length: 3 }, (_, i) => ({
  revisionId: `r${3 - i}`,
  kind: "set",
  permanent: false,
  policyValue:
    i === 2
      ? { mode: "none", currencyCode: "EGP" }
      : { mode: "limit", limitAmount: `${250 + i * 250}.00`, currencyCode: "EGP" },
  reason: ["Tighter close for the holiday season", "Opening limit", "Starting policy"][i],
  effectiveFrom: `${["2026-12-01", "2026-11-02", "2026-10-03"][i]}T08:00:00Z`,
  effectiveUntil: null,
  createdByUserId: ACTOR,
  approvedByUserId: null,
  state: i === 0 ? "current" : "superseded",
}));
const VAT = {
  tenantId: "t1",
  vatRegistered: true,
  latestRevisionId: "v1",
  latestRevision: {
    revisionId: "v1",
    vatRegistered: true,
    reason: "Registered with the tax authority",
    createdAt: "2026-11-20T10:00:00Z",
    createdByUserId: ACTOR,
  },
  apply: { status: "applied", appliedAt: "2026-11-20T10:05:00Z", failureCode: null },
};
/* RTV-30: a shop that chose an amount. */
const LIMIT = {
  mode: "limit",
  limitAmount: "750.0000",
  isDefault: false,
  reason: "Small breakages",
  changedAt: "2026-12-01T08:00:00Z",
  changedBy: ACTOR,
};
/* RTV-69: a running AI plan with the four Asks, one of them switched off by the owner. */
const askOf = (id: string, optedOut = false) => ({
  featureId: `ai.manager_${id}.ask_explain`,
  availability: optedOut ? "unavailable" : "available",
  unavailableReason: optedOut ? "feature_disabled_tenant" : null,
  entitled: true,
  optOut: { optedOut, changedAt: optedOut ? "2026-12-09T08:15:00Z" : null },
  meters: [
    {
      meter: `ai.manager_${id}.ask_explain.requests`,
      unit: "request",
      window: "month",
      storeRef: null,
      limit: 500,
      used: 88,
      reserved: 0,
      remaining: 412,
      resetsAt: "2027-01-01T00:00:00Z",
    },
  ],
});
const AI_PLAN = {
  view: "full",
  entitlementVersion: 1,
  optOutVersion: 1,
  state: "trial",
  effectiveFrom: "2026-12-01T08:00:00Z",
  effectiveUntil: "2027-01-31T21:00:00Z",
  evaluatedAt: "2026-12-11T09:00:00Z",
  features: [askOf("catalog"), askOf("ops"), askOf("sales"), askOf("shift", true)],
};
const SETTINGS: Array<[RegExp, unknown]> = [
  [/\/api\/v1\/tenants\/t1\/ai\/entitlements$/, AI_PLAN],
  [/\/api\/inventory\/v1\/settings\/write-off-limit$/, LIMIT],
  [/\/api\/v1\/tenants\/t1\/cash-variance-policy$/, POLICY],
  [
    /\/api\/v1\/tenants\/t1\/cash-variance-policy\/revisions(\?.*)?$/,
    { items: REVISIONS, nextCursor: null },
  ],
  [/\/api\/v1\/tenants\/t1\/vat-setting$/, VAT],
  [/\/api\/v1\/tenants\/t1\/logo$/, LOGO],
  [
    /\/api\/v1\/tenants\/t1\/item-setup$/,
    {
      mode: "check",
      creationApprovedAt: null,
      lastReport: null,
      counts: { waiting: 0, ready: 2, suggested: 1, linked: 9, needsDecision: 0 },
      reasons: [],
    },
  ],
  [/\/api\/v1\/tenants\/t1\/members$/, []],
  [/\/api\/v1\/tenants\/t1\/pricing-offline-settings$/, offlineTenant],
  [
    /\/api\/inventory\/v1\/settings\/tracked-selling$/,
    {
      enabled: false,
      changedAt: null,
      changedBy: null,
      preconditionsMet: false,
      unmetPreconditions: ["identity_anchor", "erp_tracking_import"],
    },
  ],
  [
    /\/api\/inventory\/v1\/settings\/shipment-transfers$/,
    {
      enabled: true,
      changedAt: "2026-11-02T08:00:00Z",
      changedBy: ACTOR,
      delayedTransferThresholdDays: 3,
      readinessMet: true,
      unmetReadiness: [],
    },
  ],
  [
    /\/api\/inventory\/v1\/settings\/count-sessions$/,
    {
      enabled: false,
      changedAt: null,
      changedBy: null,
      readinessMet: false,
      unmetReadiness: [
        { code: "store_warehouse_unmapped", storeId: storeId(2), message: "server words" },
        { code: "connector_not_seen", storeId: null, message: "server words" },
      ],
    },
  ],
  [
    /\/api\/inventory\/v1\/settings\/count-self-approval$/,
    {
      enabled: true,
      reason: "One-person shop at night",
      changedAt: "2026-11-03T08:00:00Z",
      changedBy: ACTOR,
    },
  ],
];

let settingsReads: string[] = [];
async function mockOrg(page: Page, context: unknown = ctx): Promise<URL[]> {
  const reads: URL[] = [];
  settingsReads = [];
  await mockRealisticApi(page, context);
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(STORES)));
  // Synthetic names for the actor ids, so the previews show people, not ids.
  await page.route(/\/api\/v1\/console\/people\?/, (r) => {
    const ids = (new URL(r.request().url()).searchParams.get("ids") ?? "").split(",");
    r.fulfill(json({ items: ids.map((user_id) => ({ user_id, display_name: "Mona Adel" })) }));
  });
  for (const [pattern, body] of SETTINGS) {
    await page.route(pattern, (r) => {
      settingsReads.push(new URL(r.request().url()).pathname);
      return r.fulfill(json(body));
    });
  }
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
const SETTING_VIEWS = [
  "/next/org/cash-policy",
  "/next/org/tax",
  "/next/org/features",
  "/next/org/brand",
  // Appended: the screenshot test indexes the views above.
  "/next/org/offline-prices",
  "/next/org/write-offs",
  "/next/org/setup",
] as const;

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

  test("each settings view sends only its own reads, once (O2)", async ({ page, appLocale }) => {
    const c = orgCopyFor(appLocale);
    await mockOrg(page);
    await page.goto("/next/org");
    await page.waitForLoadState("networkidle");
    // The bar's own read on every screen: which Asks are available (RTV-78).
    const bar = "/api/v1/tenants/t1/ai/entitlements";
    expect(settingsReads).toEqual([bar]);
    const expected: Record<string, string[]> = {
      "/next/org/cash-policy": [
        "/api/v1/tenants/t1/cash-variance-policy",
        "/api/v1/tenants/t1/cash-variance-policy/revisions",
      ],
      "/next/org/tax": ["/api/v1/tenants/t1/vat-setting"],
      "/next/org/write-offs": ["/api/inventory/v1/settings/write-off-limit"],
      "/next/org/features": [
        "/api/inventory/v1/settings/count-self-approval",
        "/api/inventory/v1/settings/count-sessions",
        "/api/inventory/v1/settings/shipment-transfers",
        "/api/inventory/v1/settings/tracked-selling",
        "/api/v1/tenants/t1/ai/entitlements",
      ],
      "/next/org/brand": ["/api/v1/tenants/t1/logo"],
      "/next/org/offline-prices": ["/api/v1/tenants/t1/pricing-offline-settings"],
    };
    for (const [path, reads] of Object.entries(expected)) {
      settingsReads = [];
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1, name: c.title })).toBeVisible();
      await page.waitForLoadState("networkidle");
      // Each of the view's reads once, the bar's read once, and no other view's settings.
      expect([...settingsReads].sort(), path).toEqual([bar, ...reads].sort());
    }
  });

  test("Shop setup (RTV-151): states, next step, axe clean in light and dark, Next opens its screen", async ({
    page,
    appLocale,
  }) => {
    const c = setupListCopyFor(appLocale);
    await mockOrg(page);
    const shop = (id: string, name: string, timezone: string) => ({
      ...STORES[0],
      id,
      name,
      timezone,
    });
    const replies: Array<[RegExp, unknown]> = [
      [
        /\/api\/v1\/stores$/,
        [shop(storeId(0), "Maadi", "UTC"), shop(storeId(1), "Zamalek", "UTC")],
      ],
      [/\/access-entitlement$/, { tenant_id: "t1", state: "unrestricted" }],
      [/\/erpnext-warehouse-mappings$/, { items: [] }],
      [
        /\/api\/v1\/catalog\/products\?/,
        { items: [{ productId: storeId(5), name: "Tea", defaultPrice: null }], nextCursor: null },
      ],
      [/\/api\/v1\/devices\?/, { items: [], nextCursor: null }],
      [/\/api\/v1\/tenants\/t1\/members$/, []],
    ];
    for (const [pattern, body] of replies) {
      await page.route(pattern, (r) => r.fulfill(json(body)));
    }
    // Item setup is refused: its step is not checked, never done.
    await page.route(/item-setup/, (r) => r.fulfill(json({ error: { code: "x" } }, 500)));
    await page.goto("/next/org/setup");
    await expect(page.getByText(`${c.next}: ${c.title.timezone}`)).toBeVisible();
    await expect(page.getByText(`${c.done(4, 9)} · ${c.unchecked(1)}`)).toBeVisible();
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((v) => window.localStorage.setItem("rt.theme.v1:user:u1", v), theme);
      await page.reload();
      await expect(page.getByText(`${c.next}: ${c.title.timezone}`)).toBeVisible();
      for (const [width, height] of [
        [1280, 900],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        await expectNoAxeViolations(page, `shop setup ${appLocale} ${theme} ${width}`);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        if (width === 390) expect(await smallTargets(page)).toEqual([]);
        if (SHOTS)
          await page.screenshot({
            path: `${SHOTS}/setup-${appLocale}-${theme}-${width}.png`,
            fullPage: true,
          });
      }
    }
    await page.locator('[aria-current="step"]').getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/next/network/stores/${storeId(0)}$`));
  });

  test("Tax with VAT per product on (RTV-135): open products and waiting sales, axe clean, no sideways scroll", async ({
    page,
    appLocale,
  }) => {
    await mockOrg(page);
    await page.route(/\/api\/v1\/tenants\/t1\/vat-setting$/, (r) =>
      r.fulfill(
        json({
          ...VAT,
          vatRegistered: false,
          lineTreatment: {
            productsWithoutCategory: { undecided: 12, otherRate: 2 },
            waitingSales: { total: 7, needCategory: 4, beforeBooksStart: 2, creditHeld: 1 },
          },
        }),
      ),
    );
    for (const theme of ["light", "dark"] as const) {
      await page.goto("/next/org/tax");
      await page.evaluate((v) => window.localStorage.setItem("rt.theme.v1:user:u1", v), theme);
      await page.reload();
      await expect(page.locator('a[href="/next/products?tax=unclassified"]')).toBeVisible();
      await expect(page.locator('a[href="/next/products?tax=other"]')).toBeVisible();
      for (const [width, height] of [
        [1280, 900],
        [390, 844],
      ] as const) {
        await page.setViewportSize({ width, height });
        await expectNoAxeViolations(page, `tax lines ${appLocale} ${theme} ${width}`);
        expect(await sideways(page)).toBeLessThanOrEqual(0);
        if (SHOTS)
          await page.screenshot({
            path: `${SHOTS}/tax-lines-${appLocale}-${theme}-${width}.png`,
            fullPage: true,
          });
      }
    }
  });

  for (const width of [1280, 390]) {
    test(`the record panel opens from a row and closes with Escape, back to the row, at ${width}`, async ({
      page,
      appLocale,
    }) => {
      const c = orgCopyFor(appLocale);
      await mockOrg(page);
      // RT-1802: at 390 the panel is a sheet that inerts the page; focus must still come back.
      await page.setViewportSize({ width, height: 900 });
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
  }

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    // Seven views at four widths: more page loads than the default 30s covers under parallel load.
    test.setTimeout(120_000);
    await mockOrg(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of ["/next/org", AUDIT, RUN, RECORD, ...SETTING_VIEWS]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        expect(await sideways(page), `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) expect(await smallTargets(page), `${path} targets at 390`).toEqual([]);
      }
    }
  });

  test("change the write-off rule (RTV-30): at 390, reason required, one PUT", async ({
    page,
    appLocale,
  }) => {
    const c = writeOffLimitCopyFor(appLocale);
    await mockOrg(page);
    const sent: unknown[] = [];
    await page.route(/\/api\/inventory\/v1\/settings\/write-off-limit$/, (r) => {
      if (r.request().method() !== "PUT") return r.fallback();
      sent.push(r.request().postDataJSON());
      return r.fulfill(json({ ...LIMIT, mode: "none", limitAmount: null, reason: "Own stock" }));
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next/org/write-offs");
    const opener = page.locator("#d-org-writeoff-change");
    await expect(opener).toBeEnabled();
    await opener.click();
    const sheet = page.getByRole("dialog", { name: c.change });
    await sheet.getByRole("radio", { name: c.none }).check();
    await sheet.getByRole("button", { name: c.review }).click();
    await expect(sheet.getByText(c.errors.reasonRequired)).toBeVisible();
    await sheet.getByRole("textbox", { name: c.reason }).fill("Own stock");
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoAxeViolations(page, `write-off rule sheet ${appLocale}`);
    await sheet.getByRole("button", { name: c.review }).click();
    const confirm = page.getByRole("alertdialog", { name: c.confirmTitle });
    await expect(confirm).toContainText(c.none);
    await confirm.getByRole("button", { name: c.confirm }).click();
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(sent).toEqual([{ mode: "none", reason: "Own stock" }]);
  });

  test("change the default (O3): sheet and confirm at 390, axe clean, one publish, Escape", async ({
    page,
    appLocale,
  }) => {
    const w = orgWriteCopyFor(appLocale);
    await mockOrg(page);
    const sent: { body: unknown; key: string | null }[] = [];
    await page.route(/\/api\/v1\/tenants\/t1\/cash-variance-policy\/revisions$/, (r) => {
      if (r.request().method() !== "POST") return r.fallback();
      sent.push({
        body: r.request().postDataJSON(),
        key: r.request().headers()["idempotency-key"],
      });
      return r.fulfill(json({ ...POLICY, latestRevisionId: "r4" }, 201));
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next/org/cash-policy");
    const opener = page.locator("#d-org-publish");
    await expect(opener).toBeEnabled();
    await opener.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoAxeViolations(page, `org publish sheet ${appLocale}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/o3-sheet-390-${appLocale}.png` });
    // Escape on an unchanged form closes it, and focus goes back to the opener.
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    await sheet.locator("input[inputmode=decimal]").fill("300");
    await sheet.locator("input[type=text], input:not([type])").last().fill("Busy season");
    await sheet.getByRole("button", { name: w.review }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("Nile Demo Retail");
    expect(await smallTargets(page)).toEqual([]);
    await expectNoAxeViolations(page, `org publish confirm ${appLocale}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/o3-confirm-390-${appLocale}.png` });
    await confirm.locator("button").last().click();
    await expect(sheet).toHaveCount(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({
      expectedRevisionId: POLICY.latestRevisionId,
      policyValue: { mode: "limit", limitAmount: "300", currencyCode: "EGP" },
      reason: "Busy season",
    });
    expect(sent[0]?.key).toBeTruthy();
  });

  test("feature switches (O5): sheets at 390, axe clean, Escape, one PUT with the classic body", async ({
    page,
    appLocale,
  }) => {
    await mockOrg(page);
    const sent: unknown[] = [];
    await page.route(/\/api\/inventory\/v1\/settings\/shipment-transfers$/, (r) => {
      if (r.request().method() !== "PUT") return r.fallback();
      sent.push(r.request().postDataJSON());
      return r.fulfill(
        json({
          enabled: false,
          changedAt: "2026-12-11T08:00:00Z",
          changedBy: "u1",
          delayedTransferThresholdDays: 3,
          readinessMet: true,
          unmetReadiness: [],
        }),
      );
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next/org/features");
    const sheet = page.getByRole("dialog");

    // Switching on with conditions not met is not offered as live (RT-1804): the button says why
    // and opens nothing. The sheet's own link still lists them by code.
    const counts = page.locator("#d-org-f-counts-switch");
    await expect(counts).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator("#d-org-f-counts-switch-blocked")).toBeVisible();
    // Playwright will not click an aria-disabled button; a keyboard user still can press it.
    await counts.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await expect(sheet).toHaveCount(0);
    await page.goto("/next/org/features?panel=feature:counts");
    await expect(sheet).toContainText("store_warehouse_unmapped");
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoAxeViolations(page, `org counts switch ${appLocale}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/o5-counts-390-${appLocale}.png` });
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(counts).toBeFocused();

    // The owner's exception, while allowed: stopping needs no reason.
    await page.locator("#d-org-f-self-switch").click();
    await expect(sheet).toBeVisible();
    await expect(sheet.locator("textarea")).toHaveCount(0);
    await expectNoAxeViolations(page, `org self-approval switch ${appLocale}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/o5-self-390-${appLocale}.png` });
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);

    // Switching transfers off sends the classic whole-value body once.
    await page.locator("#d-org-f-transfers-switch").click();
    await expect(sheet).toBeVisible();
    expect(await smallTargets(page)).toEqual([]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/o5-transfers-390-${appLocale}.png` });
    await sheet.locator("button[type=submit]").click();
    await expect(sheet).toHaveCount(0);
    expect(sent).toEqual([{ enabled: false }]);
  });

  test("AI plan (RTV-69): end date and Asks shown; switching one off sends one keyed PUT", async ({
    page,
    appLocale,
  }) => {
    const c = aiPlanCopyFor(appLocale);
    await mockOrg(page);
    const sent: { path: string; body: unknown; key: string | null }[] = [];
    await page.route(/\/ai\/entitlements\/opt-outs\//, (r) => {
      sent.push({
        path: new URL(r.request().url()).pathname,
        body: r.request().postDataJSON(),
        key: r.request().headers()["idempotency-key"],
      });
      return r.fulfill(json({ ...AI_PLAN, optOutVersion: 2 }));
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next/org/features");
    const panel = page.locator("#d-org-f-ai");
    await expect(panel.getByRole("heading", { level: 2, name: c.title })).toBeVisible();
    await expect(panel.locator("time[datetime='2027-01-31T21:00:00Z']")).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoAxeViolations(page, `org ai plan ${appLocale}`);
    if (SHOTS) await panel.screenshot({ path: `${SHOTS}/ai-plan-390-${appLocale}.png` });

    const opener = panel.locator("[id='d-org-f-ai-ai.manager_sales.ask_explain-switch']");
    await opener.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    expect(await smallTargets(page)).toEqual([]);
    await expectNoAxeViolations(page, `org ai switch ${appLocale}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/ai-switch-390-${appLocale}.png` });
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    await sheet.locator("textarea").fill("Not needed this month");
    await sheet.locator("button[type=submit]").click();
    await expect(sheet).toHaveCount(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      path: "/api/v1/tenants/t1/ai/entitlements/opt-outs/ai.manager_sales.ask_explain",
      body: { expectedOptOutVersion: 1, optedOut: true, reason: "Not needed this month" },
    });
    expect(sent[0]?.key).toBeTruthy();
    if (SHOTS) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.screenshot({ path: `${SHOTS}/ai-plan-1440-${appLocale}.png`, fullPage: true });
    }
  });

  test("VAT registration (O4): sheet at 390, axe clean, Escape, one keyed publish with the classic body", async ({
    page,
    appLocale,
  }) => {
    await mockOrg(page);
    const sent: { body: unknown; key: string | null }[] = [];
    await page.route(/\/api\/v1\/tenants\/t1\/vat-setting\/revisions$/, (r) => {
      sent.push({
        body: r.request().postDataJSON(),
        key: r.request().headers()["idempotency-key"],
      });
      return r.fulfill(json({ ...VAT, vatRegistered: false, latestRevisionId: "v2" }, 201));
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/next/org/tax");
    const opener = page.locator("#d-org-tax-switch");
    await opener.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    await expect(sheet.locator("[data-sheet-cancel]")).toBeFocused();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoAxeViolations(page, `org vat sheet ${appLocale}`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/o4-vat-390-${appLocale}.png` });
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    await sheet.locator("textarea").fill("Below the threshold now");
    await sheet.locator("input[type=checkbox]").check();
    await sheet.locator("button[type=submit]").click();
    await expect(sheet).toHaveCount(0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toEqual({
      expectedRevisionId: "v1",
      vatRegistered: false,
      reason: "Below the threshold now",
      accountantConfirmed: true,
    });
    expect(sent[0]?.key).toBeTruthy();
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
      for (const path of ["/next/org", AUDIT, RUN, RECORD, ...SETTING_VIEWS]) {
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
        ["cash-policy", SETTING_VIEWS[0]],
        ["tax", SETTING_VIEWS[1]],
        ["features", SETTING_VIEWS[2]],
        ["brand", SETTING_VIEWS[3]],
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
