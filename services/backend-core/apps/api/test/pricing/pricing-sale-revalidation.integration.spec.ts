/**
 * RTV-20 B5 — PR-12 asynchronous sale price revalidation against real PostgreSQL
 * (Testcontainers, every migration, NOBYPASSRLS `app_test` pool):
 *   - matching priced sale → 0 findings;
 *   - tampered unit price → `price_mismatch`;
 *   - older-revision sale after a newer critical revision on the same key → `sold_before_correction`;
 *   - idempotent re-run inserts 0 duplicates;
 *   - tenant RLS isolation (`TENANT_B` sees 0 of `TENANT_A`'s findings);
 *   - retroactive matching via `PosPricingService.reportIncidents` outbox emission +
 *     `revalidateDeviceEpisodesOnIncidents` when a `ran_ahead` incident arrives after
 *     sale capture (`early_activation` and `possible_early_activation`), plus no findings
 *     and no outbox event for a `rolled_back`-only episode;
 *   - `store_local` critical revision activation resolved in the Store's own timezone.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import {
  OUTBOX_EVENT_TYPES,
  revalidateDeviceEpisodesOnIncidents,
  revalidateSalePricing,
  runWithTenantContext,
} from "@data-pulse-2/db";

import { PosPricingService } from "../../src/pricing/pos-stream/pos-pricing.service";
import { ProjectionSummaries } from "../../src/pricing/pos-stream/projection-summaries";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../_helpers/postgres-container";

const id = (tag: string): string => `0b000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const TENANT_A = id("a001");
const TENANT_B = id("b001");
const STORE_A = id("a011");
const STORE_LOCAL = id("a012");
const DEVICE_A = id("a021");
const DEVICE_LOCAL = id("a022");
const AUTHOR = id("a0a1");
const BOOK_A = id("a101");
const ZONE_DEFAULT = id("a102");
const PRODUCT_1 = id("a201");
const PRODUCT_2 = id("a202");
const PRODUCT_3 = id("a203");
const EVENT_1 = id("a301");
const EVENT_2 = id("a302");
const EVENT_3 = id("a303");
const CS_1 = id("a401");
const CS_2 = id("a402");
const CS_3 = id("a403");

const SALE_OK = id("a501");
const LINE_OK = id("a511");
const SALE_TAMPERED = id("a502");
const LINE_TAMPERED = id("a512");
const SALE_CRIT = id("a503");
const LINE_CRIT = id("a513");
const SALE_RETRO = id("a504");
const LINE_RETRO_EARLY = id("a514");
const LINE_RETRO_POSSIBLE = id("a515");
const SALE_ROLLED = id("a505");
const LINE_ROLLED = id("a516");
const SALE_LOCAL_CRIT = id("a506");
const LINE_LOCAL_CRIT = id("a517");

let env: PgTestEnv | null = null;
let posPricing: PosPricingService;

function when(name: string, fn: () => Promise<void>): void {
  it(name, async () => {
    if (env === null) return;
    await fn();
  });
}

async function seedFixture(admin: PgTestEnv["admin"]): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL session_replication_role = replica");
    await c.query(
      `INSERT INTO tenants (id, slug, name, default_currency_code)
       VALUES ($1, 'reval-a', 'Reval A', 'EGP'), ($2, 'reval-b', 'Reval B', 'EGP')`,
      [TENANT_A, TENANT_B],
    );
    await c.query(
      `INSERT INTO stores (id, tenant_id, code, name, timezone)
       VALUES ($1, $3, 'A1', 'Store A1', 'UTC'),
              ($2, $3, 'A2', 'Store Local', 'America/New_York')`,
      [STORE_A, STORE_LOCAL, TENANT_A],
    );
    await c.query(
      `INSERT INTO users (id, email) VALUES ($1, 'rtv20-reval@example.test')`,
      [AUTHOR],
    );
    await c.query(
      `INSERT INTO devices (id, tenant_id, store_id, token_hash, label)
       VALUES ($1, $3, $4, decode(md5('reval-dev'), 'hex'), 'till-1'),
              ($2, $3, $5, decode(md5('reval-local'), 'hex'), 'till-local')`,
      [DEVICE_A, DEVICE_LOCAL, TENANT_A, STORE_A, STORE_LOCAL],
    );
    await c.query(
      `INSERT INTO tenant_products (id, tenant_id, name, is_active, tax_category, created_by, updated_by)
       VALUES ($1, $4, 'P1', true, 'standard', $5, $5),
              ($2, $4, 'P2', true, 'standard', $5, $5),
              ($3, $4, 'P3', true, 'standard', $5, $5)`,
      [PRODUCT_1, PRODUCT_2, PRODUCT_3, TENANT_A, AUTHOR],
    );
    await c.query(
      `INSERT INTO price_books (id, tenant_id, code, name, currency_code, tax_price_basis, pricing_context, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, 'RETAIL', 'Retail', 'EGP', 'inclusive', 'retail', true, $3, $3)`,
      [BOOK_A, TENANT_A, AUTHOR],
    );
    await c.query(
      `INSERT INTO price_zones (id, tenant_id, price_book_id, code, name, is_default, created_by_user_id, correlation_id)
       VALUES ($1, $2, $3, 'DEFAULT', 'Default', true, $4, $4)`,
      [ZONE_DEFAULT, TENANT_A, BOOK_A, AUTHOR],
    );
    // Revision 1 (non-critical), Revision 2 (critical absolute on STORE_A), Revision 3 (critical store_local on STORE_LOCAL).
    const hash = `sha256:${"0".repeat(64)}`;
    await c.query(
      `INSERT INTO change_sets (id, tenant_id, domain, kind, title, reason, state, validated_at_revision, preview_hash,
                                target_store_set_hash, sensitive, approved_by_user_id, approved_at, revision_no,
                                published_by_user_id, published_at, created_by_user_id, correlation_id)
       VALUES ($1, $4, 'pricing', 'standard', 'rev1', NULL, 'published', 0, $6, $6, false, $5, '2026-12-01T00:00:00Z', 1, $5, '2026-12-01T00:00:00Z', $5, $5),
              ($2, $4, 'pricing', 'emergency', 'rev2', 'urgent fix', 'published', 0, $6, $6, false, $5, '2026-12-10T09:50:00Z', 2, $5, '2026-12-10T09:50:00Z', $5, $5),
              ($3, $4, 'pricing', 'emergency', 'rev3', 'urgent local fix', 'published', 0, $6, $6, false, $5, '2026-12-10T09:50:00Z', 3, $5, '2026-12-10T09:50:00Z', $5, $5)`,
      [CS_1, CS_2, CS_3, TENANT_A, AUTHOR, hash],
    );
    await c.query(
      `INSERT INTO pricing_revisions (id, tenant_id, revision_no, change_set_id, kind, published_by_user_id, earliest_effective_at, correlation_id, critical)
       VALUES (gen_random_uuid(), $1, 1, $2, 'publish', $5, '2026-12-01T00:00:00Z', $5, false),
              (gen_random_uuid(), $1, 2, $3, 'emergency', $5, '2026-12-10T10:00:00Z', $5, true),
              (gen_random_uuid(), $1, 3, $4, 'emergency', $5, '2026-12-10T15:00:00Z', $5, true)`,
      [TENANT_A, CS_1, CS_2, CS_3, AUTHOR],
    );
    await c.query(
      `INSERT INTO pricing_revision_stores (tenant_id, store_id, revision_no, created_by_user_id, correlation_id)
       VALUES ($1, $2, 1, $4, $4), ($1, $2, 2, $4, $4), ($1, $3, 1, $4, $4), ($1, $3, 3, $4, $4)`,
      [TENANT_A, STORE_A, STORE_LOCAL, AUTHOR],
    );
    // EVENT_1: PRODUCT_1 = 100.0000 from 2026-12-01.
    // EVENT_2: PRODUCT_2 = 50.0000 from 2026-12-10T10:30:00Z (after anchoredAt 10:00Z → early_activation).
    // EVENT_3: PRODUCT_3 = 75.0000 from 2026-12-10T09:30:00Z (in (trustedFloor 09:00Z, anchoredAt 10:00Z] → possible_early_activation).
    await c.query(
      `INSERT INTO price_events
         (id, tenant_id, price_book_id, scope, product_id, sell_unit, price_kind, price, currency_code,
          time_basis, effective_from, state, published_in_revision, change_set_id, source, created_by_user_id, correlation_id)
       VALUES
         ($1, $4, $5, 'book', $6, 'each', 'regular', 100.0000, 'EGP', 'absolute', '2026-12-01T00:00:00Z', 'active', 1, $9, 'change_set', $10, $10),
         ($2, $4, $5, 'book', $7, 'each', 'regular', 50.0000, 'EGP', 'absolute', '2026-12-10T10:30:00Z', 'active', 1, $9, 'change_set', $10, $10),
         ($3, $4, $5, 'book', $8, 'each', 'regular', 75.0000, 'EGP', 'absolute', '2026-12-10T09:30:00Z', 'active', 1, $9, 'change_set', $10, $10)`,
      [EVENT_1, EVENT_2, EVENT_3, TENANT_A, BOOK_A, PRODUCT_1, PRODUCT_2, PRODUCT_3, CS_1, AUTHOR],
    );
    // Critical revision 2 touches PRODUCT_1 at 2026-12-10T10:00:00Z (absolute).
    await c.query(
      `INSERT INTO price_change_set_lines
         (tenant_id, change_set_id, change_set_version, line_no, item_list_version, item_position,
          op, scope, price_book_id, product_id, sell_unit, time_basis, effective_from, new_price, class, created_by_user_id, correlation_id)
       SELECT $1, $2, c.version, 1, 1, 1, 'set_price', 'book', $3, $4, 'each', 'absolute', '2026-12-10T10:00:00Z', 120.0000, 'new', $5, $5
         FROM change_sets c WHERE c.id = $2`,
      [TENANT_A, CS_2, BOOK_A, PRODUCT_1, AUTHOR],
    );
    await c.query(
      `INSERT INTO price_change_set_preview_lines
         (tenant_id, change_set_id, change_set_version, line_no, row_no, store_id, product_id,
          sell_unit, effective_from, class, devices)
       SELECT $1, $2, c.version, 1, 1, $3, $4, 'each', '2026-12-10T10:00:00Z', 'new', 1
         FROM change_sets c WHERE c.id = $2`,
      [TENANT_A, CS_2, STORE_A, PRODUCT_1],
    );
    // Critical revision 3 touches PRODUCT_1 at store_local 2026-12-10 10:00 (15:00Z in America/New_York EST).
    // Preview `effective_from` intentionally carries a stale UTC timestamp (10:00Z) to prove store_local wins.
    await c.query(
      `INSERT INTO price_change_set_lines
         (tenant_id, change_set_id, change_set_version, line_no, item_list_version, item_position,
          op, scope, price_book_id, product_id, sell_unit, time_basis, effective_from_local, new_price, class, created_by_user_id, correlation_id)
       SELECT $1, $2, c.version, 1, 1, 1, 'set_price', 'book', $3, $4, 'each', 'store_local', '2026-12-10T10:00:00', 130.0000, 'new', $5, $5
         FROM change_sets c WHERE c.id = $2`,
      [TENANT_A, CS_3, BOOK_A, PRODUCT_1, AUTHOR],
    );
    await c.query(
      `INSERT INTO price_change_set_preview_lines
         (tenant_id, change_set_id, change_set_version, line_no, row_no, store_id, product_id,
          sell_unit, effective_from, class, devices)
       SELECT $1, $2, c.version, 1, 1, $3, $4, 'each', '2026-12-10T10:00:00Z', 'new', 1
         FROM change_sets c WHERE c.id = $2`,
      [TENANT_A, CS_3, STORE_LOCAL, PRODUCT_1],
    );

    const seedSale = async (
      saleId: string,
      ext: string,
      total: number,
      receivedAt: string,
      storeId = STORE_A,
      deviceId = DEVICE_A,
    ) => {
      await c.query(
        `INSERT INTO sales (id, tenant_id, store_id, currency_code, pos_total, occurred_at, received_at, business_date,
                            source_system, external_id, payload_hash, created_by, device_id)
         VALUES ($1, $2, $3, 'EGP', $4, $5, $5, '2026-12-10', 'pos', $6, repeat('a', 64), $7, $8)`,
        [saleId, TENANT_A, storeId, total, receivedAt, ext, AUTHOR, deviceId],
      );
    };
    const seedLine = async (
      saleId: string,
      lineId: string,
      productId: string,
      eventId: string,
      price: number,
      pricedAt: string,
      clockState: "anchored" | "unverified",
      episode: number | null,
      storeId = STORE_A,
    ) => {
      await c.query(
        `INSERT INTO sale_lines (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit, tenant_product_ref)
         VALUES ($1, $2, $3, $4, 'L', $5, 'EGP', 1, $5, 'each', $6)`,
        [lineId, saleId, TENANT_A, storeId, price, productId],
      );
      await c.query(
        `INSERT INTO sale_line_pricing_provenance (tenant_id, store_id, sale_id, sale_line_id, origin, source_scope, price_event_id, price_kind, pricing_revision)
         VALUES ($1, $2, $3, $4, 'pricing', 'book', $5, 'regular', 1)`,
        [TENANT_A, storeId, saleId, lineId, eventId],
      );
      await c.query(
        `INSERT INTO sale_line_pricing_capture (sale_line_id, sale_id, tenant_id, store_id, priced_at, priced_at_upper, time_basis_epoch, stale, clock_state, untrusted_episode)
         VALUES ($1, $2, $3, $4, $5, $5, 0, false, $6, $7)`,
        [lineId, saleId, TENANT_A, storeId, pricedAt, clockState, episode],
      );
    };

    await seedSale(SALE_OK, "ext-ok", 100, "2026-12-10T09:05:00Z");
    await seedLine(SALE_OK, LINE_OK, PRODUCT_1, EVENT_1, 100, "2026-12-10T09:00:00Z", "anchored", null);

    await seedSale(SALE_TAMPERED, "ext-tampered", 90, "2026-12-10T09:05:00Z");
    await seedLine(SALE_TAMPERED, LINE_TAMPERED, PRODUCT_1, EVENT_1, 90, "2026-12-10T09:00:00Z", "anchored", null);

    await seedSale(SALE_CRIT, "ext-crit", 100, "2026-12-10T10:10:00Z");
    await seedLine(SALE_CRIT, LINE_CRIT, PRODUCT_1, EVENT_1, 100, "2026-12-10T10:05:00Z", "anchored", null);

    // Sale with untrusted episode 1:
    //   EVENT_2 starts at 10:30:00Z (> anchoredAt 10:00:00Z → early_activation).
    //   EVENT_3 starts at 09:30:00Z (in (trustedFloor 09:00:00Z, anchoredAt 10:00:00Z] → possible_early_activation).
    await seedSale(SALE_RETRO, "ext-retro", 125, "2026-12-10T11:00:00Z");
    await seedLine(SALE_RETRO, LINE_RETRO_EARLY, PRODUCT_2, EVENT_2, 50, "2026-12-10T10:35:00Z", "unverified", 1);
    await seedLine(SALE_RETRO, LINE_RETRO_POSSIBLE, PRODUCT_3, EVENT_3, 75, "2026-12-10T09:35:00Z", "unverified", 1);

    // Sale with untrusted episode 2 (rolled_back only → no findings, no outbox event).
    await seedSale(SALE_ROLLED, "ext-rolled", 100, "2026-12-10T11:00:00Z");
    await seedLine(SALE_ROLLED, LINE_ROLLED, PRODUCT_1, EVENT_1, 100, "2026-12-10T09:10:00Z", "unverified", 2);

    // Sale at STORE_LOCAL (America/New_York) priced at 12:00Z (07:00 EST < 10:00 EST / 15:00Z → no sold_before_correction).
    await seedSale(SALE_LOCAL_CRIT, "ext-local", 100, "2026-12-10T12:05:00Z", STORE_LOCAL, DEVICE_LOCAL);
    await seedLine(SALE_LOCAL_CRIT, LINE_LOCAL_CRIT, PRODUCT_1, EVENT_1, 100, "2026-12-10T12:00:00Z", "anchored", null, STORE_LOCAL);

    await c.query("COMMIT");
  } finally {
    c.release();
  }
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") return;
    throw err;
  }
  await applyAllUpAndCreateAppRole(env);
  await seedFixture(env.admin);
  posPricing = new PosPricingService(env.app, new ProjectionSummaries(env.app));
}, 240_000);

afterAll(async () => {
  if (env !== null) await stopPgEnv(env);
}, 60_000);

const findingsOf = (tenantId: string, saleId: string) =>
  runWithTenantContext(env!.app, { tenantId, isPlatformAdmin: false }, async (c) => {
    const r = await c.query<{ sale_line_id: string; kind: string; critical_revision: string | null; incident_untrusted_episode: string | null }>(
      `SELECT sale_line_id::text, kind, critical_revision::text, incident_untrusted_episode::text
         FROM pricing_sale_line_findings WHERE sale_id = $1 ORDER BY sale_line_id, kind`,
      [saleId],
    );
    return r.rows;
  });

describe("PR-12 revalidateSalePricing + retroactive clock-incident matching", () => {
  when("records no findings for a matching sale, price_mismatch on tamper, and sold_before_correction after critical rev", async () => {
    const run = (saleId: string) =>
      runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
        revalidateSalePricing(c, { tenantId: TENANT_A, storeId: STORE_A, saleId }),
      );

    expect(await run(SALE_OK)).toBe(0);
    expect(await run(SALE_TAMPERED)).toBe(1);
    expect(await run(SALE_TAMPERED)).toBe(0); // idempotent
    expect(await run(SALE_CRIT)).toBe(1);

    expect(await findingsOf(TENANT_A, SALE_TAMPERED)).toEqual([
      { sale_line_id: LINE_TAMPERED, kind: "price_mismatch", critical_revision: null, incident_untrusted_episode: null },
    ]);
    expect(await findingsOf(TENANT_A, SALE_CRIT)).toEqual([
      { sale_line_id: LINE_CRIT, kind: "sold_before_correction", critical_revision: "2", incident_untrusted_episode: null },
    ]);
    // Tenant B sees none of Tenant A's findings.
    expect(await findingsOf(TENANT_B, SALE_TAMPERED)).toEqual([]);
  });

  when("emits an outbox event on ran_ahead incidents and retroactively records early and possible_early findings", async () => {
    const before = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
      revalidateSalePricing(c, { tenantId: TENANT_A, storeId: STORE_A, saleId: SALE_RETRO }),
    );
    expect(before).toBe(0);

    await posPricing.reportIncidents(
      { tenantId: TENANT_A, storeId: STORE_A, deviceId: DEVICE_A },
      {
        incidents: [
          {
            kind: "rolled_back",
            untrustedEpisode: 2,
            byMs: 60_000,
            trustedFloor: new Date("2026-12-10T09:00:00Z"),
            from: new Date("2026-12-10T09:05:00Z"),
            // Before critical revision 2 (10:00Z) so tighter anchor bound suppresses possible_sold_before_correction.
            anchoredAt: new Date("2026-12-10T09:55:00Z"),
          },
        ],
      },
    );
    await posPricing.reportIncidents(
      { tenantId: TENANT_A, storeId: STORE_A, deviceId: DEVICE_A },
      {
        incidents: [
          {
            kind: "ran_ahead",
            untrustedEpisode: 1,
            byMs: 3_600_000,
            trustedFloor: new Date("2026-12-10T09:00:00Z"),
            from: new Date("2026-12-10T09:05:00Z"),
            anchoredAt: new Date("2026-12-10T10:00:00Z"),
          },
        ],
      },
    );

    const events = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (c) => {
      const r = await c.query<{ payload: { store_id: string; device_id: string; episodes: number[] } }>(
        `SELECT payload FROM outbox_events WHERE event_type = $1`,
        [OUTBOX_EVENT_TYPES.PRICING_CLOCK_INCIDENT_RECORDED],
      );
      return r.rows;
    });
    expect(events).toEqual([
      { payload: { store_id: STORE_A, device_id: DEVICE_A, episodes: [1] } },
    ]);

    const payload = events[0]!.payload;
    await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
      revalidateDeviceEpisodesOnIncidents(c, {
        tenantId: TENANT_A,
        storeId: payload.store_id,
        deviceId: payload.device_id,
        episodes: payload.episodes,
      }),
    );

    expect(await findingsOf(TENANT_A, SALE_RETRO)).toEqual([
      { sale_line_id: LINE_RETRO_EARLY, kind: "early_activation", critical_revision: null, incident_untrusted_episode: "1" },
      { sale_line_id: LINE_RETRO_POSSIBLE, kind: "possible_early_activation", critical_revision: null, incident_untrusted_episode: "1" },
    ]);
    expect(
      await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
        revalidateSalePricing(c, { tenantId: TENANT_A, storeId: STORE_A, saleId: SALE_ROLLED }),
      ),
    ).toBe(0);
    expect(await findingsOf(TENANT_A, SALE_ROLLED)).toEqual([]);
  });

  when("evaluates store_local critical revisions in the Store timezone instead of preview UTC", async () => {
    const inserted = await runWithTenantContext(env!.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (c) =>
      revalidateSalePricing(c, { tenantId: TENANT_A, storeId: STORE_LOCAL, saleId: SALE_LOCAL_CRIT }),
    );
    expect(inserted).toBe(0);
    expect(await findingsOf(TENANT_A, SALE_LOCAL_CRIT)).toEqual([]);
  });
});
