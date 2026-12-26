/**
 * RT-451 S6: the posting feed emits the frozen `trackingMode` /
 * `erpnextBatchRef` and holds G7-9 row-3 intents (posting-feed.yaml
 * 1.10.0-draft; sales.yaml G7-9; migration 0095).
 *
 * The seeded pending sale_post (tenant A, sale A-X) has two lines: an
 * untracked product's line and a batch product's line sold from identity
 * I_A. Each case freezes a resolution version shaped as the worker writes it,
 * points the intent at it, and pulls through the real `ErpnextPostingService`
 * as the app role (RLS). Proved:
 *   - tracked selling NOT in effect (deploy gate or tenant switch off): an
 *     intent with a tracked line is held; an untracked intent is offered with
 *     no tracking fields at all (byte-identical to the feed before S6);
 *   - tracked selling in effect: a tracked line emits `trackingMode: batch`
 *     and its frozen Batch; an untracked line emits `none` / null. The pulled
 *     work item validates against the contract's `PostingWorkItem`;
 *   - a held line (`edge_map_missing` or `expired`) is never offered, even in
 *     effect;
 *   - a batch line with no identity (captured while tracked selling was off)
 *     and a version frozen before 0095 emit no tracking fields;
 *   - a line capture classified as tracked whose version froze no tracking
 *     (written before 0095, or by a backfill) is held, never offered without
 *     its Batch;
 *   - through the real operator re-resolution: re-resolving without an
 *     edge-map row is refused as unchanged; after the edge map is repaired it
 *     releases an `edge_map_missing` hold; an `expired` lot stays held until
 *     the OWNER re-resolves after the date is corrected in Retail Tower and in
 *     ERPNext (RTV-118), which is refused with the reason otherwise;
 *   - switching tracked selling on re-heads the held tracked intents, so a
 *     Connector whose cursor moved past them is offered them again;
 *   - the projection refuses to build a held tracked line
 *     (`TrackedLineNotPostableError`) rather than offer it without its Batch.
 *
 * Docker policy mirrors posting-feed.spec: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { resolve } from "node:path";

import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { runWithTenantContext } from "@data-pulse-2/db";

import {
  applyAllUpAndCreateAppRole,
  startPgEnv,
  stopPgEnv,
  type PgTestEnv,
} from "../../../_helpers/postgres-container";
import { ErpnextPostingService } from "../../../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import {
  TrackedLineNotPostableError,
  buildWorkItem,
  type PostingWorkItem,
  type WorkItemLine,
} from "../../../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import {
  ErpnextPostingReResolutionService,
  ReResolveConflictError,
} from "../../../../src/erp-sync/erpnext-reconciliation/posting-re-resolution.service";
import { ErpnextReconciliationService } from "../../../../src/erp-sync/erpnext-reconciliation/erpnext-reconciliation.service";
import { MembershipRepository } from "../../../../src/context/membership.repository";
import type { ResolvedContext } from "../../../../src/context/types";
import { TrackedSellingPreconditions } from "../../../../src/inventory/tracked-selling/tracked-selling-preconditions";
import { TrackedSellingSettingService } from "../../../../src/inventory/tracked-selling/tracked-selling-setting.service";
import { loadOpenApiContracts } from "../../../../src/openapi/loader";
import { ACTOR_A, STORE_A_X } from "../../__support__/isolation-harness";
import { SALE_A_X } from "../../sales/__support__/seed-sales";
import {
  POSTING_STATUS_FIXTURE_IDS,
  POST_A_PENDING,
  seedPostingStatusFixture,
} from "../__support__/seed-posting-status";

import { describePostingGuardCompared } from "../../../_helpers/posting-equivalence.assert";

const TENANT_A = POSTING_STATUS_FIXTURE_IDS.tenantA;
const P_NONE = "01960000-0000-7000-8000-0000000b5001";
const P_BATCH = "01960000-0000-7000-8000-0000000b5002";
const I_A = "01960000-0000-7000-8000-0000000b5011";
const GATE = "POS_TRACKED_SELLING_ENABLED";

let env: PgTestEnv | null = null;
let skip = false;
let untrackedLine = "";
let trackedLine = "";
let itemMapNone = "";
let itemMapBatch = "";
let warehouseMap = "";
let validateWorkItem: ((v: unknown) => boolean) & { errors?: unknown } = Object.assign(() => false, {});

function pg(): PgTestEnv {
  if (!env) throw new Error("Docker unavailable");
  return env;
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
    await seedPostingStatusFixture(env);
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      skip = true;
      // eslint-disable-next-line no-console
      console.warn(`[posting-feed-tracking.spec] Docker unavailable: ${String(err)}`);
      return;
    }
    throw err;
  }
  const a = env.admin;
  // The audited services (re-resolution, the switch) record ACTOR_A as the actor.
  await a.query(`INSERT INTO users (id, email) VALUES ($1, 's6-actor@fixture.invalid') ON CONFLICT (id) DO NOTHING`, [
    ACTOR_A,
  ]);
  await a.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by, tracking_mode)
     VALUES ($1, $3, 'S6 untracked', 'standard', $4, $4, 'none'), ($2, $3, 'S6 batch', 'standard', $4, $4, 'batch')`,
    [P_NONE, P_BATCH, TENANT_A, ACTOR_A],
  );
  const lines = await a.query<{ id: string }>(`SELECT id FROM sale_lines WHERE sale_id = $1 ORDER BY id`, [SALE_A_X]);
  untrackedLine = lines.rows[0]!.id;
  trackedLine = lines.rows[1]!.id;
  await a.query(
    `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code, expiry_date)
     VALUES ($1, $2, $3, 'batch', 'S6-LOT-A', '2026-12-31')`,
    [I_A, TENANT_A, P_BATCH],
  );
  await a.query(`UPDATE sale_lines SET tenant_product_ref = $1 WHERE id = $2`, [P_NONE, untrackedLine]);
  await a.query(
    `UPDATE sale_lines SET tenant_product_ref = $1, tracking_identity_id = $2, tracking_code = 'S6-LOT-A',
            tracking_selection = 'scanned', tracking_class = 'flagged'
      WHERE id = $3`,
    [P_BATCH, I_A, trackedLine],
  );
  await a.query(`UPDATE sales SET tracking_status = 'tracked' WHERE id = $1`, [SALE_A_X]);
  const maps = await a.query<{ id: string; tenant_product_id: string }>(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state,
                                   suggestion_source, confirmed_by, confirmed_at)
     VALUES (gen_random_uuid(), $1, $2, 'ITEM-NONE', 'confirmed', 'manual', $4, now()),
            (gen_random_uuid(), $1, $3, 'ITEM-BATCH', 'confirmed', 'manual', $4, now())
     RETURNING id, tenant_product_id`,
    [TENANT_A, P_NONE, P_BATCH, ACTOR_A],
  );
  itemMapNone = maps.rows.find((m) => m.tenant_product_id === P_NONE)!.id;
  itemMapBatch = maps.rows.find((m) => m.tenant_product_id === P_BATCH)!.id;
  const wh = await a.query<{ id: string }>(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref, set_by, version)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'WH-S6', $3, 1) RETURNING id`,
    [TENANT_A, STORE_A_X, ACTOR_A],
  );
  warehouseMap = wh.rows[0]!.id;

  const contract = loadOpenApiContracts({
    dir: resolve(__dirname, "..", "..", "..", "..", "..", "..", "packages", "contracts", "openapi", "erpnext-connector"),
  }).find((c) => c.id === "posting-feed");
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...(contract!.document as object), $id: "posting-feed" });
  validateWorkItem = ajv.compile({ $ref: "posting-feed#/components/schemas/PostingWorkItem" });
}, 240_000);

afterAll(async () => {
  delete process.env[GATE];
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(() => {
  delete process.env[GATE];
});

/** Tracking columns of one frozen line; undefined columns stay NULL (a version written before 0095). */
interface LineTracking {
  readonly mode?: string;
  readonly identity?: string;
  readonly batch?: string;
  readonly hold?: string;
}

let version = 1;

/** Freeze resolution v(n+1) with `untracked` / `tracked` tracking and point the intent at it. */
async function freeze(untracked: LineTracking, tracked: LineTracking): Promise<void> {
  version += 1;
  const a = pg().admin;
  for (const [line, map, item, t] of [
    [untrackedLine, itemMapNone, "ITEM-NONE", untracked],
    [trackedLine, itemMapBatch, "ITEM-BATCH", tracked],
  ] as const) {
    await a.query(
      `INSERT INTO erpnext_posting_resolution
         (tenant_id, intent_id, resolution_version, sale_line_id, erpnext_item_ref, item_map_id,
          warehouse_ref, warehouse_map_id, resolved_by,
          tracking_mode, tracking_identity_id, erpnext_batch_ref, erp_hold_cause)
       VALUES ($1, $2, $3, $4, $5, $6, 'WH-S6', $7, 'system', $8, $9, $10, $11)`,
      [TENANT_A, POST_A_PENDING, version, line, item, map, warehouseMap,
       t.mode ?? null, t.identity ?? null, t.batch ?? null, t.hold ?? null],
    );
  }
  await a.query(
    `UPDATE erpnext_posting_status SET current_resolution_version = $2, sequence = DEFAULT WHERE id = $1`,
    [POST_A_PENDING, version],
  );
}

/** Tracked selling in effect for tenant A: the deploy gate AND the tenant switch. */
async function trackedSelling(gate: boolean, tenant: boolean): Promise<void> {
  if (gate) process.env[GATE] = "true";
  else delete process.env[GATE];
  await pg().admin.query(
    `INSERT INTO tenant_inventory_settings (tenant_id, updated_by, tracked_selling_enabled,
                                            tracked_selling_changed_at, tracked_selling_changed_by)
     VALUES ($1, $2, $3, now(), $2)
     ON CONFLICT (tenant_id) DO UPDATE
       SET tracked_selling_enabled = $3, tracked_selling_changed_at = now(), tracked_selling_changed_by = $2`,
    [TENANT_A, ACTOR_A, tenant],
  );
}

/** The pending sale_post's work item as the feed offers it, or null when it is held. */
async function offered(): Promise<PostingWorkItem | null> {
  const page = await new ErpnextPostingService(pg().app).pullPostings({ tenantId: TENANT_A, since: null, limit: 100 });
  return page.items.find((i) => i.workItemRef === POST_A_PENDING) ?? null;
}

function line(item: PostingWorkItem, ref: string): WorkItemLine {
  return item.sale.lines.find((l) => l.lineRef === ref)!;
}

const NONE: LineTracking = { mode: "none" };
const TRACKED: LineTracking = { mode: "batch", identity: I_A, batch: "BATCH-S6-A" };

describe("RT-451 S6: tracked selling not in effect", () => {
  it.each([
    ["the deploy gate is off", false, true],
    ["the tenant switch is off", true, false],
  ])("holds an intent with a tracked line when %s", async (_label, gate, tenant) => {
    if (skip) return;
    await trackedSelling(gate, tenant);
    await freeze(NONE, TRACKED);
    expect(await offered()).toBeNull();
  });

  it("offers an untracked intent with no tracking field at all (the wire before S6)", async () => {
    if (skip) return;
    await trackedSelling(false, false);
    await freeze(NONE, { mode: "batch" });
    const item = await offered();
    expect(item).not.toBeNull();
    for (const l of item!.sale.lines) {
      expect(Object.keys(l)).not.toContain("trackingMode");
      expect(Object.keys(l)).not.toContain("erpnextBatchRef");
    }
  });
});

describe("RT-451 S6: tracked selling in effect", () => {
  it("a tracked line emits batch and its frozen Batch; an untracked line emits none and null; the item matches the contract", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await freeze(NONE, TRACKED);
    const item = await offered();
    expect(item).not.toBeNull();
    expect(line(item!, trackedLine)).toMatchObject({
      erpnextItemRef: { doctype: "Item", name: "ITEM-BATCH" },
      trackingMode: "batch",
      erpnextBatchRef: { doctype: "Batch", name: "BATCH-S6-A" },
    });
    expect(line(item!, untrackedLine)).toMatchObject({ trackingMode: "none", erpnextBatchRef: null });
    const valid = validateWorkItem(JSON.parse(JSON.stringify(item)));
    expect(validateWorkItem.errors ?? null).toBeNull();
    expect(valid).toBe(true);
  });

  it.each<[string, LineTracking]>([
    ["edge_map_missing", { mode: "batch", identity: I_A, hold: "edge_map_missing" }],
    ["expired (with its Batch)", { mode: "batch", identity: I_A, batch: "BATCH-S6-A", hold: "expired" }],
  ])("never offers an intent held as %s", async (_label, held) => {
    if (skip) return;
    await trackedSelling(true, true);
    await freeze(NONE, held);
    expect(await offered()).toBeNull();
  });

  it("a batch line with no identity (switched off at capture) emits no tracking field", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await freeze(NONE, { mode: "batch" });
    const item = await offered();
    expect(item).not.toBeNull();
    expect(Object.keys(line(item!, trackedLine))).not.toContain("trackingMode");
    expect(Object.keys(line(item!, trackedLine))).not.toContain("erpnextBatchRef");
    expect(line(item!, untrackedLine)).toMatchObject({ trackingMode: "none", erpnextBatchRef: null });
  });

  it("a version frozen before 0095 emits no tracking field on lines capture never classified", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await pg().admin.query(`UPDATE sale_lines SET tracking_class = NULL WHERE id = $1`, [trackedLine]);
    try {
      await freeze({}, {});
      const item = await offered();
      expect(item).not.toBeNull();
      for (const l of item!.sale.lines) expect(Object.keys(l)).not.toContain("trackingMode");
    } finally {
      await pg().admin.query(`UPDATE sale_lines SET tracking_class = 'flagged' WHERE id = $1`, [trackedLine]);
    }
  });

  it.each([
    ["in effect", true],
    ["not in effect", false],
  ])("holds a classified tracked line whose version froze no tracking (%s)", async (_label, on) => {
    if (skip) return;
    await trackedSelling(on, on);
    await freeze({}, {});
    expect(await offered()).toBeNull();
  });

  it("the projection refuses to build a held tracked line (never offered without its Batch)", async () => {
    if (skip) return;
    await freeze(NONE, { mode: "batch", identity: I_A, hold: "edge_map_missing" });
    const build = runWithTenantContext(pg().app, { tenantId: TENANT_A, isPlatformAdmin: false }, async (client) => {
      const row = await client.query<{ sequence: string; payload_hash: string }>(
        `SELECT sequence::text AS sequence, payload_hash FROM erpnext_posting_status WHERE id = $1`,
        [POST_A_PENDING],
      );
      return buildWorkItem(
        client,
        {
          id: POST_A_PENDING,
          kind: "sale_post",
          saleId: SALE_A_X,
          sourceRefId: SALE_A_X,
          sourceSystem: "pos",
          externalId: "sale-A-X",
          payloadHash: row.rows[0]!.payload_hash,
          sequence: row.rows[0]!.sequence,
          currentResolutionVersion: version,
        },
        true,
      );
    });
    await expect(build).rejects.toBeInstanceOf(TrackedLineNotPostableError);
  });
});

describe("RT-451 S6: operator re-resolution of a held intent (the real endpoint service)", () => {
  function reResolve(): ReturnType<ErpnextPostingReResolutionService["reResolvePosting"]> {
    return new ErpnextPostingReResolutionService(pg().app, new MembershipRepository(pg().app)).reResolvePosting({
      tenantId: TENANT_A,
      context: {
        userId: ACTOR_A,
        tenantId: TENANT_A,
        storeId: null,
        isPlatformAdmin: false,
        source: "session",
        storeAccess: { kind: "all" },
      },
      actorUserId: ACTOR_A,
      workItemRef: POST_A_PENDING,
    });
  }

  /** The tracked line's Batch and hold in the intent's current version. */
  async function current(): Promise<{ batch: string | null; hold: string | null }> {
    const r = await pg().admin.query<{ erpnext_batch_ref: string | null; erp_hold_cause: string | null }>(
      `SELECT r.erpnext_batch_ref, r.erp_hold_cause
         FROM erpnext_posting_status s
         JOIN erpnext_posting_resolution r
           ON r.intent_id = s.id AND r.resolution_version = s.current_resolution_version
        WHERE s.id = $1 AND r.sale_line_id = $2`,
      [POST_A_PENDING, trackedLine],
    );
    return { batch: r.rows[0]!.erpnext_batch_ref, hold: r.rows[0]!.erp_hold_cause };
  }

  it("is refused as unchanged without an edge-map row, and releases the hold once the edge map is repaired", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await freeze(NONE, { mode: "batch", identity: I_A, hold: "edge_map_missing" });
    await expect(reResolve()).rejects.toBeInstanceOf(ReResolveConflictError);
    expect(await current()).toEqual({ batch: null, hold: "edge_map_missing" });
    expect(await offered()).toBeNull();

    await pg().admin.query(
      `INSERT INTO erpnext_tracking_map (tenant_id, tracking_identity_id, kind, erpnext_ref) VALUES ($1, $2, 'batch', 'BATCH-S6-A')`,
      [TENANT_A, I_A],
    );
    const recorded = await reResolve();
    version = recorded.resolutionVersion;
    expect(await current()).toEqual({ batch: "BATCH-S6-A", hold: null });
    const item = await offered();
    expect(item).not.toBeNull();
    expect(line(item!, trackedLine).erpnextBatchRef).toEqual({ doctype: "Batch", name: "BATCH-S6-A" });
  });

  it("keeps an expired lot held: a re-resolution never releases it (it goes to the owner, RT-50 B1)", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await pg().admin.query(
      `INSERT INTO sale_line_findings (tenant_id, store_id, sale_id, sale_line_id, tenant_product_ref,
                                       tracking_identity_id, kind, cause, business_date, occurred_at)
       SELECT s.tenant_id, s.store_id, s.id, $2, $3, $4, 'erp_intent_held', 'expired', s.business_date, s.occurred_at
         FROM sales s WHERE s.id = $1`,
      [SALE_A_X, trackedLine, P_BATCH, I_A],
    );
    version = (await reResolve()).resolutionVersion;
    expect(await current()).toEqual({ batch: "BATCH-S6-A", hold: "expired" });
    expect(await offered()).toBeNull();
    await expect(reResolve()).rejects.toBeInstanceOf(ReResolveConflictError);
    await pg().admin.query(`DELETE FROM sale_line_findings WHERE sale_line_id = $1`, [trackedLine]);
  });
});

describe("RT-451 S6: switching tracked selling on re-heads the held tracked intents", () => {
  const allMet = { unmet: () => Promise.resolve([]) } as unknown as TrackedSellingPreconditions;
  const setting = (): TrackedSellingSettingService =>
    new TrackedSellingSettingService(pg().app, new MembershipRepository(pg().app), allMet);

  it("a Connector whose cursor moved past a held intent is offered it after the switch-on", async () => {
    if (skip) return;
    await trackedSelling(true, false);
    await freeze(NONE, TRACKED);
    expect(await offered()).toBeNull();
    // The Connector's cursor has moved past every row of the tenant.
    const max = await pg().admin.query<{ s: string }>(
      `SELECT max(sequence)::text AS s FROM erpnext_posting_status WHERE tenant_id = $1`,
      [TENANT_A],
    );
    const since = BigInt(max.rows[0]!.s);
    const pull = () => new ErpnextPostingService(pg().app).pullPostings({ tenantId: TENANT_A, since, limit: 100 });
    expect((await pull()).items.map((i) => i.workItemRef)).not.toContain(POST_A_PENDING);

    await setting().setSetting({ tenantId: TENANT_A, userId: ACTOR_A, isPlatformAdmin: false, allStores: true }, true);
    const item = (await pull()).items.find((i) => i.workItemRef === POST_A_PENDING);
    expect(item).toBeDefined();
    expect(line(item!, trackedLine).erpnextBatchRef).toEqual({ doctype: "Batch", name: "BATCH-S6-A" });
  });
});

describe("RTV-118: the owner releases a sale held because its batch was expired", () => {
  const OWNER = "01960000-0000-7000-8000-0000000b5101";
  const ADMIN = "01960000-0000-7000-8000-0000000b5102";
  const context = (userId: string): ResolvedContext => ({
    userId,
    tenantId: TENANT_A,
    storeId: null,
    isPlatformAdmin: false,
    source: "session",
    storeAccess: { kind: "all" },
  });
  const release = (userId = OWNER) =>
    new ErpnextPostingReResolutionService(pg().app, new MembershipRepository(pg().app)).reResolvePosting({
      tenantId: TENANT_A,
      context: context(userId),
      actorUserId: userId,
      workItemRef: POST_A_PENDING,
    });
  const ops = () => new ErpnextReconciliationService(pg().app, new MembershipRepository(pg().app));
  const listed = async () =>
    (await ops().listExpiredHeldPostings({ tenantId: TENANT_A, context: context(ADMIN), cursor: null, limit: 50 })).items;

  /** The identity expires 2026-12-31; a later business date on the finding makes the sale one of an expired lot. */
  async function held(businessDate: string, erpDate: string | null | undefined): Promise<void> {
    const a = pg().admin;
    await a.query(`DELETE FROM sale_line_findings WHERE sale_line_id = $1`, [trackedLine]);
    await a.query(
      `INSERT INTO sale_line_findings (tenant_id, store_id, sale_id, sale_line_id, tenant_product_ref,
                                       tracking_identity_id, kind, cause, business_date, occurred_at)
       SELECT s.tenant_id, s.store_id, s.id, $2, $3, $4, 'erp_intent_held', 'expired', $5::date, s.occurred_at
         FROM sales s WHERE s.id = $1`,
      [SALE_A_X, trackedLine, P_BATCH, I_A, businessDate],
    );
    await a.query(
      `UPDATE erpnext_tracking_map
          SET erp_expiry_date = $2::date,
              erp_expiry_read_at = CASE WHEN $3 THEN now() END,
              erp_expiry_store_id = CASE WHEN $3 THEN $4::uuid END
        WHERE tracking_identity_id = $1`,
      [I_A, erpDate ?? null, erpDate !== undefined, STORE_A_X],
    );
    // The endpoint writes versions of its own: continue after them.
    version = (
      await a.query<{ v: number }>(
        `SELECT max(resolution_version) AS v FROM erpnext_posting_resolution WHERE intent_id = $1`,
        [POST_A_PENDING],
      )
    ).rows[0]!.v;
    await freeze(NONE, { mode: "batch", identity: I_A, batch: "BATCH-S6-A", hold: "expired" });
    await a.query(`UPDATE erpnext_posting_status SET status = 'pending', rejection_category = NULL WHERE id = $1`, [
      POST_A_PENDING,
    ]);
  }

  async function currentVersion(id: string): Promise<{ v: number; holds: (string | null)[] }> {
    const r = await pg().admin.query<{ v: number; erp_hold_cause: string | null }>(
      `SELECT s.current_resolution_version AS v, r.erp_hold_cause
         FROM erpnext_posting_status s
         JOIN erpnext_posting_resolution r ON r.intent_id = s.id AND r.resolution_version = s.current_resolution_version
        WHERE s.id = $1`,
      [id],
    );
    return { v: r.rows[0]!.v, holds: r.rows.map((x) => x.erp_hold_cause).filter((x) => x !== null) };
  }

  beforeAll(async () => {
    if (skip) return;
    const a = pg().admin;
    await a.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv118-owner@fixture.invalid'), ($2, 'rtv118-admin@fixture.invalid')`, [
      OWNER,
      ADMIN,
    ]);
    const role = async (code: string): Promise<string> => {
      await a.query(
        `INSERT INTO roles (id, tenant_id, code, name) VALUES (gen_random_uuid(), $1, $2, $2) ON CONFLICT DO NOTHING`,
        [TENANT_A, code],
      );
      return (await a.query<{ id: string }>(`SELECT id FROM roles WHERE tenant_id = $1 AND code = $2`, [TENANT_A, code]))
        .rows[0]!.id;
    };
    for (const [user, code] of [[OWNER, "owner"], [ADMIN, "tenant_admin"]] as const) {
      await a.query(
        `INSERT INTO memberships (id, tenant_id, user_id, role_id, store_access_kind)
         VALUES (gen_random_uuid(), $1, $2, $3, 'all')`,
        [TENANT_A, user, await role(code)],
      );
    }
    await a.query(
      `INSERT INTO erpnext_tracking_map (tenant_id, tracking_identity_id, kind, erpnext_ref)
       VALUES ($1, $2, 'batch', 'BATCH-S6-A') ON CONFLICT DO NOTHING`,
      [TENANT_A, I_A],
    );
  });

  afterAll(async () => {
    if (skip) return;
    await pg().admin.query(`DELETE FROM sale_line_findings WHERE sale_line_id = $1`, [trackedLine]);
    // The releases wrote versions of their own: the blocks below continue after them.
    version = (
      await pg().admin.query<{ v: number }>(
        `SELECT max(resolution_version) AS v FROM erpnext_posting_resolution WHERE intent_id = $1`,
        [POST_A_PENDING],
      )
    ).rows[0]!.v;
  });

  it.each([
    ["ERPNext's date was never read", "2026-12-24", undefined, "await_erpnext_date", "erpnext_batch_expiry_unknown"],
    ["ERPNext still has it expired", "2026-12-24", "2026-12-20", "correct_in_erpnext", "batch_expired_in_erpnext"],
    ["Retail Tower still has it expired", "2027-01-05", "2027-06-30", "correct_in_retail_tower", "batch_expired_in_retail_tower"],
  ] as const)("refuses with the reason and writes nothing when %s", async (_label, business, erp, nextStep, code) => {
    if (skip) return;
    await trackedSelling(true, true);
    await held(business, erp);
    const before = await currentVersion(POST_A_PENDING);
    await expect(release()).rejects.toMatchObject({ code });
    expect(await currentVersion(POST_A_PENDING)).toEqual(before);
    expect(await offered()).toBeNull();
    const [item] = await listed();
    expect(item).toMatchObject({ workItemRef: POST_A_PENDING, nextStep });
    expect(item!.lines).toEqual([
      expect.objectContaining({
        saleLineRef: trackedLine,
        batchCode: "S6-LOT-A",
        businessDate: business,
        expiryDate: "2026-12-31",
        erpnextExpiryDate: erp ?? null,
        erpnextExpiryKnown: erp !== undefined,
      }),
    ]);
  });

  it("is the owner's alone", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await held("2026-12-31", "2026-12-31");
    await expect(release(ADMIN)).rejects.toMatchObject({ code: "expired_release_owner_only" });
    expect((await listed())[0]).toMatchObject({ nextStep: "release" });
    expect(await offered()).toBeNull();
  });

  it("is refused while tracked selling is off", async () => {
    if (skip) return;
    await trackedSelling(true, false);
    await held("2026-12-24", "2027-12-20");
    await expect(release()).rejects.toMatchObject({ code: "tracked_selling_off" });
    expect((await currentVersion(POST_A_PENDING)).holds).toEqual(["expired"]);
  });

  it("releases once when two releases race, offers the sale with its Batch, and keeps the release on a repair", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await held("2026-12-24", "2027-12-20");
    const results = await Promise.allSettled([release(), release()]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await currentVersion(POST_A_PENDING)).holds).toEqual([]);
    expect(line((await offered())!, trackedLine).erpnextBatchRef).toEqual({ doctype: "Batch", name: "BATCH-S6-A" });
    expect(await listed()).toEqual([]);
    const audit = await pg().admin.query<{ metadata: Record<string, unknown> }>(
      `SELECT metadata FROM audit_events WHERE target_id = $1 AND actor_user_id = $2`,
      [POST_A_PENDING, OWNER],
    );
    expect(audit.rows.map((r) => r.metadata["released_expired_hold"])).toEqual([true]);

    await pg().admin.query(
      `UPDATE erpnext_posting_status SET status = 'permanently_rejected', rejection_category = 'closed_period' WHERE id = $1`,
      [POST_A_PENDING],
    );
    await ops().repairPosting({
      tenantId: TENANT_A,
      context: context(ADMIN),
      actorUserId: ADMIN,
      workItemRef: POST_A_PENDING,
    });
    expect((await currentVersion(POST_A_PENDING)).holds).toEqual([]);
    expect(await offered()).not.toBeNull();
  });

  it("is refused while another line's batch has no ERPNext Batch, so success always means offered", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await held("2026-12-24", "2027-12-20");
    const a = pg().admin;
    const other = "01960000-0000-7000-8000-0000000b5131";
    await a.query(
      `INSERT INTO tracking_identities (id, tenant_id, tenant_product_ref, kind, code, expiry_date)
       VALUES ($1, $2, $3, 'batch', 'S6-LOT-B', '2027-12-31')`,
      [other, TENANT_A, P_BATCH],
    );
    await a.query(
      `UPDATE sale_lines SET tenant_product_ref = $3, tracking_identity_id = $2, tracking_code = 'S6-LOT-B',
              tracking_selection = 'scanned', tracking_class = 'flagged'
        WHERE id = $1`,
      [untrackedLine, other, P_BATCH],
    );
    // As capture freezes it: each line its own batch, the second with no ERPNext Batch.
    await freeze(
      { mode: "batch", identity: other, hold: "edge_map_missing" },
      { mode: "batch", identity: I_A, batch: "BATCH-S6-A", hold: "expired" },
    );
    const before = await currentVersion(POST_A_PENDING);
    await expect(release()).rejects.toMatchObject({ code: "batch_not_linked_to_erpnext" });
    expect(await currentVersion(POST_A_PENDING)).toEqual(before);
    expect((await listed())[0]).toMatchObject({ workItemRef: POST_A_PENDING, nextStep: "await_batch_link" });
    await a.query(
      `UPDATE sale_lines SET tenant_product_ref = $2, tracking_identity_id = NULL, tracking_code = NULL,
              tracking_selection = NULL, tracking_class = NULL
        WHERE id = $1`,
      [untrackedLine, P_NONE],
    );
  });

  // Keeps the last word on sale A-X's reversal for the block below (which adds its own).
  it("releases the credit note made while the sale was held, after the sale", async () => {
    if (skip) return;
    await trackedSelling(true, true);
    await held("2026-12-24", "2027-12-20");
    const a = pg().admin;
    const voidId = "01960000-0000-7000-8000-0000000b5121";
    const noteId = "01960000-0000-7000-8000-0000000b5122";
    await a.query(
      `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
       SELECT $1, s.id, s.tenant_id, s.store_id, s.business_date, s.source_system, 'void-118', s.payload_hash, $2
         FROM sales s WHERE s.id = $3`,
      [voidId, ACTOR_A, SALE_A_X],
    );
    await a.query(
      `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system,
                                           external_id, payload_hash, status, current_resolution_version)
       SELECT $1, s.tenant_id, s.store_id, s.id, 'reversal', $2, s.source_system, 'void-118', s.payload_hash, 'pending', 1
         FROM sales s WHERE s.id = $3`,
      [noteId, voidId, SALE_A_X],
    );
    await a.query(
      `INSERT INTO erpnext_posting_resolution
         (tenant_id, intent_id, resolution_version, sale_line_id, erpnext_item_ref, item_map_id,
          warehouse_ref, warehouse_map_id, resolved_by, tracking_mode, tracking_identity_id,
          erpnext_batch_ref, erp_hold_cause)
       SELECT tenant_id, $2, 1, sale_line_id, erpnext_item_ref, item_map_id, warehouse_ref, warehouse_map_id,
              resolved_by, tracking_mode, tracking_identity_id, erpnext_batch_ref, erp_hold_cause
         FROM erpnext_posting_resolution r
        WHERE intent_id = $1 AND resolution_version = $3`,
      [POST_A_PENDING, noteId, (await currentVersion(POST_A_PENDING)).v],
    );

    await release();

    expect((await currentVersion(noteId)).holds).toEqual([]);
    const page = await new ErpnextPostingService(pg().app).pullPostings({ tenantId: TENANT_A, since: null, limit: 100 });
    const ids = page.items.map((i) => i.workItemRef);
    expect(ids.indexOf(POST_A_PENDING)).toBeGreaterThanOrEqual(0);
    expect(ids.indexOf(noteId)).toBeGreaterThan(ids.indexOf(POST_A_PENDING));
    await a.query(`DELETE FROM erpnext_posting_resolution WHERE intent_id = $1`, [noteId]);
    await a.query(`DELETE FROM erpnext_posting_status WHERE id = $1`, [noteId]);
    await a.query(`DELETE FROM sale_voids WHERE id = $1`, [voidId]);
  });
});

describe("RTV-133: the feed sends each line's VAT category only while VAT per product is on", () => {
  const VAT_GATE = "RT_VAT_LINE_TREATMENT_ENABLED";
  afterEach(() => {
    delete process.env[VAT_GATE];
  });
  const record = (lineId: string, treatment: string | null) =>
    pg().admin.query(
      `UPDATE erpnext_posting_resolution SET vat_treatment = $4
        WHERE intent_id = $1 AND resolution_version = $2 AND sale_line_id = $3`,
      [POST_A_PENDING, version, lineId, treatment],
    );

  it.each([undefined, "false", "TRUE", "1"])("off (%s): the item is byte for byte what it is with nothing recorded", async (value) => {
    if (skip) return;
    await trackedSelling(false, false);
    await freeze(NONE, { mode: "batch" });
    const before = JSON.stringify(await offered());
    await record(untrackedLine, "standard");
    await record(trackedLine, "other");
    if (value !== undefined) process.env[VAT_GATE] = value;
    expect(JSON.stringify(await offered())).toBe(before);
    expect(before).not.toContain("vatTreatment");
  });

  it("on: every line carries it, a line never recorded as `unclassified`; the item matches the contract", async () => {
    if (skip) return;
    await trackedSelling(false, false);
    await freeze(NONE, { mode: "batch" });
    await record(untrackedLine, "zero_rated");
    process.env[VAT_GATE] = "true";
    const item = await offered();
    expect(line(item!, untrackedLine).vatTreatment).toBe("zero_rated");
    expect(line(item!, trackedLine).vatTreatment).toBe("unclassified");
    const valid = validateWorkItem(JSON.parse(JSON.stringify(item)));
    expect(validateWorkItem.errors ?? null).toBeNull();
    expect(valid).toBe(true);
  });
});

// Last: it adds a reversal to sale A-X, after which the sale can no longer be re-resolved.
describe("RT-451 S6: a reversal mirrors what its sale posted", () => {
  it("a reversal copying a version frozen before 0095 is offered, not held (its sale posted without a Batch)", async () => {
    if (skip) return;
    await trackedSelling(false, false);
    const a = pg().admin;
    const voidId = "01960000-0000-7000-8000-0000000b5021";
    const reversalId = "01960000-0000-7000-8000-0000000b5022";
    await a.query(
      `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
       SELECT $1, s.id, s.tenant_id, s.store_id, s.business_date, s.source_system, 'void-s6', s.payload_hash, $2
         FROM sales s WHERE s.id = $3`,
      [voidId, ACTOR_A, SALE_A_X],
    );
    await a.query(
      `INSERT INTO erpnext_posting_status (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system,
                                           external_id, payload_hash, status, current_resolution_version)
       SELECT $1, s.tenant_id, s.store_id, s.id, 'reversal', $2, s.source_system, 'void-s6', s.payload_hash, 'pending', 1
         FROM sales s WHERE s.id = $3`,
      [reversalId, voidId, SALE_A_X],
    );
    // Its lineage copy of a sale_post version frozen before 0095: no tracking on the classified line.
    await a.query(
      `INSERT INTO erpnext_posting_resolution
         (tenant_id, intent_id, resolution_version, sale_line_id, erpnext_item_ref, item_map_id,
          warehouse_ref, warehouse_map_id, resolved_by)
       VALUES ($1, $2, 1, $3, 'ITEM-NONE', $5, 'WH-S6', $7, 'system'),
              ($1, $2, 1, $4, 'ITEM-BATCH', $6, 'WH-S6', $7, 'system')`,
      [TENANT_A, reversalId, untrackedLine, trackedLine, itemMapNone, itemMapBatch, warehouseMap],
    );
    const page = await new ErpnextPostingService(pg().app).pullPostings({ tenantId: TENANT_A, since: null, limit: 100 });
    expect(page.items.map((i) => i.workItemRef)).toContain(reversalId);
  });
});

// RT-1463: declared last, so it runs after the tests above (posting equivalence guard).
describePostingGuardCompared();
