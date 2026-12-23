/**
 * pricing-authority-emission.spec.ts — pricing bundle B (spec 044 §6.1, contract 1.2.0-draft):
 * `CatalogSnapshotPage.pricingAuthority` emission, over the real ReadDownController +
 * ReadDownService (snapshot harness, Testcontainers Postgres, RLS-active).
 *
 * A dedicated tenant/store with two legacy-priced products and NO Pricing Book: under
 * `pricing` authority every product is unpriced but the snapshot still walks its
 * pages, which is what proves the field rides EVERY page, not just the first. The authority
 * row is flipped by direct SQL with triggers off (no cutover writer yet, PR-16b; the
 * legacy-import precedent). The sell-path branch itself is proven in
 * `pricing-authority.spec.ts`; this spec only pins the wire field:
 *   - `legacy` → `"legacy"`, `cutover_in_progress` → `"legacy"`, `pricing` → `"pricing"`;
 *   - present on every snapshot page; absent from delta pages.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import {
  resetHarness,
  startSnapshotHarness,
  stopSnapshotHarness,
  type HarnessHandle,
} from "./snapshot/__snapshot-harness";

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const ACTOR = id("b2e001");
const TENANT = id("b2a001");
const STORE = id("b2c001");
const P1 = id("b2d001");
const P2 = id("b2d002");

let h: HarnessHandle;

interface SnapshotPage {
  items: Array<{ product_id: string }>;
  cursor: string;
  pricingAuthority?: string;
  next_page_token: string | null;
}

function skip(): boolean {
  if (!h.harness) {
    // eslint-disable-next-line no-console
    console.warn("[pricing-authority-emission.spec] skipping — Docker unavailable");
    return true;
  }
  return false;
}

async function setAuthority(authority: "legacy" | "cutover_in_progress" | "pricing"): Promise<void> {
  const c = await h.harness!.env.admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(`UPDATE tenant_pricing_authority SET authority = $2 WHERE tenant_id = $1`, [TENANT, authority]);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
}

/** Walk the whole snapshot at limit=1; every page body, in order. */
async function walkPages(): Promise<SnapshotPage[]> {
  const pages: SnapshotPage[] = [];
  let pageToken: string | null = null;
  do {
    const res = await h.harness!
      .http()
      .get("/api/pos/v1/catalog/snapshot")
      .set("X-Pos-Pricing-Capable", "1")
      .query(pageToken === null ? { limit: 1 } : { limit: 1, page_token: pageToken });
    expect(res.status).toBe(200);
    const body = res.body as SnapshotPage;
    pages.push(body);
    pageToken = body.next_page_token;
  } while (pageToken !== null);
  return pages;
}

beforeAll(async () => {
  h = await startSnapshotHarness();
  if (!h.harness) return;
  const admin = h.harness.env.admin;
  await admin.query(`INSERT INTO users (id, email) VALUES ($1, 'pricing-bundle-b-emission@test.invalid') ON CONFLICT DO NOTHING`, [ACTOR]);
  await admin.query(
    `INSERT INTO tenants (id, slug, name, default_currency_code) VALUES ($1, 'pricing-bundle-b-emission', 'Pricing Bundle B Emission', 'EGP')`,
    [TENANT],
  );
  await admin.query(
    `INSERT INTO stores (id, tenant_id, code, name, timezone, is_active) VALUES ($1, $2, 'PBE', 'PBE', 'UTC', true)`,
    [STORE, TENANT],
  );
  await admin.query(
    `INSERT INTO tenant_products (id, tenant_id, name, default_price, default_currency_code, is_active, tax_category, created_by, updated_by)
     VALUES ($1, $3, 'PBE One', '9.99', 'EGP', true, 'standard', $4, $4),
            ($2, $3, 'PBE Two', '5.00', 'EGP', true, 'standard', $4, $4)`,
    [P1, P2, TENANT, ACTOR],
  );
}, 180_000);

afterAll(async () => {
  await stopSnapshotHarness(h);
}, 60_000);

beforeEach(() => {
  resetHarness(h);
  if (h.harness) {
    h.harness.contextGuard.tenantId = TENANT;
    h.harness.contextGuard.storeId = STORE;
  }
});

describe("pricing bundle B — pricingAuthority emission", () => {
  it.each([
    ["legacy", "legacy"],
    ["cutover_in_progress", "legacy"],
    ["pricing", "pricing"],
  ] as const)("authority %s emits pricingAuthority %s on every snapshot page", async (authority, emitted) => {
    if (skip()) return;
    await setAuthority(authority);
    const pages = await walkPages();
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(page.pricingAuthority).toBe(emitted);
  });

  it("delta pages do not carry pricingAuthority", async () => {
    if (skip()) return;
    await setAuthority("legacy");
    const pages = await walkPages();
    const res = await h.harness!.http().get("/api/pos/v1/catalog/deltas").query({ since: pages[0]!.cursor });
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("pricingAuthority");
  });
});
