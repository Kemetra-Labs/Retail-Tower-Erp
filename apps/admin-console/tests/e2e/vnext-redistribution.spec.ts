import { expectNoAxeViolations } from "./axe";
import { STORE, mockRealisticApi, store } from "./compact-shell-data";
import { type Page, expect, test } from "./fixtures";

/**
 * RT-1758 (W5): Stock > Redistribution in the real built shell (owner preview), against a stateful
 * mocked Backend-Core: the proposals list, "Compute a new proposal" (keyed) opening the new proposal,
 * and the record page: review a line, accept it (confirmed first, keyed, the draft transfer linked to
 * its VNext page), and reject with a reason (confirmed first). No sideways scroll and 44px targets
 * at 390; axe in light and dark. When `REDISTRIBUTION_SHOTS_DIR` is set it writes the review
 * screenshots too. Access for other roles is in tests/unit/vnext-redistribution.test.tsx.
 */
const SHOTS = process.env.REDISTRIBUTION_SHOTS_DIR;
const BASE = "/api/inventory/v1/redistribution-proposals";
const OTHER = "0190f000-0000-7000-8000-0000000005a2";
const P_OLD = "0190f000-0000-7000-8000-00000000e001";
const P_NEW = "0190f000-0000-7000-8000-00000000e0ff";
const L1 = "0190f000-0000-7000-8000-00000000e101";
const L2 = "0190f000-0000-7000-8000-00000000e102";
const PRODUCT = "0190f000-0000-7000-8000-0000000009b1";
const TRANSFER = "0190f000-0000-7000-8000-00000000c0aa";
const ME = "u1";
const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const ctx = {
  user: {
    id: ME,
    email: "amal@northstar.eg",
    display_name: "Amal Saleh",
    is_platform_admin: false,
  },
  active_tenant: { id: "t1", name: "Northstar Retail" },
  active_store: null,
  active_role_code: "owner",
  memberships: [
    {
      tenant_id: "t1",
      tenant_name: "Northstar Retail",
      role_code: "owner",
      store_access_kind: "all",
    },
  ],
};
type Call = { path: string; body: string | null; key: string | null };
const NOW = "2026-12-10T08:00:00Z";

function line(id: string, quantity: string) {
  return {
    id,
    productId: PRODUCT,
    sourceStoreId: STORE,
    destinationStoreId: OTHER,
    quantity,
    stockingUnit: "piece",
    warnings: id === L2 ? [{ code: "source_near_reorder_level" }] : [],
    reviewDecision: null,
    acceptOutcome: null,
  };
}

function proposal(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    state: "open",
    acceptEnabled: true,
    createdAt: NOW,
    createdBy: ME,
    expiresAt: "2026-12-11T08:00:00Z",
    decidedAt: null,
    supersededBy: null,
    rejectReason: null,
    rule: { name: "reorder_gap_greedy", version: "1.0.0" },
    computedAt: NOW,
    limits: { maxStores: 50, maxRows: 20000, deadlineMs: 5000, maxLinesPerTransfer: 100 },
    buffer: { minimum: "1.0000", percentOfReorderLevel: 10, rounding: "scale" },
    stores: [
      { storeId: STORE, readAt: NOW, eligibleAsSource: true, exclusion: null },
      { storeId: OTHER, readAt: NOW, eligibleAsSource: false, exclusion: "device_heartbeat_stale" },
    ],
    objective: { deficitBefore: "20.0000", deficitAfter: "4.0000", storePairs: 1, lines: 2 },
    validator: { passed: true, violations: [] },
    warnings: [{ code: "reorder_level_missing", storeId: OTHER, count: 3 }],
    lines: [line(L1, "8.0000"), line(L2, "2.5000")],
    ...over,
  };
}

function summaryOf(p: ReturnType<typeof proposal>) {
  return {
    id: p.id,
    state: p.state,
    acceptEnabled: p.acceptEnabled,
    createdAt: p.createdAt,
    expiresAt: p.expiresAt,
    computedAt: p.computedAt,
    objective: p.objective,
    lineCount: p.lines.length,
    excludedStoreCount: 1,
    warningCount: p.warnings.length,
  };
}

const created = {
  outcome: "created",
  proposedQuantity: "8.0000",
  createdQuantity: "8.0000",
  transferId: TRANSFER,
  reason: null,
  decidedAt: NOW,
  decidedBy: ME,
};

/** Applies a command to a stored proposal as Backend-Core would, so the next read shows it. */
function decide(p: ReturnType<typeof proposal>, op: string, body: Record<string, unknown>) {
  if (op === "review") {
    const [d] = body.lineDecisions as { lineId: string; decision: string }[];
    const lines = p.lines.map((l) =>
      l.id === d.lineId
        ? { ...l, reviewDecision: { decision: d.decision, decidedAt: NOW, decidedBy: ME } }
        : l,
    );
    return { ...p, state: "reviewed", lines };
  }
  if (op === "accept") {
    const ids = body.lineIds as string[];
    const lines = p.lines.map((l) => (ids.includes(l.id) ? { ...l, acceptOutcome: created } : l));
    return { ...p, state: "partially_accepted", lines };
  }
  return { ...p, state: "rejected", rejectReason: body.reason as string, decidedAt: NOW };
}

async function mockRedistribution(page: Page): Promise<Call[]> {
  const calls: Call[] = [];
  const rows = new Map([[P_OLD, proposal(P_OLD)]]);
  page.on("request", (r) => {
    if (r.url().includes("/redistribution-proposals") && r.method() === "POST") {
      calls.push({
        path: new URL(r.url()).pathname,
        body: r.postData(),
        key: r.headers()["idempotency-key"] ?? null,
      });
    }
  });
  await mockRealisticApi(page, ctx);
  const stores = [store, { ...store, id: OTHER, code: "ALX-2000", name: "Alexandria Corniche" }];
  await page.route("**/api/v1/stores", (r) => r.fulfill(json(stores)));
  await page.route(/\/api\/v1\/catalog\/products\/[^/?]+$/, (r) => {
    const id = r.request().url().split("/").pop();
    return r.fulfill(json({ summary: { productId: id, name: "Olive oil 1L" } }));
  });
  await page.route(new RegExp(`${BASE}(\\?.*)?$`), (r) => {
    if (r.request().method() === "POST") {
      const made = proposal(P_NEW);
      rows.set(P_NEW, made);
      return r.fulfill(json(made, 201));
    }
    return r.fulfill(
      json({ items: [...rows.values()].reverse().map(summaryOf), nextCursor: null }),
    );
  });
  await page.route(new RegExp(`${BASE}/[^/?]+(/(review|accept|reject))?$`), (r) => {
    const parts = new URL(r.request().url()).pathname.split("/");
    const op = ["review", "accept", "reject"].includes(parts.at(-1) ?? "") ? parts.pop() : null;
    const id = parts.pop() ?? "";
    const row = rows.get(id);
    if (!row) return r.fulfill(json({ error: { code: "not_found" } }, 404));
    if (!op) return r.fulfill(json(row));
    const next = decide(row, op, JSON.parse(r.request().postData() ?? "{}")) as typeof row;
    rows.set(id, next);
    if (op !== "accept") return r.fulfill(json(next));
    return r.fulfill(
      json({ proposal: next, lines: [{ lineId: L1, outcome: created }], transferIds: [TRANSFER] }),
    );
  });
  return calls;
}

const LIST = "/next/stock/redistribution";
const DETAIL = `${LIST}/${P_OLD}`;
const REJECT = `${DETAIL}?panel=redistribution-reject`;

test.describe("VNext Stock: redistribution (owner)", () => {
  test("list, compute opens the new proposal, and each command is keyed", async ({ page }) => {
    const calls = await mockRedistribution(page);
    await page.goto(LIST);
    await expect(page.locator(".d-stock-tabs a[aria-current=page]")).toHaveCount(1);
    await expect(page.locator(".d-table tbody tr")).toHaveCount(1);
    await page.locator("#d-redistribution-compute").click();
    await expect(page).toHaveURL(new RegExp(`${P_NEW}$`));
    await expect(page.locator("[data-testid=redistribution-line]")).toHaveCount(2);
    expect(calls[0].path).toBe(BASE);
    expect(calls[0].key).toMatch(/^[\x21-\x7E]{16,128}$/);
  });

  test("review, accept (confirmed) and the draft transfer link", async ({ page }) => {
    const calls = await mockRedistribution(page);
    await page.goto(DETAIL);
    const row = page.locator("[data-testid=redistribution-line]").first();
    await row.locator("fieldset button").first().click();
    await expect(row.locator("fieldset button[aria-pressed=true]")).toHaveCount(1);
    await row.locator("input[type=checkbox]").check();
    await page.locator("#d-redistribution-accept").click();
    const ask = page.getByRole("alertdialog");
    await expect(ask.getByTestId("redistribution-confirm-lines")).toContainText("8.0000");
    await ask.locator(".d-btn--primary").click();
    const result = page.getByTestId("redistribution-accept-result");
    await expect(result.locator(`a[href='/next/stock/transfers/${TRANSFER}']`)).toBeVisible();
    const ops = calls.map((c) => c.path.split("/").pop());
    expect(ops).toEqual(["review", "accept"]);
    expect(JSON.parse(calls[1].body ?? "{}")).toEqual({ lineIds: [L1] });
    expect(new Set(calls.map((c) => c.key)).size).toBe(2);
  });

  test("reject takes a reason and asks first", async ({ page }) => {
    const calls = await mockRedistribution(page);
    await page.goto(REJECT);
    const sheet = page.getByRole("dialog");
    await sheet.locator("textarea").fill("  not this week ");
    await sheet.locator(".d-btn--danger").click();
    await page.getByRole("alertdialog").locator(".d-btn--destructive").click();
    await expect(page).toHaveURL(new RegExp(`${P_OLD}$`));
    await expect(page.getByText("not this week")).toBeVisible();
    expect(JSON.parse(calls[0].body ?? "{}")).toEqual({ reason: "not this week" });
  });

  test("no sideways scroll, and 44px targets at 390", async ({ page }) => {
    await mockRedistribution(page);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of [LIST, DETAIL, REJECT]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const over = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(over, `${path} at ${w}px`).toBeLessThanOrEqual(0);
        if (w === 390) {
          const small = await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                "main a, main button, main select, main input, main textarea, [data-ui=vnext] .d-prod-drawer button, [data-ui=vnext] .d-prod-drawer textarea",
              ),
            ]
              .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
              .map((el) => el.closest<HTMLElement>("label.d-check") ?? el)
              .map((el) => {
                const box = el.getBoundingClientRect();
                return { t: el.textContent?.trim(), h: box.height, w: box.width };
              })
              .filter((x) => x.h > 0 && (x.h < 44 || x.w < 44)),
          );
          expect(small, `${path} targets at 390`).toEqual([]);
        }
      }
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe finds nothing, ${theme}`, async ({ page, appLocale }) => {
      await mockRedistribution(page);
      await page.addInitScript((t) => {
        window.localStorage.setItem("rt.theme.v1:last", t);
        window.localStorage.setItem("rt.theme.v1:user:u1", t);
      }, theme);
      for (const path of [LIST, DETAIL, REJECT]) {
        await page.goto(path);
        await expect(page.locator("[data-ui=vnext] h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        await expectNoAxeViolations(page, `redistribution ${path} ${theme} ${appLocale}`);
      }
    });
  }
});

test("review screenshots: redistribution at 1440, 1024 and 390", async ({ page, appLocale }) => {
  test.skip(!SHOTS, "REDISTRIBUTION_SHOTS_DIR not set");
  test.setTimeout(300_000);
  await mockRedistribution(page);
  for (const theme of ["light", "dark"] as const) {
    await page.goto(LIST);
    await page.evaluate((t) => window.localStorage.setItem("rt.theme.v1:user:u1", t), theme);
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const [name, path] of [
        ["list", LIST],
        ["detail", DETAIL],
        ["reject", REJECT],
      ] as const) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await page.screenshot({
          path: `${SHOTS}/redistribution-${name}-${w}-${theme}-${appLocale}.png`,
          fullPage: true,
        });
      }
    }
  }
});
