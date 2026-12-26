/**
 * RTV-147 — item setup end to end over HTTP, against real Postgres (Testcontainers, every migration incl. 0192, the
 * NOBYPASSRLS `app_test` pool) with the real module, guards and connector credentials. The Connector is played by the
 * test. Contracts: `erpnext-connector/item-setup-feed.yaml` and `console-item-setup.openapi.yaml`; every body is checked
 * against them.
 *
 * What this proves:
 *   - nothing is asked until the owner starts a check, and nothing is created until a platform admin approves it;
 *   - a look, an approval and a creation lead to a confirmed link in the approver's name, audited;
 *   - a found Item is only suggested; an unclear one waits for a person, who can ask again;
 *   - a product that changed, was linked by hand, or was asked about again meanwhile is not linked by the old answer;
 *   - a retired link is never asked about until a person releases it, and the next Item gets another code;
 *   - a report is recorded once, strictly, and also after its request expired; a failure pauses the feed;
 *   - tenants, roles, store-limited admins and the platform route stay apart.
 * The idempotency interceptor is not booted here; the replay proven is the service's own.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { Module } from "@nestjs/common";
import { generateRawToken } from "@data-pulse-2/auth";
import { newId } from "@data-pulse-2/shared";
import type request from "supertest";

import { AuthTokenRepository } from "../../src/auth/auth-token.repository";
import { ErpnextItemMapModule } from "../../src/erp-sync/erpnext-item-map/erpnext-item-map.module";
import { ErpnextItemMapService } from "../../src/erp-sync/erpnext-item-map/erpnext-item-map.service";
import { ErpnextItemSetupModule } from "../../src/erp-sync/erpnext-item-setup/erpnext-item-setup.module";
import { InventoryStoreDirectoryModule } from "../../src/stores/inventory-store-directory.module";
import type { PgTestEnv } from "../_helpers/postgres-container";
import { schemaChecker, scopedHttpHarness } from "../_helpers/scoped-http-harness";
import { ACTOR_A, PRODUCT_A_ACTIVE, STORE_A_X, STORE_A_Y, TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import { SES_ADMIN_SPEC, SES_OWNER_ALL } from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import {
  SES_MANAGER,
  SES_OWNER_B,
  SES_PLATFORM,
  UNKNOWN_TENANT,
  USER_PLATFORM,
  seedAccessFixture,
} from "../tenant-access-entitlement/__support__/access-fixture";

const FEED = "/api/connector/v1/erpnext/item-setup-requests";
const setup = (tenant = TENANT_A): string => `/api/v1/tenants/${tenant}/item-setup`;
const approval = (tenant = TENANT_A): string => `/api/v1/platform/tenants/${tenant}/item-setup/creation-approval`;
const TEA = "0a000000-0000-7000-8000-000000147001";
const MILK = "0a000000-0000-7000-8000-000000147002";
const CONNECTORS = [
  [TENANT_A, "0c200000-0000-7000-8000-00000001471a"],
  [TENANT_B, "0c200000-0000-7000-8000-00000001471b"],
] as const;

process.env["DEPLOYMENT_ENVIRONMENT"] = "pilot";
let tokenA = "";
let tokenB = "";

@Module({ imports: [InventoryStoreDirectoryModule, ErpnextItemMapModule, ErpnextItemSetupModule] })
class SpecModule {}

async function seed(env: PgTestEnv): Promise<void> {
  await seedAccessFixture(env);
  await env.admin.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'rtv147@example.test', NULL) ON CONFLICT DO NOTHING`, [ACTOR_A]);
  const tokens = new AuthTokenRepository(env.admin);
  const issued: string[] = [];
  for (const [tenantId, registration] of CONNECTORS) {
    await env.admin.query(
      `INSERT INTO connector_registration (id, tenant_id, display_name, erpnext_site_ref, environment, created_by)
       VALUES ($1, $2, 'Items', $3, 'pilot', $4)`,
      [registration, tenantId, `erp-${registration.slice(-4)}.example`, ACTOR_A],
    );
    const raw = generateRawToken();
    await tokens.issue(raw, {
      id: newId(),
      tenantId,
      userId: ACTOR_A,
      deviceId: null,
      scope: "connector",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      connectorRegistrationId: registration,
    } as Parameters<AuthTokenRepository["issue"]>[1]);
    issued.push(raw);
  }
  [tokenA, tokenB] = issued as [string, string];
}

const h = scopedHttpHarness({ label: "RTV-147 item setup", contractId: "console-item-setup.openapi", module: SpecModule, seed });
const skip = (): boolean => h.skipped();
const feedConforms = schemaChecker("item-setup-feed");
const db = (sql: string, params: unknown[] = []): Promise<{ rows: Record<string, unknown>[] }> => h.env().admin.query(sql, params);

interface Line {
  readonly productRef: string;
  readonly unit?: { name: string; sameAs: string[] };
  readonly itemCode?: string;
}
interface Wanted {
  readonly kind: "look" | "create";
  readonly requestRef: string;
  readonly lines: Line[];
}
async function pull(token = tokenA): Promise<Wanted | null> {
  const res = await h.get(FEED, null).set("Authorization", `Bearer ${token}`).expect(200);
  feedConforms("ItemSetupRequestList", res.body);
  return ((res.body as { items: Wanted[] }).items[0] ?? null) as Wanted | null;
}
const post = (ref: string, body: object, token = tokenA): request.Test =>
  h.post(`${FEED}/${ref}/report`, null, body).set("Authorization", `Bearer ${token}`).set("Idempotency-Key", `itemsetup-${ref}`);
const OBSERVED = "2026-12-25T10:00:00+02:00";
const completed = (lines: object[]): object => ({ outcome: "completed", observedAt: OBSERVED, lines });
async function answer(wanted: Wanted | null, of: (line: Line) => object): Promise<void> {
  const body = completed(wanted!.lines.map((l) => ({ productRef: l.productRef, ...of(l) })));
  feedConforms("ItemSetupReport", body);
  const res = await post(wanted!.requestRef, body).expect(201);
  feedConforms("RecordedItemSetupReport", res.body);
}
const facts = (over: object = {}): object => ({
  itemCode: "TEA",
  itemName: "Tea",
  stockUnit: "Nos",
  disabled: false,
  isStockItem: true,
  isTemplate: false,
  isFixedAsset: false,
  hasBatchNo: false,
  hasSerialNo: false,
  hasExpiryDate: false,
  itemProductRef: null,
  ...over,
});
const none = (): object => ({ result: "none" });
const own = (l: Line, createdNow = true): object => ({
  result: "own_item",
  createdNow,
  item: facts({ itemCode: l.itemCode ?? `RT-${l.productRef}`, itemProductRef: l.productRef }),
});
const byBarcode = (itemCode = "TEA"): object => ({
  result: "candidates",
  more: false,
  candidates: [{ matchedBy: ["barcode"], item: facts({ itemCode }) }],
});

interface Setup {
  readonly mode: string;
  readonly creationApprovedAt: string | null;
  readonly lastReport: { outcome: string; failureCode: string | null } | null;
  readonly counts: Record<string, number>;
  readonly reasons: { reason: string; count: number }[];
}
async function read(session = SES_OWNER_ALL, tenant = TENANT_A): Promise<Setup> {
  const res = await h.get(setup(tenant), session).expect(200);
  h.conforms("ItemSetup", res.body);
  return res.body as Setup;
}
async function list(query: Record<string, string | number> = {}): Promise<{ items: Record<string, unknown>[]; nextCursor: string | null }> {
  const res = await h.get(`${setup()}/products`, SES_OWNER_ALL, query).expect(200);
  h.conforms("ItemSetupProductPage", res.body);
  return res.body as { items: Record<string, unknown>[]; nextCursor: string | null };
}
/** `status` or `needs_decision:reason` of one product. */
async function stand(id = TEA): Promise<string> {
  const p = (await list({ page_size: 100 })).items.find((x) => x["productId"] === id)!;
  return p["reason"] === null ? String(p["status"]) : `${String(p["status"])}:${String(p["reason"])}`;
}
const mode = (value: string, session = SES_OWNER_ALL, tenant = TENANT_A): request.Test => h.put(`${setup(tenant)}/mode`, session, { mode: value });
const approve = (approved = true, session = SES_PLATFORM, tenant = TENANT_A): request.Test => h.put(approval(tenant), session, { approved });
const askAgain = (ids = [TEA], session = SES_OWNER_ALL): request.Test => h.post(`${setup()}/products/ask-again`, session, { productIds: ids });
const chooseUnit = (unit: string, ids = [TEA], session = SES_OWNER_ALL): request.Test =>
  h.put(`${setup()}/products/unit`, session, { productIds: ids, unit });
const links = async (id = TEA): Promise<Record<string, unknown>[]> =>
  (
    await db(
      `SELECT id, version, erpnext_item_ref, state, suggestion_source, confirmed_by::text, suggested_by FROM erpnext_item_map
        WHERE tenant_product_id = $1 AND retired_at IS NULL`,
      [id],
    )
  ).rows;
const retireLink = (id = TEA): Promise<unknown> =>
  db(`UPDATE erpnext_item_map SET retired_at = clock_timestamp() WHERE tenant_product_id = $1 AND retired_at IS NULL`, [id]);
const expire = (): Promise<unknown> =>
  db(`UPDATE erpnext_item_setup_requests SET requested_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes' WHERE status = 'open'`);
const move = async (product: string, store: string, unit: string): Promise<void> => {
  const location = await db(`SELECT id FROM stock_locations WHERE store_id = $1 AND kind = 'primary'`, [store]);
  await db(
    `INSERT INTO stock_movements (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, reason, occurred_at,
                                  created_by, stock_location_id, inventory_status)
     VALUES (gen_random_uuid(), $1, $2, 'adjustment', 5, $3, $4, 'rtv147', now(), $5, $6, 'sellable')`,
    [TENANT_A, store, unit, product, ACTOR_A, location.rows[0]!["id"]],
  );
};
/** Tea checked, approved and looked up: the next pull asks to create it. */
async function readyToCreate(): Promise<Wanted> {
  await chooseUnit("each").expect(204);
  await mode("check").expect(200);
  await answer(await pull(), none);
  await approve().expect(200);
  const wanted = await pull();
  expect(wanted).toMatchObject({ kind: "create" });
  return wanted!;
}

beforeEach(async () => {
  if (skip()) return;
  // Only the products of this spec are active, so every request is about them.
  await db(`UPDATE tenant_products SET is_active = false WHERE tenant_id = $1`, [TENANT_A]);
  await db(
    `INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, 'Tea', 'standard', $3, $3)`,
    [TEA, TENANT_A, ACTOR_A],
  );
  await db(
    `INSERT INTO product_aliases (id, tenant_id, product_id, identifier_type, value, store_id, created_by)
     VALUES (gen_random_uuid(), $1, $2, 'barcode', '6220001', NULL, $3), (gen_random_uuid(), $1, $2, 'sku', 'TEA-X', $4, $3),
            (gen_random_uuid(), $1, $2, 'plu', '77', NULL, $3)`,
    [TENANT_A, TEA, ACTOR_A, STORE_A_X],
  );
});

afterEach(async () => {
  if (skip()) return;
  for (const t of ["products", "requests", "settings"]) await db(`DELETE FROM erpnext_item_setup_${t}`);
  await db(`DELETE FROM erpnext_item_map WHERE tenant_product_id = ANY($1::uuid[])`, [[TEA, MILK]]);
  await db(`DELETE FROM product_aliases WHERE product_id = ANY($1::uuid[])`, [[TEA, MILK]]);
  await db(`UPDATE tenant_products SET retired_at = NULL WHERE id = ANY($1::uuid[])`, [[TEA, MILK]]);
  await db(`DELETE FROM tenant_products p WHERE id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM stock_movements WHERE tenant_product_ref = p.id)`, [
    [TEA, MILK],
  ]);
});

describe("switched off", () => {
  it("asks for nothing until the owner starts a check, and still counts", async () => {
    if (skip()) return;
    expect(await pull()).toBeNull();
    expect(await read()).toMatchObject({ mode: "off", creationApprovedAt: null, lastReport: null, counts: { waiting: 1, linked: 0 } });
    await mode("check").expect(200);
    expect(await pull()).toMatchObject({ kind: "look" });
    await mode("off").expect(200);
    expect(await pull()).toBeNull();
    expect(await pull(tokenB)).toBeNull();
  });

  it("links nothing from an answer that arrives after it was switched off", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    const wanted = await pull();
    await mode("off").expect(200);
    await answer(wanted, () => byBarcode());
    expect(await links()).toEqual([]);
    expect(await stand()).toBe("waiting");
  });
});

describe("from a look to a link", () => {
  it("offers the product's facts, and the same request until it is reported", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    const wanted = await pull();
    expect(wanted!.lines).toEqual([
      {
        productRef: TEA,
        name: "Tea",
        trackingMode: "none",
        expiryRequired: false,
        identifiers: [
          { type: "barcode", value: "6220001", tenantWide: true },
          { type: "sku", value: "TEA-X", tenantWide: false },
        ],
      },
    ]);
    expect(await pull()).toEqual(wanted);
    await answer(wanted, none);
    // Looked up, no Item, and nobody knows the unit: nothing more to ask.
    expect(await stand()).toBe("needs_decision:unit_unknown");
    expect(await pull()).toBeNull();
    // A chosen unit changes the offer, so it is looked up again.
    await chooseUnit(" each ").expect(204);
    const again = await pull();
    expect(again!.lines[0]!.unit).toMatchObject({ name: "each", sameAs: expect.arrayContaining(["Nos".toLowerCase(), "قطعة"]) });
    await answer(again, none);
    expect(await stand()).toBe("ready");
    expect((await read()).counts).toEqual({ waiting: 0, ready: 1, suggested: 0, linked: 0, needsDecision: 0 });
    // `check` creates nothing.
    expect(await pull()).toBeNull();
  });

  it("creates only after a platform admin's approval, and links in that person's name", async () => {
    if (skip()) return;
    const wanted = await readyToCreate();
    expect(wanted.lines[0]).toMatchObject({ productRef: TEA, itemCode: `RT-${TEA}`, unit: { name: "each" } });
    await answer(wanted, (l) => own(l));
    const [link] = await links();
    expect(link).toMatchObject({
      erpnext_item_ref: `RT-${TEA}`,
      state: "confirmed",
      suggestion_source: "created",
      confirmed_by: USER_PLATFORM,
      suggested_by: null,
    });
    const audit = await db(`SELECT actor_user_id, metadata FROM audit_events WHERE target_id = $1`, [link!["id"]]);
    expect(audit.rows).toEqual([
      {
        actor_user_id: null,
        metadata: {
          source: "created",
          tenant_product_id: TEA,
          item_setup_request_id: wanted.requestRef,
          creation_approved_by: USER_PLATFORM,
        },
      },
    ]);
    expect(await pull()).toBeNull();
    expect(await stand()).toBe("linked");
    // Its tracking changes later: the Item no longer fits, and a person is told.
    await db(`UPDATE tenant_products SET tracking_mode = 'batch', expiry_required = true WHERE id = $1`, [TEA]);
    expect(await stand()).toBe("needs_decision:tracking_changed");
    expect(await pull()).toBeNull();
  });

  it("links the Item of a lost report when a later look finds it", async () => {
    if (skip()) return;
    await readyToCreate();
    await expire();
    const next = await pull();
    // The turn passes to a look when one waits; here the same product is asked for again.
    expect(next).toMatchObject({ kind: "create" });
    await answer(next, () => ({ result: "not_reached" }));
    const look = await pull();
    expect(look).toMatchObject({ kind: "look" });
    await answer(look, (l) => own(l, false));
    expect(await links()).toMatchObject([{ state: "confirmed", confirmed_by: USER_PLATFORM }]);
  });

  it("links a late receipt in the name of the person who approved that request", async () => {
    if (skip()) return;
    const first = await readyToCreate();
    await expire();
    await mode("check").expect(200);
    await approve().expect(200);
    expect(await pull()).toMatchObject({ kind: "create" });
    await db(`UPDATE erpnext_item_setup_requests SET approved_by = $1 WHERE status = 'open'`, [ACTOR_A]);
    await answer(first, (l) => own(l));
    expect(await links()).toMatchObject([{ state: "confirmed", confirmed_by: USER_PLATFORM }]);
  });

  it("only suggests an Item that says it is the product's, when nobody asked to create it", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    await answer(await pull(), (l) => own(l, false));
    expect(await links()).toMatchObject([{ state: "suggested", suggestion_source: "created", confirmed_by: null }]);
    expect(await stand()).toBe("suggested");
  });
});

describe("found Items", () => {
  it("suggests a barcode match and never gives one Item to two products", async () => {
    if (skip()) return;
    await db(`INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, 'Milk', 'standard', $3, $3)`, [
      MILK,
      TENANT_A,
      ACTOR_A,
    ]);
    await mode("check").expect(200);
    // The same Item, written in another case, as ERPNext's database compares it.
    await answer(await pull(), (l) => byBarcode(l.productRef === TEA ? "TEA" : "tea"));
    expect([await stand(TEA), await stand(MILK)].sort()).toEqual(["needs_decision:item_linked_elsewhere", "suggested"]);
    const page = await list({ status: "needs_decision", reason: "item_linked_elsewhere" });
    expect(page.items).toMatchObject([{ productId: MILK, foundItems: [{ itemCode: "tea", itemName: "Tea", matchedBy: ["barcode"] }] }]);
    expect((await read()).reasons).toEqual([{ reason: "item_linked_elsewhere", count: 1 }]);
  });

  it("does not confirm a suggestion whose Item another product took since", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    await answer(await pull(), () => byBarcode());
    await db(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, 'tea', 'confirmed', 'manual', $3, now())`,
      [TENANT_A, PRODUCT_A_ACTIVE, ACTOR_A],
    );
    try {
      const [link] = await links();
      const service = new ErpnextItemMapService(h.env().app);
      const confirm = { tenantId: TENANT_A, id: String(link!["id"]), version: Number(link!["version"]), actorUserId: ACTOR_A };
      expect(await service.confirm(confirm)).toEqual({ kind: "conflict" });
      await db(`DELETE FROM erpnext_item_map WHERE tenant_product_id = $1 AND erpnext_item_ref = 'tea'`, [PRODUCT_A_ACTIVE]);
      expect(await service.confirm(confirm)).toMatchObject({ kind: "ok", row: { state: "confirmed", suggestionSource: "barcode" } });
    } finally {
      await db(`DELETE FROM erpnext_item_map WHERE tenant_product_id = $1 AND erpnext_item_ref = 'tea'`, [PRODUCT_A_ACTIVE]);
    }
  });

  it("holds what the Connector holds, until the product changes or a person asks again", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    await answer(await pull(), () => ({ result: "held", reason: "no_item_group" }));
    expect(await stand()).toBe("needs_decision:no_item_group");
    expect(await pull()).toBeNull();
    await askAgain().expect(204);
    await answer(await pull(), () => ({ result: "held", reason: "barcode_not_accepted" }));
    expect(await pull()).toBeNull();
    await db(`UPDATE product_aliases SET retired_at = now() WHERE product_id = $1 AND identifier_type = 'barcode'`, [TEA]);
    expect((await pull())!.lines).toMatchObject([{ identifiers: [{ value: "TEA-X" }] }]);
  });
});

describe("what happened after the offer wins", () => {
  it.each<[string, () => Promise<unknown>, string]>([
    ["renamed", () => db(`UPDATE tenant_products SET name = 'Green tea' WHERE id = $1`, [TEA]), "waiting"],
    ["asked about again", () => askAgain().expect(204), "waiting"],
    [
      "linked by hand",
      () =>
        db(
          `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
           VALUES (gen_random_uuid(), $1, $2, 'HAND', 'confirmed', 'manual', $3, now())`,
          [TENANT_A, TEA, ACTOR_A],
        ),
      "linked",
    ],
  ])("a product that was %s keeps the old answer out", async (_, change, expected) => {
    if (skip()) return;
    const wanted = await readyToCreate();
    await change();
    await answer(wanted, (l) => own(l));
    expect((await links()).map((l) => l["erpnext_item_ref"])).toEqual(expected === "linked" ? ["HAND"] : []);
    expect(await stand()).toBe(expected);
    if (expected === "linked") return;
    // The next look finds the Item that was created, and it is linked now.
    await answer(await pull(), (l) => own(l, false));
    expect(await stand()).toBe("linked");
  });

  it("a retired product is left alone", async () => {
    if (skip()) return;
    const wanted = await readyToCreate();
    await db(`UPDATE tenant_products SET retired_at = now() WHERE id = $1`, [TEA]);
    await answer(wanted, (l) => own(l));
    expect(await links()).toEqual([]);
    expect(await pull()).toBeNull();
  });

  it("a withdrawn approval stops creating, and an open request to create with it", async () => {
    if (skip()) return;
    const wanted = await readyToCreate();
    expect((await approve(false).expect(200)).body).toEqual({ mode: "check", creationApprovedAt: null });
    expect(await pull()).toBeNull();
    // It was approved when it was asked: an Item that was created meanwhile is still linked.
    await answer(wanted, (l) => own(l));
    expect(await stand()).toBe("linked");
  });
});

describe("a retired link", () => {
  it("with more codes than one look can search waits for a person", async () => {
    if (skip()) return;
    await db(
      `INSERT INTO product_aliases (id, tenant_id, product_id, identifier_type, value, store_id, created_by)
       SELECT gen_random_uuid(), $1, $2, 'barcode', 'many-' || n, NULL, $3 FROM generate_series(1, 199) n`,
      [TENANT_A, TEA, ACTOR_A],
    );
    await mode("check").expect(200);
    expect(await stand()).toBe("needs_decision:too_many_codes");
    expect(await pull()).toBeNull();
    await db(`UPDATE product_aliases SET retired_at = now() WHERE product_id = $1 AND value = 'many-1'`, [TEA]);
    expect(await stand()).toBe("waiting");
  });

  it("is not asked about until a person releases it, and the next Item has another code", async () => {
    if (skip()) return;
    await answer(await readyToCreate(), (l) => own(l));
    await retireLink();
    expect(await stand()).toBe("needs_decision:link_retired");
    expect(await pull()).toBeNull();
    await askAgain().expect(204);
    await answer(await pull(), none);
    expect((await pull())!.lines[0]!.itemCode).toBe(`RT-${TEA}-2`);
  });
});

describe("units and tracking", () => {
  it("uses the unit of the stock records, takes names for one piece as one, and stops at really different units", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    await chooseUnit("Carton").expect(204);
    await move(TEA, STORE_A_X, "Nos");
    const wanted = await pull();
    expect(wanted!.lines[0]!.unit!.name).toBe("Nos");
    await answer(wanted, none);
    expect(await stand()).toBe("ready");
    await move(TEA, STORE_A_Y, "each");
    await answer(await pull(), none);
    expect(await stand()).toBe("ready");
    await db(`UPDATE stock_movements SET stocking_unit = 'Box' WHERE tenant_product_ref = $1 AND store_id = $2`, [TEA, STORE_A_Y]);
    const mixed = await pull();
    expect(mixed!.lines[0]!.unit).toBeUndefined();
    await answer(mixed, none);
    expect(await stand()).toBe("needs_decision:units_differ");
    await db(`DELETE FROM stock_movements WHERE tenant_product_ref = $1`, [TEA]);
  });

  it("never sends a product with serial numbers", async () => {
    if (skip()) return;
    await db(`UPDATE tenant_products SET tracking_mode = 'serial' WHERE id = $1`, [TEA]);
    await mode("check").expect(200);
    expect(await pull()).toBeNull();
    expect(await stand()).toBe("needs_decision:serial_tracked");
  });
});

describe("the report", () => {
  it("is recorded once: the same again is replayed, another is 409, and it may come late", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    const wanted = await pull();
    await expire();
    const next = await pull();
    expect(next!.requestRef).not.toBe(wanted!.requestRef);
    const body = completed([{ productRef: TEA, ...none() }]);
    const first = await post(wanted!.requestRef, body).expect(201);
    const replay = await post(wanted!.requestRef, body).expect(200);
    expect([replay.headers["idempotent-replayed"], replay.body]).toEqual(["true", first.body]);
    const other = await post(wanted!.requestRef, completed([{ productRef: TEA, result: "not_reached" }])).expect(409);
    expect(other.body.error.code).toBe("request_already_settled");
    expect(await pull()).toEqual(next);
  });

  it("an older answer does not replace a newer one, nor the state its Item was created with", async () => {
    if (skip()) return;
    await chooseUnit("each").expect(204);
    await mode("check").expect(200);
    const oldest = await pull();
    await expire();
    const older = await pull();
    await expire();
    await answer(await pull(), () => ({ result: "candidates", more: false, candidates: [{ matchedBy: ["name"], item: facts() }] }));
    await answer(oldest, none);
    expect(await stand()).toBe("needs_decision:name_match_only");
    // Created with batches; the product then goes back to what the older request offered.
    const tracking = (value: string): Promise<unknown> => db(`UPDATE tenant_products SET tracking_mode = $2 WHERE id = $1`, [TEA, value]);
    await tracking("batch");
    await approve().expect(200);
    await answer(await pull(), none);
    await answer(await pull(), (l) => ({ result: "own_item", createdNow: true, item: facts({ itemCode: l.itemCode, itemProductRef: TEA, hasBatchNo: true }) }));
    expect(await stand()).toBe("linked");
    await tracking("none");
    await answer(older, none);
    expect(await stand()).toBe("needs_decision:tracking_changed");
  });

  it("takes 140 characters, whatever they are", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    const itemName = "🍵".repeat(140);
    await answer(await pull(), () => ({ result: "candidates", more: false, candidates: [{ matchedBy: ["name"], item: facts({ itemName }) }] }));
    expect(await stand()).toBe("needs_decision:name_match_only");
  });

  it("refuses a report that does not match its request, and records nothing", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    const { requestRef } = (await pull())!;
    const line = { productRef: TEA, ...none() };
    for (const body of [
      completed([line, line]),
      completed([line, { productRef: MILK, ...none() }]),
      completed([{ productRef: MILK, ...none() }]),
      completed([{ productRef: TEA, ...own({ productRef: TEA }, true) }]),
      completed([{ productRef: TEA, ...own({ productRef: MILK }, false) }]),
      completed([{ ...line, note: "x" }]),
      { ...completed([line]), tenant_id: TENANT_A },
      { outcome: "failed", failureCode: "tired", observedAt: OBSERVED },
    ]) {
      const res = await post(requestRef, body).expect(400);
      feedConforms("Error", res.body);
    }
    expect((await read()).lastReport).toBeNull();
    await post(requestRef, completed([line]), tokenB).expect(404);
    await post(requestRef, completed([line]), "wrong").expect(401);
    await post(requestRef, completed([line])).expect(201);
  });

  it("has no `none` for a request to create", async () => {
    if (skip()) return;
    const { requestRef } = await readyToCreate();
    await post(requestRef, completed([{ productRef: TEA, ...none() }])).expect(400);
  });

  it("pauses after a failure, and says so", async () => {
    if (skip()) return;
    await mode("check").expect(200);
    await post((await pull())!.requestRef, { outcome: "failed", failureCode: "not_ready", observedAt: OBSERVED }).expect(201);
    expect(await pull()).toBeNull();
    expect((await read()).lastReport).toMatchObject({ outcome: "failed", failureCode: "not_ready" });
    expect(await stand()).toBe("waiting");
    await db(`UPDATE erpnext_item_setup_requests SET reported_at = now() - interval '16 minutes', requested_at = now() - interval '17 minutes'`);
    expect(await pull()).toMatchObject({ kind: "look" });
  });
});

describe("who may do what", () => {
  const refused = async (test: request.Test, status: number, code: string): Promise<void> => {
    const res = await test;
    expect({ status: res.status, code: res.body?.error?.code }).toEqual({ status, code });
    h.conforms("Error", res.body);
  };

  it("the owner cannot turn creation on, and the approval needs a check that answered", async () => {
    if (skip()) return;
    await refused(mode("create"), 400, "validation_error");
    await refused(approve(true, SES_OWNER_ALL), 403, "forbidden");
    await refused(approve(), 409, "check_first");
    await mode("check").expect(200);
    await refused(approve(), 409, "check_first");
    await answer(await pull(), none);
    const res = await approve().expect(200);
    h.conforms("ItemCreationApproval", res.body);
    expect(res.body).toMatchObject({ mode: "create", creationApprovedAt: expect.any(String) });
    expect((await approve().expect(200)).body).toEqual(res.body);
    expect(await read()).toMatchObject({ mode: "create", creationApprovedAt: res.body.creationApprovedAt });
    const audit = await db(
      `SELECT actor_user_id::text AS actor, metadata FROM audit_events
        WHERE tenant_id = $1 AND action = 'erpnext_item_setup.mode_changed' ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [TENANT_A],
    );
    expect(audit.rows).toEqual([{ actor: USER_PLATFORM, metadata: { from: "check", to: "create" } }]);
    // The owner can always stop it.
    expect((await mode("off").expect(200)).body).toMatchObject({ mode: "off", creationApprovedAt: null });
    await refused(approve(true, SES_PLATFORM, UNKNOWN_TENANT), 404, "not_found");
  });

  it("another tenant, another role and a store-limited admin are the same 404", async () => {
    if (skip()) return;
    await refused(h.get(setup(), SES_OWNER_B), 404, "not_found");
    await refused(h.get(setup(), SES_MANAGER), 404, "not_found");
    await refused(mode("check", SES_OWNER_B), 404, "not_found");
    await refused(mode("check", SES_ADMIN_SPEC), 404, "not_found");
    await refused(askAgain([TEA], SES_ADMIN_SPEC), 404, "not_found");
    await refused(chooseUnit("each", [TEA], SES_ADMIN_SPEC), 404, "not_found");
    await refused(h.get(setup(), SES_ADMIN_SPEC), 404, "not_found");
    await refused(h.get(`${setup()}/products`, SES_ADMIN_SPEC), 404, "not_found");
    // One product that is not the tenant's: nothing is written for the others.
    await refused(askAgain([TEA, MILK]), 404, "not_found");
    await refused(chooseUnit("each", [TEA, MILK]), 404, "not_found");
    expect((await db(`SELECT 1 FROM erpnext_item_setup_products`)).rows).toEqual([]);
  });

  /** 500 characters in 996 UTF-16 units. */
  const LONG_NAME = `Milk${"🥛".repeat(496)}`;
  it("pages by name, and refuses a cursor or a filter it does not know", async () => {
    if (skip()) return;
    await db(`INSERT INTO tenant_products (id, tenant_id, name, tax_category, created_by, updated_by) VALUES ($1, $2, $4, 'standard', $3, $3)`, [
      MILK,
      TENANT_A,
      ACTOR_A,
      LONG_NAME,
    ]);
    const first = await list({ page_size: 1, status: "waiting" });
    const second = await list({ page_size: 1, status: "waiting", cursor: first.nextCursor! });
    expect([...first.items, ...second.items].map((p) => p["name"])).toEqual([LONG_NAME, "Tea"]);
    expect(second.nextCursor).toBeNull();
    expect((await list({ status: "linked" })).items).toEqual([]);
    for (const query of [{ cursor: "x" }, { reason: "unit_unknown" }, { status: "lost" }, { tenant_id: TENANT_A }]) {
      await refused(h.get(`${setup()}/products`, SES_OWNER_ALL, query as Record<string, string>), 400, "validation_error");
    }
  });
});

// RTV-149: ERPNext went back to an older copy, so an Item made since is missing there while Backend-Core still links it.
describe("after an ERPNext restore", () => {
  const createdTea = async (): Promise<void> => {
    await answer(await readyToCreate(), (l) => own(l));
    expect(await stand()).toBe("linked");
    expect(await pull()).toBeNull();
  };

  it("asks again for a created Item, with its own code and unit, and keeps the one link", async () => {
    if (skip()) return;
    await createdTea();
    const before = await links();
    // Edited since: the Item is made again as it was made the first time.
    await db(`UPDATE tenant_products SET name = 'Green tea' WHERE id = $1`, [TEA]);
    await askAgain().expect(204);
    expect(await stand()).toBe("ready");
    const wanted = await pull();
    expect(wanted).toMatchObject({ kind: "create", lines: [{ productRef: TEA, name: "Tea", itemCode: `RT-${TEA}`, unit: { name: "each" } }] });
    await answer(wanted, (l) => own(l));
    expect(await links()).toEqual(before);
    expect(await stand()).toBe("linked");
    expect(await pull()).toBeNull();
  });

  it("takes an Item that survived as it is", async () => {
    if (skip()) return;
    await createdTea();
    await askAgain().expect(204);
    await answer(await pull(), (l) => own(l, false));
    expect(await stand()).toBe("linked");
    expect(await pull()).toBeNull();
  });

  it.each<[string, (l: Line) => object]>([
    ["the code is there without its reference", () => ({ result: "held", reason: "item_code_taken" })],
    ["the code is found by its barcode", (l) => byBarcode(`rt-${l.productRef}`)],
  ])("counts the Item as back when %s", async (_, of) => {
    if (skip()) return;
    await createdTea();
    await askAgain().expect(204);
    await answer(await pull(), of);
    expect(await stand()).toBe("linked");
    expect(await pull()).toBeNull();
  });

  it.each<[string, (l: Line) => object, string]>([
    ["ERPNext refuses it", () => ({ result: "held", reason: "no_item_group" }), "no_item_group"],
    ["another Item has its barcode", () => byBarcode("OTHER"), "item_code_taken"],
    [
      "an older Item still holds the product's reference",
      () => ({ result: "own_item", createdNow: false, item: facts({ itemCode: "OLD", itemProductRef: TEA }) }),
      "item_code_taken",
    ],
  ])("tells a person when %s, and asks again when told to", async (_, of, reason) => {
    if (skip()) return;
    await createdTea();
    await askAgain().expect(204);
    await answer(await pull(), of);
    expect(await stand()).toBe(`needs_decision:${reason}`);
    expect(await links()).toMatchObject([{ erpnext_item_ref: `RT-${TEA}`, state: "confirmed" }]);
    expect(await pull()).toBeNull();
    await askAgain().expect(204);
    await answer(await pull(), (l) => own(l));
    expect(await stand()).toBe("linked");
  });

  it("keeps asking for a product that was not reached", async () => {
    if (skip()) return;
    await createdTea();
    await askAgain().expect(204);
    await answer(await pull(), () => ({ result: "not_reached" }));
    expect((await pull())!.lines).toMatchObject([{ itemCode: `RT-${TEA}` }]);
  });

  it("creates nothing again without the approval", async () => {
    if (skip()) return;
    await createdTea();
    await approve(false).expect(200);
    await askAgain().expect(204);
    expect(await pull()).toBeNull();
    await approve().expect(200);
    expect(await pull()).toMatchObject({ kind: "create" });
  });

  it.each<[string, () => Promise<unknown>]>([
    ["linked under another code", () => db(`UPDATE erpnext_item_map SET erpnext_item_ref = 'TEA' WHERE tenant_product_id = $1`, [TEA])],
    ["made with no unit recorded", () => db(`UPDATE erpnext_item_setup_products SET product = jsonb_set(product, '{units}', '[]') WHERE product_id = $1`, [TEA])],
    ["made with units that differ", () => db(`UPDATE erpnext_item_setup_products SET product = jsonb_set(product, '{units}', '["each", "Box"]') WHERE product_id = $1`, [TEA])],
  ])("never sends a request the Connector cannot read, for an Item %s", async (_, change) => {
    if (skip()) return;
    await createdTea();
    await change();
    await askAgain().expect(204);
    expect(await pull()).toBeNull();
    expect(await stand()).toBe("linked");
  });

  it.each<[string, object, string]>([
    ["disabled", { disabled: true }, "item_not_usable"],
    ["without batches it needs", { hasBatchNo: true }, "tracking_differs"],
    ["another product's", { itemProductRef: MILK }, "item_linked_elsewhere"],
  ])("does not count the linked code as back when its Item is %s", async (_, over, reason) => {
    if (skip()) return;
    await createdTea();
    await askAgain().expect(204);
    await answer(await pull(), (l) => ({
      result: "candidates",
      more: false,
      candidates: [{ matchedBy: ["barcode"], item: facts({ itemCode: l.itemCode, ...over }) }],
    }));
    expect(await stand()).toBe(`needs_decision:${reason}`);
  });

  it("counts an Item as back although another product was linked to its code by hand", async () => {
    if (skip()) return;
    await createdTea();
    await db(
      `INSERT INTO erpnext_item_map (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
       VALUES (gen_random_uuid(), $1, $2, $3, 'confirmed', 'manual', $4, now())`,
      [TENANT_A, PRODUCT_A_ACTIVE, `RT-${TEA}`, ACTOR_A],
    );
    try {
      await askAgain().expect(204);
      await answer(await pull(), (l) => own(l));
      expect(await stand()).toBe("linked");
    } finally {
      await db(`DELETE FROM erpnext_item_map WHERE tenant_product_id = $1 AND erpnext_item_ref = $2`, [PRODUCT_A_ACTIVE, `RT-${TEA}`]);
    }
  });
});
