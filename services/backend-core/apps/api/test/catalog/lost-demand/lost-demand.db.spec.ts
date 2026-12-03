/**
 * RT-1695 — `LostDemandService` against real Postgres (Testcontainers, every migration including 0151, the
 * NOBYPASSRLS `app_test` pool, so the FORCE RLS policies decide). Seeds the T340 catalog isolation fixture (two
 * tenants x two stores, an active and a retired product each), one terminal and one operator per store.
 *
 * What this proves:
 *   - capture: a product, barcode and text event are written with the principal's tenant, store, terminal and
 *     operator; a retired product, another tenant's product and a product the store deactivated are 422
 *     `product_not_available`; a suspected-PII description is 422 `pii_suspected` and nothing is written;
 *   - durable dedup: the same `client_event_id` at the same store returns the recorded event (no second row), also
 *     with a different body (after the replay TTL); the same id at another store is a separate event;
 *   - the daily cap: the 500th event is accepted, the 501st is 429 `daily_cap_reached`, another day and another
 *     store are unaffected, and a durable replay is still answered when the day is full;
 *   - RLS: as the app role, tenant B never reads tenant A's events, a store pin reads only that store, an empty
 *     store GUC reads nothing, an insert for a store other than the pinned one is refused (42501), and no event can
 *     be updated or deleted;
 *   - summary: totals and groups per `group_by`, `truncated`, scope by role (owner tenant-wide, a `specific` member,
 *     store_manager narrowed to the active store), and the non-disclosing 404 for a `store_id` outside the scope or
 *     of another tenant.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { HttpException } from "@nestjs/common";
import type { PoolClient } from "pg";

import { LostDemandSummaryQuerySchema, CaptureLostDemandSchema } from "../../../src/catalog/lost-demand/lost-demand.dto";
import {
  LOST_DEMAND_DAILY_CAP,
  LostDemandService,
  type CapturePrincipal,
} from "../../../src/catalog/lost-demand/lost-demand.service";
import { MembershipRepository, type ResolvedContext } from "../../../src/context";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../_helpers/postgres-container";
import {
  PRODUCT_A_ACTIVE,
  PRODUCT_A_RETIRED,
  PRODUCT_B_ACTIVE,
  seedCatalogIsolationFixture,
  STORE_A_X,
  STORE_A_Y,
  STORE_B_X,
  TENANT_A,
  TENANT_B,
} from "../__support__/isolation-harness";

const id = (tag: string): string => `0a000000-0000-7000-8000-${tag.padStart(12, "0")}`;
const DEVICE_A_X = id("1695d1");
const DEVICE_A_Y = id("1695d2");
const DEVICE_B_X = id("1695d3");
const OPERATOR_A = id("1695a1");
const OPERATOR_B = id("1695a2");

const PRINCIPAL_A_X: CapturePrincipal = { tenantId: TENANT_A, storeId: STORE_A_X, terminalId: DEVICE_A_X, operatorId: OPERATOR_A };
const PRINCIPAL_A_Y: CapturePrincipal = { tenantId: TENANT_A, storeId: STORE_A_Y, terminalId: DEVICE_A_Y, operatorId: OPERATOR_A };
const PRINCIPAL_B_X: CapturePrincipal = { tenantId: TENANT_B, storeId: STORE_B_X, terminalId: DEVICE_B_X, operatorId: OPERATOR_B };

let env: PgTestEnv | null = null;
let dockerSkipped = false;
let seq = 0;

function eventId(): string {
  seq += 1;
  return `01930000-0000-7000-8000-${String(seq).padStart(12, "0")}`;
}

function body(patch: Record<string, unknown> = {}) {
  return CaptureLostDemandSchema.parse({
    client_event_id: eventId(),
    reason: "not_carried",
    item_kind: "barcode",
    barcode: "6221234567890",
    business_day: "2026-12-03",
    captured_at: "2026-12-03T10:00:00+02:00",
    ...patch,
  });
}

/** A service whose role lookup answers `role` for every caller (the membership tables are not under test here). */
function service(role: string | null = "owner"): LostDemandService {
  // The role is stubbed; the store lookup is the real one (it reads through the caller's tenant client).
  const memberships = {
    findRoleCodeForUserInTenant: async () => role,
    findStoreSummary: MembershipRepository.prototype.findStoreSummary,
  } as unknown as MembershipRepository;
  return new LostDemandService(env!.app, memberships);
}

function ctx(patch: Partial<ResolvedContext> = {}): ResolvedContext {
  return {
    userId: OPERATOR_A,
    tenantId: TENANT_A,
    storeId: null,
    isPlatformAdmin: false,
    source: "session",
    storeAccess: { kind: "all" },
    ...patch,
  };
}

async function errorOf(work: Promise<unknown>): Promise<{ status: number; code: string }> {
  const err = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof HttpException)) throw new Error(`expected an HttpException, got ${String(err)}`);
  return { status: err.getStatus(), code: (err.getResponse() as { code: string }).code };
}

async function countAll(): Promise<number> {
  const r = await env!.admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM lost_demand_events`);
  return r.rows[0]!.n;
}

/** Run `work` as the app role with the tenant and store GUCs set; always rolled back. */
async function asApp<T>(tenant: string, store: string, work: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await env!.app.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_tenant', $1, true)", [tenant]);
    await client.query("SELECT set_config('app.current_store', $1, true)", [store]);
    return await work(client);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      dockerSkipped = true;
      // eslint-disable-next-line no-console
      console.warn(`\n[RT-1695 lost demand] Docker NOT AVAILABLE: ${msg}\n`);
      return;
    }
    throw new Error(`Container start failed: ${msg}`);
  }
  await seedCatalogIsolationFixture(env);
  await env.admin.query(
    `INSERT INTO users (id, email) VALUES ($1, 'rt1695-op-a@example.test'), ($2, 'rt1695-op-b@example.test')`,
    [OPERATOR_A, OPERATOR_B],
  );
  await env.admin.query(
    `INSERT INTO devices (id, tenant_id, store_id, label, token_hash) VALUES
       ($1, $4, $5, 'rt1695-ax', decode(md5('rt1695-ax'), 'hex')),
       ($2, $4, $6, 'rt1695-ay', decode(md5('rt1695-ay'), 'hex')),
       ($3, $7, $8, 'rt1695-bx', decode(md5('rt1695-bx'), 'hex'))`,
    [DEVICE_A_X, DEVICE_A_Y, DEVICE_B_X, TENANT_A, STORE_A_X, STORE_A_Y, TENANT_B, STORE_B_X],
  );
}, 240_000);

afterAll(async () => {
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  if (env && !dockerSkipped) await env.admin.query(`DELETE FROM lost_demand_events`);
});

function skip(): boolean {
  if (dockerSkipped) {
    // eslint-disable-next-line no-console
    console.warn("[RT-1695 lost demand] skipping — Docker unavailable");
    return true;
  }
  return false;
}

describe("capture", () => {
  it("writes a product, a barcode and a text event with the principal's ids, and answers created", async () => {
    if (skip()) return;
    const svc = service();
    const product = await svc.capture(PRINCIPAL_A_X, body({ reason: "out_of_stock", item_kind: "product", barcode: undefined, product_id: PRODUCT_A_ACTIVE }));
    const barcode = await svc.capture(PRINCIPAL_A_X, body());
    const text = await svc.capture(PRINCIPAL_A_X, body({ item_kind: "text", barcode: undefined, description: "  blue   umbrella " }));
    expect([product.kind, barcode.kind, text.kind]).toEqual(["created", "created", "created"]);
    expect(product.event).toMatchObject({ store_id: STORE_A_X, reason: "out_of_stock", item_kind: "product", product_id: PRODUCT_A_ACTIVE });
    const rows = await env!.admin.query(
      `SELECT tenant_id, store_id, terminal_id, operator_id, description FROM lost_demand_events ORDER BY received_at, id`,
    );
    for (const row of rows.rows) {
      expect(row).toMatchObject({ tenant_id: TENANT_A, store_id: STORE_A_X, terminal_id: DEVICE_A_X, operator_id: OPERATOR_A });
    }
    expect(rows.rows.map((r: { description: string | null }) => r.description)).toContain("blue umbrella");
  });

  it.each([
    ["a retired product", PRODUCT_A_RETIRED],
    ["another tenant's product", PRODUCT_B_ACTIVE],
  ])("refuses %s with 422 product_not_available and writes nothing", async (_label, productId) => {
    if (skip()) return;
    const err = await errorOf(
      service().capture(PRINCIPAL_A_X, body({ item_kind: "product", barcode: undefined, product_id: productId })),
    );
    expect(err).toEqual({ status: 422, code: "product_not_available" });
    expect(await countAll()).toBe(0);
  });

  it("refuses a product the store deactivated by its Store Override", async () => {
    if (skip()) return;
    await env!.admin.query(`UPDATE store_product_overrides SET is_active = false WHERE store_id = $1 AND product_id = $2`, [
      STORE_A_Y,
      PRODUCT_A_ACTIVE,
    ]);
    try {
      const err = await errorOf(
        service().capture(PRINCIPAL_A_Y, body({ item_kind: "product", barcode: undefined, product_id: PRODUCT_A_ACTIVE })),
      );
      expect(err).toEqual({ status: 422, code: "product_not_available" });
      const ok = await service().capture(PRINCIPAL_A_X, body({ item_kind: "product", barcode: undefined, product_id: PRODUCT_A_ACTIVE }));
      expect(ok.kind).toBe("created");
    } finally {
      await env!.admin.query(`UPDATE store_product_overrides SET is_active = true WHERE store_id = $1 AND product_id = $2`, [
        STORE_A_Y,
        PRODUCT_A_ACTIVE,
      ]);
    }
  });

  it("refuses a suspected-PII description with 422 pii_suspected and writes nothing", async () => {
    if (skip()) return;
    const err = await errorOf(
      service().capture(PRINCIPAL_A_X, body({ item_kind: "text", barcode: undefined, description: "for Mr Smith 01012345678" })),
    );
    expect(err).toEqual({ status: 422, code: "pii_suspected" });
    expect(await countAll()).toBe(0);
  });
});

describe("durable dedup on (tenant, store, client_event_id)", () => {
  it("returns the recorded event for the same id, even with another body, and writes one row", async () => {
    if (skip()) return;
    const first = body();
    const created = await service().capture(PRINCIPAL_A_X, first);
    const again = await service().capture(PRINCIPAL_A_X, first);
    const changed = await service().capture(PRINCIPAL_A_X, { ...first, reason: "out_of_stock", quantity_requested: 9 });
    expect(again).toEqual({ kind: "recorded", event: created.event });
    expect(changed).toEqual({ kind: "recorded", event: created.event });
    expect(await countAll()).toBe(1);
  });

  it("the same id at another store is a separate event", async () => {
    if (skip()) return;
    const first = body();
    await service().capture(PRINCIPAL_A_X, first);
    const other = await service().capture(PRINCIPAL_A_Y, first);
    expect(other.kind).toBe("created");
    expect(await countAll()).toBe(2);
  });
});

describe("daily cap", () => {
  it(`accepts ${LOST_DEMAND_DAILY_CAP} events per store per business day, then 429 daily_cap_reached`, async () => {
    if (skip()) return;
    await env!.admin.query(
      `INSERT INTO lost_demand_events
         (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind, barcode,
          business_day, captured_at)
       SELECT gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, 'not_carried', 'barcode', 'b' || g,
              DATE '2026-12-03', now()
         FROM generate_series(1, $5::int) AS g`,
      [TENANT_A, STORE_A_X, DEVICE_A_X, OPERATOR_A, LOST_DEMAND_DAILY_CAP - 1],
    );
    const last = body();
    expect((await service().capture(PRINCIPAL_A_X, last)).kind).toBe("created");
    expect(await errorOf(service().capture(PRINCIPAL_A_X, body()))).toEqual({ status: 429, code: "daily_cap_reached" });
    // A durable replay is still answered on a full day.
    expect((await service().capture(PRINCIPAL_A_X, last)).kind).toBe("recorded");
    // Another day and another store are not counted against it.
    expect((await service().capture(PRINCIPAL_A_X, body({ business_day: "2026-12-04" }))).kind).toBe("created");
    expect((await service().capture(PRINCIPAL_A_Y, body())).kind).toBe("created");
  });
});

describe("FORCE RLS as the app role", () => {
  beforeEach(async () => {
    if (dockerSkipped) return;
    await service().capture(PRINCIPAL_A_X, body());
    await service().capture(PRINCIPAL_A_Y, body());
    await service().capture(PRINCIPAL_B_X, body());
  });

  it("a tenant reads only its own events; a store pin reads only that store; '' reads nothing", async () => {
    if (skip()) return;
    const stores = (tenant: string, store: string) =>
      asApp(tenant, store, async (c) =>
        (await c.query<{ store_id: string }>(`SELECT store_id FROM lost_demand_events ORDER BY store_id`)).rows.map((r) => r.store_id),
      );
    expect(await stores(TENANT_A, "*")).toEqual([STORE_A_X, STORE_A_Y].sort());
    expect(await stores(TENANT_B, "*")).toEqual([STORE_B_X]);
    expect(await stores(TENANT_A, STORE_A_Y)).toEqual([STORE_A_Y]);
    expect(await stores(TENANT_A, STORE_B_X)).toEqual([]);
    expect(await stores(TENANT_A, "")).toEqual([]);
    expect(await stores("", "*")).toEqual([]);
  });

  it("an insert is allowed only for the pinned store of the own tenant (42501 otherwise)", async () => {
    if (skip()) return;
    const insert = (tenant: string, store: string, rowTenant: string, rowStore: string, device: string, op: string) =>
      asApp(tenant, store, (c) =>
        c.query(
          `INSERT INTO lost_demand_events
             (id, tenant_id, store_id, client_event_id, terminal_id, operator_id, reason, item_kind, barcode, business_day, captured_at)
           VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, 'not_carried', 'barcode', 'x', DATE '2026-12-03', now())`,
          [rowTenant, rowStore, device, op],
        ),
      );
    await expect(insert(TENANT_A, STORE_A_X, TENANT_A, STORE_A_X, DEVICE_A_X, OPERATOR_A)).resolves.toMatchObject({ rowCount: 1 });
    await expect(insert(TENANT_A, STORE_A_X, TENANT_A, STORE_A_Y, DEVICE_A_Y, OPERATOR_A)).rejects.toMatchObject({ code: "42501" });
    await expect(insert(TENANT_A, "*", TENANT_A, STORE_A_X, DEVICE_A_X, OPERATOR_A)).rejects.toMatchObject({ code: "42501" });
    await expect(insert(TENANT_A, STORE_B_X, TENANT_B, STORE_B_X, DEVICE_B_X, OPERATOR_B)).rejects.toMatchObject({ code: "42501" });
  });

  it("no event can be updated or deleted by the app role", async () => {
    if (skip()) return;
    const upd = await asApp(TENANT_A, "*", (c) => c.query(`UPDATE lost_demand_events SET quantity_requested = 2`));
    const del = await asApp(TENANT_A, "*", (c) => c.query(`DELETE FROM lost_demand_events`));
    expect([upd.rowCount, del.rowCount]).toEqual([0, 0]);
    expect(await countAll()).toBe(3);
  });
});

describe("summary", () => {
  const q = (patch: Record<string, unknown> = {}) =>
    LostDemandSummaryQuerySchema.parse({ from: "2026-12-01", to: "2026-12-31", ...patch });

  beforeEach(async () => {
    if (dockerSkipped) return;
    const svc = service();
    const product = { item_kind: "product", barcode: undefined, product_id: PRODUCT_A_ACTIVE, reason: "out_of_stock" };
    await svc.capture(PRINCIPAL_A_X, body({ ...product, quantity_requested: 3 }));
    await svc.capture(PRINCIPAL_A_X, body({ ...product, business_day: "2026-12-04" }));
    await svc.capture(PRINCIPAL_A_Y, body({ ...product, quantity_requested: 2 }));
    await svc.capture(PRINCIPAL_A_X, body({ item_kind: "text", barcode: undefined, description: "Blue Umbrella" }));
    await svc.capture(PRINCIPAL_A_Y, body({ item_kind: "text", barcode: undefined, description: "blue umbrella" }));
    await svc.capture(PRINCIPAL_A_X, body({ business_day: "2026-11-30" }));
    await svc.capture(PRINCIPAL_B_X, body());
  });

  it("an owner reads every store of the tenant, grouped by item, and nothing of another tenant", async () => {
    if (skip()) return;
    const s = await service("owner").summary({ tenantId: TENANT_A, context: ctx(), query: q() });
    expect(s.totals).toEqual({ events: 5, quantity: 8 });
    expect(s.scope.storeCount).toBe(2);
    expect(s.completeness).toBe("received_only");
    expect(s.rows).toEqual([
      { key: { productId: PRODUCT_A_ACTIVE }, events: 3, quantity: 6, firstSeenDay: "2026-12-03", lastSeenDay: "2026-12-04" },
      { key: { descriptionNormalized: "blue umbrella" }, events: 2, quantity: 2, firstSeenDay: "2026-12-03", lastSeenDay: "2026-12-03" },
    ]);
    expect(s.truncated).toBe(false);
  });

  it("groups by store, reason and day; filters by reason; cuts at limit with truncated", async () => {
    if (skip()) return;
    const svc = service("owner");
    const byStore = await svc.summary({ tenantId: TENANT_A, context: ctx(), query: q({ group_by: "store" }) });
    expect(byStore.rows.map((r) => [r.key, r.events])).toEqual([
      [{ storeId: STORE_A_X }, 3],
      [{ storeId: STORE_A_Y }, 2],
    ]);
    const byDay = await svc.summary({ tenantId: TENANT_A, context: ctx(), query: q({ group_by: "day", reason: "out_of_stock" }) });
    expect(byDay.rows.map((r) => r.key)).toEqual([{ day: "2026-12-03" }, { day: "2026-12-04" }]);
    expect(byDay.totals).toEqual({ events: 3, quantity: 6 });
    const byReason = await svc.summary({ tenantId: TENANT_A, context: ctx(), query: q({ group_by: "reason", limit: "1" }) });
    expect(byReason.rows).toEqual([
      { key: { reason: "out_of_stock" }, events: 3, quantity: 6, firstSeenDay: "2026-12-03", lastSeenDay: "2026-12-04" },
    ]);
    expect(byReason.truncated).toBe(true);
  });

  it("a store_manager is narrowed to the active store; a specific member to the granted stores", async () => {
    if (skip()) return;
    const manager = await service("store_manager").summary({
      tenantId: TENANT_A,
      context: ctx({ storeId: STORE_A_Y, storeAccess: { kind: "specific", storeIds: [STORE_A_X, STORE_A_Y] } }),
      query: q({ group_by: "store" }),
    });
    expect(manager.rows.map((r) => r.key)).toEqual([{ storeId: STORE_A_Y }]);
    expect(manager.scope.storeCount).toBe(1);
    const specific = await service("tenant_admin").summary({
      tenantId: TENANT_A,
      context: ctx({ storeAccess: { kind: "specific", storeIds: [STORE_A_X] } }),
      query: q({ group_by: "store" }),
    });
    expect(specific.rows.map((r) => r.key)).toEqual([{ storeId: STORE_A_X }]);
  });

  it("a store_id inside the scope narrows the read", async () => {
    if (skip()) return;
    const s = await service("owner").summary({ tenantId: TENANT_A, context: ctx(), query: q({ store_id: STORE_A_Y }) });
    expect(s.scope.storeCount).toBe(1);
    expect(s.totals).toEqual({ events: 2, quantity: 3 });
  });

  it.each([
    ["another tenant's store, for a tenant-wide owner", "owner", { kind: "all" }, STORE_B_X],
    ["a store not granted to a specific member", "tenant_admin", { kind: "specific", storeIds: [STORE_A_X] }, STORE_A_Y],
    ["a store that does not exist", "owner", { kind: "all" }, id("1695ff")],
  ] as const)("a store_id outside the scope is the non-disclosing 404: %s", async (_label, role, storeAccess, storeId) => {
    if (skip()) return;
    const err = await errorOf(
      service(role).summary({ tenantId: TENANT_A, context: ctx({ storeAccess }), query: q({ store_id: storeId }) }),
    );
    expect(err).toEqual({ status: 404, code: "not_found" });
  });

  it("a member with no store reads nothing", async () => {
    if (skip()) return;
    const s = await service("tenant_admin").summary({
      tenantId: TENANT_A,
      context: ctx({ storeAccess: { kind: "specific", storeIds: [] } }),
      query: q(),
    });
    expect(s.totals).toEqual({ events: 0, quantity: 0 });
    expect(s.scope.storeCount).toBe(0);
    expect(s.rows).toEqual([]);
  });
});
