/**
 * RTV-128 — `erp-restore-reoffer` against real Postgres, as the NOBYPASSRLS `app_test` role, through the real
 * Connector feed and ack:
 *
 *   - list changes nothing;
 *   - apply offers exactly the sales and returns posted since the chosen time, in their original order, and
 *     nothing else of this company or another one;
 *   - the feed serves them past the Connector's cursor, and the ack stores the document the Connector answers with,
 *     whether that is the surviving invoice or a new one;
 *   - the stock effects follow (confirmed, pending, confirmed) and no stock movement changes;
 *   - a posted document of another kind, or a changed count, refuses the whole run.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { connectFromEnv } from "../../src/cli/erp-restore-reoffer";
import { EXIT, runRestoreReofferCli } from "../../src/cli/erp-restore-reoffer/cli";
import { ErpnextPostingService } from "../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import { APP_ROLE_NAME, APP_ROLE_PASSWORD } from "../_helpers/postgres-container";
import { ACTOR_A, PRODUCT_A_ACTIVE, STORE_A_X, TENANT_A, TENANT_B } from "../catalog/__support__/isolation-harness";
import { usePostingStatusEnv } from "../catalog/erpnext-posting/__support__/posting-status-env";
import { POST_A_PENDING, POST_A_REVERSAL, POST_B_POSTED } from "../catalog/erpnext-posting/__support__/seed-posting-status";
import { SALES_SOURCE_SYSTEM, SALE_A_X } from "../catalog/sales/__support__/seed-sales";

const pg = usePostingStatusEnv("RTV-128 erp-restore-reoffer");
const OLD = "0a000000-0000-7000-8000-00000e128a01";
const PAYMENT = "0a000000-0000-7000-8000-00000e128a02";
const EFFECT = "0a000000-0000-7000-8000-00000e128e01";
const RESTORE_POINT = "2026-06-01T00:00:00Z";
const doc = (name: string): string => JSON.stringify({ doctype: "Sales Invoice", name });

interface Row {
  id: string;
  status: string;
  document_ref: string | null;
  posted_at: Date | null;
  sequence: string;
  retry_count: number;
}
async function rows(tenant = TENANT_A): Promise<Row[]> {
  const r = await pg.env().admin.query<Row>(
    `SELECT id, status, document_ref, posted_at, sequence::text, retry_count
       FROM erpnext_posting_status WHERE tenant_id = $1 ORDER BY sequence`,
    [tenant],
  );
  return r.rows;
}
const byId = async (id: string, tenant = TENANT_A): Promise<Row> => (await rows(tenant)).find((r) => r.id === id)!;

/** The state just after ERPNext went back to its backup: one old invoice, then a sale and a return posted since. */
beforeEach(async () => {
  if (pg.skipped()) return;
  const a = pg.env().admin;
  await a.query(`DELETE FROM inventory_effect_integration WHERE effect_id = $1`, [EFFECT]);
  await a.query(`DELETE FROM erpnext_posting_status WHERE id = ANY($1::uuid[])`, [[OLD, PAYMENT]]);
  await a.query(`INSERT INTO users (id, email) VALUES ($1, 'rtv128-operator@example.test') ON CONFLICT DO NOTHING`, [ACTOR_A]);
  // The sale resolves for the feed: a confirmed ERPNext Item and the store's warehouse.
  await a.query(`UPDATE sale_lines SET tenant_product_ref = $1 WHERE sale_id = $2`, [PRODUCT_A_ACTIVE, SALE_A_X]);
  await a.query(
    `INSERT INTO erpnext_item_map
       (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     VALUES (gen_random_uuid(), $1, $2, 'ERP-ITEM-128', 'confirmed', 'manual', $3, now()) ON CONFLICT DO NOTHING`,
    [TENANT_A, PRODUCT_A_ACTIVE, ACTOR_A],
  );
  await a.query(
    `INSERT INTO erpnext_warehouse_map (id, tenant_id, store_id, purpose, erpnext_warehouse_ref, set_by, version)
     VALUES (gen_random_uuid(), $1, $2, 'stock', 'ERP-WH-128', $3, 1) ON CONFLICT DO NOTHING`,
    [TENANT_A, STORE_A_X, ACTOR_A],
  );
  await a.query(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status, document_ref, posted_at)
     VALUES ($1, $2, $3, $4, 'sale_post', $1, $5, 'sale-old', $6, 'posted', $7, '2026-05-31T23:59:59Z')`,
    [OLD, TENANT_A, STORE_A_X, SALE_A_X, SALES_SOURCE_SYSTEM, "c".repeat(64), doc("SINV-1")],
  );
  for (const [id, name, at] of [[POST_A_PENDING, "SINV-2", "2026-06-01T08:00:00Z"], [POST_A_REVERSAL, "SINV-3", "2026-06-01T07:00:00Z"]]) {
    await a.query(
      `UPDATE erpnext_posting_status SET status = 'posted', document_ref = $2, posted_at = $3, retry_count = 2 WHERE id = $1`,
      [id, doc(name!), at],
    );
  }
  await a.query(
    `INSERT INTO stock_movements
       (id, tenant_id, store_id, movement_type, quantity, stocking_unit, tenant_product_ref, source_system, external_id,
        occurred_at, created_by, origin, event_type, event_ref_id, stock_location_id, inventory_status)
     VALUES ($1, $2, $3, 'outbound', '-1.0000', 'ea', $4, $5, 'sale_line:rtv128', now(), $6, 'retail', 'sale', $7,
             (SELECT id FROM stock_locations WHERE store_id = $3::uuid AND kind = 'primary'), 'sellable')
     ON CONFLICT DO NOTHING`,
    [EFFECT, TENANT_A, STORE_A_X, PRODUCT_A_ACTIVE, SALES_SOURCE_SYSTEM, ACTOR_A, SALE_A_X],
  );
  await a.query(
    `INSERT INTO inventory_effect_integration (effect_id, tenant_id, state, posting_status_id, erp_document_ref, erp_confirmed_at)
     VALUES ($1, $2, 'confirmed', $3, $4, '2026-06-01T08:00:00Z')`,
    [EFFECT, TENANT_A, POST_A_PENDING, doc("SINV-2")],
  );
});

async function cli(command: string, rest: string[] = [], log = ""): Promise<{ code: number; body: Record<string, unknown> }> {
  const lines: string[] = [];
  const code = await runRestoreReofferCli([command, "--tenant", TENANT_A, "--since", RESTORE_POINT, "--json", ...rest], {
    out: (l) => lines.push(l),
    now: () => new Date(),
    readLog: () => log,
    connect: connectFromEnv({ DATABASE_URL: pg.env().uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }),
  });
  return { code, body: JSON.parse(lines[0]!) as Record<string, unknown> };
}
const apply = (count = 2, ...more: string[]) => cli("apply", ["--actor", ACTOR_A, "--expect", String(count), "--reason", "RTV-128 drill", ...more]);
const refs = (body: Record<string, unknown>): string[] => (body["rows"] as { workItemRef: string }[]).map((r) => r.workItemRef);

describe("erp-restore-reoffer", () => {
  it("list shows the window in posting order and changes nothing", async () => {
    if (pg.skipped()) return;
    const before = await rows();
    const { code, body } = await cli("list");
    expect(code).toBe(EXIT.ok);
    expect(refs(body)).toEqual([POST_A_PENDING, POST_A_REVERSAL]);
    expect(await rows()).toEqual(before);
  });

  it("list compares with the ERPNext log in both directions", async () => {
    if (pg.skipped()) return;
    const log = [`${SALES_SOURCE_SYSTEM}\tsale-old\tSINV-1`, `${SALES_SOURCE_SYSTEM}\t${POST_A_REVERSAL}\tSINV-3`, `${SALES_SOURCE_SYSTEM}\tsale-lost\tSINV-4`].join("\n");
    const { body } = await cli("list", ["--erp-log", "-"], log);
    expect((body["rows"] as { missingInErp: boolean }[]).map((r) => r.missingInErp)).toEqual([true, false]);
    expect(body["unknownToRetailTower"]).toEqual([{ sourceSystem: SALES_SOURCE_SYSTEM, externalId: "sale-lost", documentName: "SINV-4" }]);
  });

  it("apply offers only the window again, in its original order, past the Connector's cursor", async () => {
    if (pg.skipped()) return;
    const old = await byId(OLD);
    const other = await rows(TENANT_B);
    const cursor = (await rows()).at(-1)!.sequence;

    expect((await apply()).code).toBe(EXIT.ok);

    expect(await byId(OLD)).toEqual(old);
    expect(await rows(TENANT_B)).toEqual(other);
    expect(await byId(POST_B_POSTED, TENANT_B)).toMatchObject({ status: "posted" });
    const again = (await rows()).filter((r) => BigInt(r.sequence) > BigInt(cursor));
    expect(again.map((r) => r.id)).toEqual([POST_A_PENDING, POST_A_REVERSAL]);
    for (const r of again) expect(r).toMatchObject({ status: "pending", document_ref: null, posted_at: null, retry_count: 0 });
    const page = await new ErpnextPostingService(pg.env().app).pullPostings({ tenantId: TENANT_A, since: cursor, limit: 10 } as never);
    expect(page.items.map((i) => i.workItemRef)).toEqual([POST_A_PENDING, POST_A_REVERSAL]);
  });

  it("the ack then stores whichever invoice the Connector answers with, and the stock effect follows", async () => {
    if (pg.skipped()) return;
    const effect = async () =>
      (await pg.env().admin.query(`SELECT state, erp_document_ref, state_reason FROM inventory_effect_integration WHERE effect_id = $1`, [EFFECT])).rows[0];
    const movements = async () => (await pg.env().admin.query(`SELECT * FROM stock_movements ORDER BY id`)).rows;
    const before = await movements();

    await apply();
    expect(await effect()).toEqual({ state: "pending", erp_document_ref: null, state_reason: "erp_restored" });

    const ack = (workItemRef: string, name: string) =>
      new ErpnextPostingService(pg.env().app).ackOutcome({
        tenantId: TENANT_A, workItemRef, outcome: "posted", documentRef: { doctype: "Sales Invoice", name },
      });
    // ERPNext's counter went back with the backup, so the return now holds the name the sale had before.
    await ack(POST_A_PENDING, "SINV-3");
    await ack(POST_A_REVERSAL, "SINV-2");
    expect((await byId(POST_A_PENDING)).document_ref).toBe(doc("SINV-3"));
    expect((await byId(POST_A_REVERSAL)).document_ref).toBe(doc("SINV-2"));
    expect(await effect()).toMatchObject({ state: "confirmed", erp_document_ref: doc("SINV-3") });
    expect(await movements()).toEqual(before);
  });

  it("writes one audit row per posting, with the document it named before", async () => {
    if (pg.skipped()) return;
    const audits = async () =>
      (await pg.env().admin.query<{ target_id: string; actor_user_id: string; metadata: Record<string, unknown> }>(
        `SELECT target_id, actor_user_id, metadata FROM audit_events WHERE action = 'erpnext.posting.erp_restore_reoffer' ORDER BY target_id, occurred_at`,
      )).rows;
    const before = (await audits()).length;
    await cli("list");
    expect(await audits()).toHaveLength(before);
    await apply();
    const added = (await audits()).filter((a) => a.target_id === POST_A_PENDING).at(-1)!;
    expect(await audits()).toHaveLength(before + 2);
    expect(added).toMatchObject({ actor_user_id: ACTOR_A, metadata: { previousDocumentRef: doc("SINV-2"), reason: "RTV-128 drill" } });
  });

  it("refuses, changing nothing, when the count is not the one that was listed", async () => {
    if (pg.skipped()) return;
    const before = await rows();
    const { code, body } = await apply(3);
    expect(code).toBe(EXIT.refused);
    expect(body).toMatchObject({ outcome: "refused", reason: "count_changed" });
    expect(await rows()).toEqual(before);
  });

  it("refuses, changing nothing, when a document of another kind was posted in the window", async () => {
    if (pg.skipped()) return;
    await pg.env().admin.query(
      `INSERT INTO erpnext_posting_status
         (id, tenant_id, kind, source_ref_id, source_system, external_id, payload_hash, status, document_ref, posted_at)
       VALUES ($1, $2, 'supplier_payment', $1, 'retail_tower', 'supplier_payment:rtv128', $3, 'posted', $4, '2026-06-01T09:00:00Z')`,
      [PAYMENT, TENANT_A, "d".repeat(64), JSON.stringify({ doctype: "Payment Entry", name: "PE-1" })],
    );
    const before = await rows();
    const { code, body } = await apply();
    expect(code).toBe(EXIT.refused);
    expect(body).toMatchObject({ outcome: "refused", reason: "other_kinds", otherKinds: [{ kind: "supplier_payment", count: 1 }] });
    expect(await rows()).toEqual(before);

    // Once the operator says those documents were dealt with by hand, the sales go; the payment stays as it is.
    const accepted = await apply(2, "--others-done");
    expect(accepted).toMatchObject({ code: EXIT.ok, body: { outcome: "reoffered", otherKinds: [{ kind: "supplier_payment", count: 1 }] } });
    expect((await rows()).filter((r) => r.id === PAYMENT)).toEqual(before.filter((r) => r.id === PAYMENT));
  });

  it("a second apply finds nothing left to offer", async () => {
    if (pg.skipped()) return;
    await apply();
    const before = await rows();
    expect(await apply(0)).toMatchObject({ code: EXIT.ok, body: { rows: [] } });
    expect(await rows()).toEqual(before);
  });

  it("treats a posted row without a posting time as inside the window", async () => {
    if (pg.skipped()) return;
    await pg.env().admin.query(`UPDATE erpnext_posting_status SET posted_at = NULL WHERE id = $1`, [OLD]);
    expect(refs((await cli("list")).body)).toContain(OLD);
  });
});

// RTV-149: which linked Items the restored ERPNext lost, and a new question only for those Retail Tower can make.
describe("erp-restore-reoffer items", () => {
  async function items(list: string, rest: string[] = []): Promise<Record<string, unknown>> {
    const lines: string[] = [];
    await runRestoreReofferCli(["items", "--tenant", TENANT_A, "--erp-items", "-", "--json", ...rest], {
      out: (l) => lines.push(l),
      now: () => new Date(),
      readLog: () => `item_code\n${list}`,
      connect: connectFromEnv({ DATABASE_URL: pg.env().uriFor(APP_ROLE_NAME, APP_ROLE_PASSWORD) }),
    });
    return JSON.parse(lines[0]!) as Record<string, unknown>;
  }
  const wish = async (): Promise<unknown[]> =>
    (await pg.env().admin.query(`SELECT asked_by::text FROM erpnext_item_setup_products WHERE tenant_id = $1`, [TENANT_A])).rows;
  const source = (value: string): Promise<unknown> =>
    pg.env().admin.query(`UPDATE erpnext_item_map SET suggestion_source = $3 WHERE tenant_id = $1 AND tenant_product_id = $2`, [
      TENANT_A,
      PRODUCT_A_ACTIVE,
      value,
    ]);

  afterEach(async () => {
    if (pg.skipped()) return;
    await source("manual");
    await pg.env().admin.query(`UPDATE erpnext_item_map SET erpnext_item_ref = 'ERP-ITEM-128' WHERE tenant_id = $1 AND tenant_product_id = $2`, [
      TENANT_A,
      PRODUCT_A_ACTIVE,
    ]);
    await pg.env().admin.query(`DELETE FROM erpnext_item_setup_products WHERE tenant_id = $1`, [TENANT_A]);
  });

  it("finds nothing when ERPNext has the code, whatever its case", async () => {
    if (pg.skipped()) return;
    expect(await items("erp-item-128\nother")).toMatchObject({ mode: "off", missing: [] });
  });

  it("leaves a hand-made link to a person", async () => {
    if (pg.skipped()) return;
    const body = await items("other", ["--ask", "--actor", ACTOR_A]);
    expect(body).toMatchObject({ asked: true, missing: [{ productId: PRODUCT_A_ACTIVE, itemCode: "ERP-ITEM-128", canBeMadeAgain: false }] });
    expect(await wish()).toEqual([]);
  });

  it("asks again for an Item Retail Tower made, only with --ask, and audits it", async () => {
    if (pg.skipped()) return;
    await source("created");
    // Its own code, or it could not be made again.
    await pg.env().admin.query(`UPDATE erpnext_item_map SET erpnext_item_ref = 'RT-' || tenant_product_id WHERE tenant_id = $1 AND tenant_product_id = $2`, [
      TENANT_A,
      PRODUCT_A_ACTIVE,
    ]);
    await pg.env().admin.query(
      `INSERT INTO erpnext_item_setup_products (tenant_id, product_id, outcome, product, candidates, checked_at)
       SELECT tenant_id, id, 'linked', jsonb_build_object('trackingMode', tracking_mode, 'expiryRequired', expiry_required, 'units', jsonb_build_array('each')), '[]', now()
         FROM tenant_products WHERE id = $1`,
      [PRODUCT_A_ACTIVE],
    );
    expect(await items("other")).toMatchObject({ asked: false, missing: [{ canBeMadeAgain: true }] });
    expect(await wish()).toEqual([{ asked_by: null }]);
    await items("other", ["--ask", "--actor", ACTOR_A]);
    expect(await wish()).toEqual([{ asked_by: ACTOR_A }]);
    const audit = await pg.env().admin.query(
      `SELECT actor_user_id::text AS actor, metadata FROM audit_events WHERE tenant_id = $1 AND action = 'erpnext_item_setup.asked_again'`,
      [TENANT_A],
    );
    expect(audit.rows.at(-1)).toEqual({ actor: ACTOR_A, metadata: { product_ids: [PRODUCT_A_ACTIVE], cause: "erpnext_restore" } });
  });
});
