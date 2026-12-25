/**
 * RTV-73 — a store is not deleted while a stock transfer to or from it is unfinished.
 *
 * Real Postgres (every migration) through the Nest HTTP pipeline on the non-superuser app role
 * (RLS in force); transfers are driven through the real `ShipmentTransfersService` on the same pool.
 *
 *   AC1 goods in transit to or from the store: 409 with the count, nothing deleted, grant kept;
 *       the same for a Draft and an Approved transfer, which are cancelled first;
 *   AC2 after every transfer is received, closed or cancelled, the delete works;
 *   AC3 a transfer command and a delete at the same time never leave goods on the way to a deleted store;
 *   AC4 transfers of other stores and other tenants don't matter.
 */
import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { PoolClient } from "pg";

import type { MembershipRepository } from "../../src/context/membership.repository";
import { transferErpAdapter } from "../../src/erp-sync/erpnext-posting/transfer-erp.adapter";
import type { TransferBody } from "../../src/inventory/shipment-transfers/shipment-transfer.store";
import {
  ShipmentTransfersService,
  type TransferCaller,
} from "../../src/inventory/shipment-transfers/shipment-transfers.service";
import { SAME_ORIGIN } from "../_helpers/same-origin";
import { ACME_ID, GLOBEX_ID, startHarness, USERS, type Harness } from "../_helpers/store-deletion-app";
import { setNoWriteOffLimit } from "../purchasing/__older-return-route";

const sid = (n: number): string => `40000000-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`;
const PRODUCT = "41000000-aaaa-4aaa-8aaa-000000000001";
const FAR_FUTURE = new Date("2099-01-01T00:00:00Z");
/** Each test takes its own pair of stores, so no test sees another's transfers. */
const STORE_IDS = Array.from({ length: 30 }, (_, i) => sid(i + 1));
const GLOBEX_STORES = [sid(101), sid(102)] as const;

let h: Harness;
let svc: ShipmentTransfersService;
let nextStore = 0;

const skipped = (): boolean => h.skipped;

function pair(): [string, string] {
  const a = STORE_IDS[nextStore++]!;
  const b = STORE_IDS[nextStore++]!;
  return [a, b];
}

const caller = (): TransferCaller => ({
  tenantId: ACME_ID,
  userId: USERS.owner.id,
  context: {
    userId: USERS.owner.id,
    tenantId: ACME_ID,
    storeId: null,
    isPlatformAdmin: false,
    source: "session",
    storeAccess: { kind: "all" },
  },
});

beforeAll(async () => {
  let admin: import("pg").Pool | null = null;
  h = await startHarness(async (pg) => {
    admin = pg;
    for (const [i, id] of STORE_IDS.entries()) {
      await pg.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, $3, $3)`, [id, ACME_ID, `T-${i}`]);
    }
    for (const [i, id] of GLOBEX_STORES.entries()) {
      await pg.query(`INSERT INTO stores (id, tenant_id, code, name) VALUES ($1, $2, $3, $3)`, [id, GLOBEX_ID, `GT-${i}`]);
    }
  });
  if (h.skipped) return;
  const pg = admin as unknown as import("pg").Pool;
  await pg.query(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by)
     VALUES ($1, $2, 'Moved product', 'standard', $3, $3)`,
    [PRODUCT, ACME_ID, USERS.owner.id],
  );
  await pg.query(
    `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     VALUES (gen_random_uuid(), $1, $2, 'ITEM-M', 'confirmed', 'manual', $3, now())`,
    [ACME_ID, PRODUCT, USERS.owner.id],
  );
  await pg.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     SELECT gen_random_uuid(), $1, s.id, 'stock', 'Stock ' || s.code FROM stores s WHERE s.tenant_id = $1`,
    [ACME_ID],
  );
  await pg.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref)
     VALUES (gen_random_uuid(), $1, NULL, 'transit', 'Goods In Transit')`,
    [ACME_ID],
  );
  await pg.query(
    `INSERT INTO tenant_inventory_settings (tenant_id, shipment_transfers_enabled, updated_by) VALUES ($1, true, $2)`,
    [ACME_ID, USERS.owner.id],
  );
  const memberships = {
    findRoleCodeForUserInTenant: async () => "owner",
    findActiveMembership: async () => ({ membershipId: "owner", storeAccessKind: "all" }),
  } as unknown as MembershipRepository;
  svc = new ShipmentTransfersService(h.env.app, memberships, transferErpAdapter);
}, 240_000);

afterAll(async () => {
  if (h && !h.skipped) await h.close();
}, 60_000);

// ---- Transfers ----------------------------------------------------------

const createDraft = (source: string, destination: string): Promise<TransferBody> =>
  svc.create(caller(), {
    sourceStoreId: source,
    destinationStoreId: destination,
    reason: "rebalance",
    lines: [{ tenantProductRef: PRODUCT, quantity: "10", stockingUnit: "each", trackingIdentityId: null }],
  });

async function createApproved(source: string, destination: string): Promise<TransferBody> {
  const t = await createDraft(source, destination);
  return await svc.approve(caller(), t.id, FAR_FUTURE);
}

async function createInTransit(source: string, destination: string): Promise<TransferBody> {
  const t = await createApproved(source, destination);
  return await svc.dispatch(caller(), t.id, "on the truck");
}

const receive = (t: TransferBody, quantity: string) =>
  svc.receive(caller(), t.id, {
    lines: [{ transferLineId: t.lines[0]!.id, quantity, disposition: "sellable", stockLocationId: null }],
    note: null,
  });

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const r = (e as { getResponse?: () => unknown }).getResponse?.();
    return (r as { code?: string } | undefined)?.code ?? (e as Error).constructor.name;
  }
  return "ok";
}

async function stateOf(transferId: string): Promise<string> {
  return (await h.admin.query(`SELECT state FROM shipment_transfers WHERE id = $1`, [transferId])).rows[0].state as string;
}

// ---- Deletion -----------------------------------------------------------

async function isDeleted(storeId: string): Promise<boolean> {
  return (await h.admin.query(`SELECT deleted_at FROM stores WHERE id = $1`, [storeId])).rows[0].deleted_at !== null;
}

async function auditCount(storeId: string): Promise<number> {
  const r = await h.admin.query(
    `SELECT count(*)::int AS n FROM audit_events WHERE action = 'store.deleted' AND store_id = $1`,
    [storeId],
  );
  return r.rows[0].n as number;
}

async function ready(cookie: string, storeId: string) {
  const p = await h.http().get(`/api/v1/stores/${storeId}/deletion-preview`).set("Cookie", cookie).expect(200);
  const reauthToken = await h.grantFor(cookie, storeId, USERS.owner.password);
  const body = p.body as { previewFingerprint: string; canDelete: boolean; blockers: unknown[] };
  return { preview: body, previewFingerprint: body.previewFingerprint, reauthToken };
}

function send(cookie: string, storeId: string, r: { previewFingerprint: string; reauthToken: string }) {
  return h
    .http()
    .post(`/api/v1/stores/${storeId}/deletion`)
    .set("Cookie", cookie)
    .set(SAME_ORIGIN)
    .set("Idempotency-Key", `idem-${randomUUID()}`)
    .send({ reason: "Closed branch", previewFingerprint: r.previewFingerprint, reauthToken: r.reauthToken });
}

async function expectRefused(cookie: string, storeId: string, count: number): Promise<void> {
  const r = await ready(cookie, storeId);
  const blockers = [{ code: "store_has_open_transfer", count }];
  expect(r.preview).toMatchObject({ canDelete: false, blockers });
  const grants = h.redis.grantKeys().length;
  const res = await send(cookie, storeId, r);
  expect(res.status).toBe(409);
  expect((res.body as { error: { details: { blockers: unknown[] } } }).error.details.blockers).toEqual(blockers);
  expect(await isDeleted(storeId)).toBe(false);
  expect(await auditCount(storeId)).toBe(0);
  // A refused delete does not spend the grant.
  expect(h.redis.grantKeys()).toHaveLength(grants);
}

async function expectDeleted(cookie: string, storeId: string): Promise<void> {
  const r = await ready(cookie, storeId);
  expect(r.preview).toMatchObject({ canDelete: true, blockers: [] });
  await send(cookie, storeId, r).expect(200);
  expect(await isDeleted(storeId)).toBe(true);
}

// ===== AC1 =================================================================

describe("a delete is refused while a transfer of the store is unfinished (RTV-73 AC1)", () => {
  it.each([["source"], ["destination"]] as const)("goods in transit, the store is the %s, with the count", async (side) => {
    if (skipped()) return;
    const [a, b] = pair();
    await createInTransit(a, b);
    const second = await createInTransit(a, b);
    await receive(second, "4"); // partially received: the rest is still on the way
    expect(await stateOf(second.id)).toBe("partially_received");
    const owner = await h.signIn("owner");
    await expectRefused(owner, side === "source" ? a : b, 2);
  });

  it.each([["draft"], ["approved"]] as const)("a %s transfer refuses too, and cancelling it frees the store", async (state) => {
    if (skipped()) return;
    const [a, b] = pair();
    const t = state === "draft" ? await createDraft(a, b) : await createApproved(a, b);
    const owner = await h.signIn("owner");
    await expectRefused(owner, b, 1);
    await svc.cancel(caller(), t.id, "store is closing");
    await expectDeleted(owner, b);
  });
});

// ===== AC2 =================================================================

describe("once every transfer is finished the delete works (RTV-73 AC2)", () => {
  it("received in full", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const t = await createInTransit(a, b);
    await receive(t, "10");
    expect(await stateOf(t.id)).toBe("received");
    await expectDeleted(await h.signIn("owner"), b);
  });

  it("closed short", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const t = await createInTransit(a, b);
    await setNoWriteOffLimit(h.admin, caller().tenantId, caller().userId);
    await svc.close(caller(), t.id, "lost on the way");
    await expectDeleted(await h.signIn("owner"), a);
  });
});

// ===== AC4 =================================================================

describe("other stores and other tenants don't matter (RTV-73 AC4)", () => {
  it("deletes a store while other stores, here and in another tenant, have goods in transit", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const [free] = pair();
    await createInTransit(a, b);
    await h.admin.query(
      `INSERT INTO shipment_transfers (id, tenant_id, source_store_id, destination_store_id, state, created_by)
       VALUES (gen_random_uuid(), $1, $2, $3, 'draft', $4)`,
      [GLOBEX_ID, GLOBEX_STORES[0], GLOBEX_STORES[1], USERS.globexOwner.id],
    );
    await expectDeleted(await h.signIn("owner"), free);
  });
});

// ===== AC3 =================================================================

/** Wait until `count` backends are blocked, directly or in a chain, behind `tx`. */
async function waitForBlocked(tx: PoolClient, count: number): Promise<void> {
  const pid = (tx as unknown as { processID: number }).processID;
  for (let i = 0; i < 200; i++) {
    const r = await h.admin.query<{ n: number }>(
      `WITH RECURSIVE w(pid) AS (
         SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))
         UNION
         SELECT a.pid FROM pg_stat_activity a JOIN w ON w.pid = ANY(pg_blocking_pids(a.pid)))
       SELECT count(*)::int AS n FROM w`,
      [pid],
    );
    if (r.rows[0]!.n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`fewer than ${count} backends waited for the lock`);
}

/** Run `command` while a deletion of `storeId` holds its row, then let the deletion commit. */
async function behindADelete(storeId: string, command: () => Promise<unknown>): Promise<string> {
  const tx = await h.admin.connect();
  try {
    await tx.query("BEGIN");
    await tx.query(`SELECT 1 FROM stores WHERE id = $1 FOR UPDATE`, [storeId]);
    await tx.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [storeId]);
    const running = codeOf(command());
    // A command that does not wait for the store finishes now and the test fails on its result.
    await Promise.race([waitForBlocked(tx, 1), running]);
    await tx.query("COMMIT");
    return await running;
  } finally {
    await tx.query("ROLLBACK").catch(() => undefined);
    tx.release();
  }
}

describe("a transfer and a delete at the same time (RTV-73 AC3)", () => {
  it("a create behind a delete finds no store: 404, no transfer", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    expect(await behindADelete(b, () => createDraft(a, b))).toBe("NotFoundException");
    const r = await h.admin.query(`SELECT count(*)::int AS n FROM shipment_transfers WHERE destination_store_id = $1`, [b]);
    expect(r.rows[0].n).toBe(0);
  });

  it("an approve behind the delete of its destination is refused and reserves nothing", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const t = await createDraft(a, b);
    expect(await behindADelete(b, () => svc.approve(caller(), t.id, FAR_FUTURE))).toBe("shipment_transfer_not_in_state");
    expect(await stateOf(t.id)).toBe("draft");
    const held = await h.admin.query(`SELECT count(*)::int AS n FROM inventory_reservations WHERE source_id = $1`, [t.id]);
    expect(held.rows[0].n).toBe(0);
  });

  it("a dispatch behind the delete of its destination is refused and moves nothing", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const t = await createApproved(a, b);
    expect(await behindADelete(b, () => svc.dispatch(caller(), t.id, null))).toBe("shipment_transfer_not_in_state");
    expect(await stateOf(t.id)).toBe("approved");
    const moved = await h.admin.query(`SELECT count(*)::int AS n FROM stock_movements WHERE transfer_group_id = $1`, [t.id]);
    expect(moved.rows[0].n).toBe(0);
  });

  it("an old transfer of a deleted store cannot be approved or dispatched, only cancelled", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const draft = await createDraft(a, b);
    const approved = await createApproved(a, b);
    await h.admin.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [b]);
    expect(await codeOf(svc.approve(caller(), draft.id, FAR_FUTURE))).toBe("shipment_transfer_not_in_state");
    expect(await codeOf(svc.dispatch(caller(), approved.id, null))).toBe("shipment_transfer_not_in_state");
    await svc.cancel(caller(), draft.id, "store is gone");
    await svc.cancel(caller(), approved.id, "store is gone");
    expect([await stateOf(draft.id), await stateOf(approved.id)]).toEqual(["cancelled", "cancelled"]);
  });

  it("goods already on the way to a deleted store can still be closed short", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const t = await createInTransit(a, b);
    await h.admin.query(`UPDATE stores SET deleted_at = now() WHERE id = $1`, [b]);
    await setNoWriteOffLimit(h.admin, caller().tenantId, caller().userId);
    await svc.close(caller(), t.id, "destination closed");
    expect(await stateOf(t.id)).toBe("closed");
  });

  it("a delete behind a running dispatch waits and is then refused", async () => {
    if (skipped()) return;
    const [a, b] = pair();
    const t = await createApproved(a, b);
    const owner = await h.signIn("owner");
    const r = await ready(owner, b);
    // The preview predates the dispatch. The guards run before the fingerprint, so they decide the answer.
    const tx = await h.admin.connect();
    try {
      await tx.query("BEGIN");
      // Dispatch consumes the reservation late, holding every lock it takes before that.
      await tx.query(`SELECT 1 FROM inventory_reservations WHERE source_id = $1 FOR UPDATE`, [t.id]);
      const dispatching = codeOf(svc.dispatch(caller(), t.id, null));
      await waitForBlocked(tx, 1);
      const deleting = send(owner, b, r).then((res) => res.status);
      await Promise.race([waitForBlocked(tx, 2), deleting]);
      await tx.query("COMMIT");
      expect(await dispatching).toBe("ok");
      expect(await deleting).toBe(409);
    } finally {
      await tx.query("ROLLBACK").catch(() => undefined);
      tx.release();
    }
    expect(await isDeleted(b)).toBe(false);
    expect(await stateOf(t.id)).toBe("in_transit");
  });
});
