/**
 * RTV-112 — the void and return of a credit sale on the posting feed
 * (`erpnext-connector/posting-feed.yaml` 1.27.0-draft), against a real
 * RLS-forced Postgres through the real `ErpnextPostingService`:
 *
 *   - switched off (the default), the feed offers none of them and holds the
 *     sale that has one;
 *   - switched on, the sale is offered; its reversals only once it is posted,
 *     re-headed then, with `reversalOf.receivableAdjustment`;
 *   - a sale that needs reconciliation closes its waiting reversals;
 *   - two returns that pay nothing out sit on one page;
 *   - the re-head script offers what was held before the switch.
 *
 * Docker policy mirrors posting-feed.spec: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";

import { ErpnextPostingService } from "../../../../src/erp-sync/erpnext-posting/erpnext-posting.service";
import type { PostingWorkItem } from "../../../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import { loadOpenApiContracts } from "../../../../src/openapi/loader";
import { applyAllUpAndCreateAppRole, startPgEnv, stopPgEnv, type PgTestEnv } from "../../../_helpers/postgres-container";
import { ACTOR_A, seedCatalogIsolationFixture, STORE_A_X, TENANT_A } from "../../__support__/isolation-harness";

const RESPONSIBILITIES = "ERPNEXT_FEED_RESPONSIBILITIES_ENABLED";
const REVERSALS = "ERPNEXT_FEED_CREDIT_REVERSALS_ENABLED";
const PAYER = "0a000000-0000-7000-8000-0000000112a1";

let env: PgTestEnv | null = null;
let skip = false;

const FEED_DIR = resolve(__dirname, "..", "..", "..", "..", "..", "..", "packages", "contracts", "openapi", "erpnext-connector");

function workItemValidator(): ValidateFunction {
  const contract = loadOpenApiContracts({ dir: FEED_DIR }).find((c) => c.id === "posting-feed");
  if (!contract) throw new Error("erpnext-connector/posting-feed.yaml not found");
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...(contract.document as object), $id: "feed" });
  return ajv.compile({ $ref: "feed#/components/schemas/PostingWorkItem" });
}
const validateWorkItem = workItemValidator();

function expectValid(item: PostingWorkItem): void {
  validateWorkItem(item);
  expect(validateWorkItem.errors ?? []).toEqual([]);
}

let seq = 0;
const nextId = (): string => `0a000000-0000-7000-8000-${(0x112000000 + (seq += 1)).toString(16).padStart(12, "0")}`;
const hashOf = (externalId: string): string => createHash("sha256").update(externalId).digest("hex");

interface CreditSale {
  readonly saleId: string;
  readonly lineId: string;
  readonly externalId: string;
  readonly postRef: string;
}

interface Reversal {
  readonly workRef: string;
}

async function seedPosting(sale: Omit<CreditSale, "postRef">, id: string, kind: "sale_post" | "reversal", sourceRefId: string): Promise<void> {
  const a = env!.admin;
  const externalId = kind === "sale_post" ? sale.externalId : `${sale.externalId}-${id.slice(-4)}`;
  await a.query(
    `INSERT INTO erpnext_posting_status
       (id, tenant_id, store_id, sale_id, kind, source_ref_id, source_system, external_id, payload_hash, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pos-112', $7, $8, 'pending')`,
    [id, TENANT_A, STORE_A_X, sale.saleId, kind, sourceRefId, externalId, hashOf(externalId)],
  );
  await a.query(
    `INSERT INTO erpnext_posting_resolution
       (tenant_id, intent_id, resolution_version, sale_line_id, erpnext_item_ref, item_map_id,
        warehouse_ref, warehouse_map_id, resolved_by, payer_external_ref)
     VALUES ($1, $2, 1, $3, 'ERP-ITEM-112', gen_random_uuid(), 'ERP-WH-112', gen_random_uuid(), 'system', 'CUST-112')`,
    [TENANT_A, id, sale.lineId],
  );
  await a.query(`UPDATE erpnext_posting_status SET current_resolution_version = 1 WHERE id = $1`, [id]);
}

/** A full-credit sale of 2 x 5, with its `sale_post` waiting. */
async function seedCreditSale(externalId: string): Promise<CreditSale> {
  const a = env!.admin;
  const saleId = nextId();
  const lineId = nextId();
  await a.query(
    `INSERT INTO sales
       (id, tenant_id, store_id, currency_code, pos_total, occurred_at, business_date,
        source_system, external_id, payload_hash, created_by, responsibility_count)
     VALUES ($1, $2, $3, 'EGP', 10, '2026-12-26T10:00:00Z', '2026-12-26', 'pos-112', $4, $5, $6, 1)`,
    [saleId, TENANT_A, STORE_A_X, externalId, hashOf(externalId), ACTOR_A],
  );
  await a.query(
    `INSERT INTO sale_lines
       (id, sale_id, tenant_id, store_id, line_name, unit_price, currency_code, quantity, line_amount, unit)
     VALUES ($1, $2, $3, $4, 'Widget', 5, 'EGP', 2, 10, 'ea')`,
    [lineId, saleId, TENANT_A, STORE_A_X],
  );
  await a.query(
    `INSERT INTO sale_responsibilities (tenant_id, store_id, sale_id, payer_id, amount, sequence)
     VALUES ($1, $2, $3, $4, 10, 1)`,
    [TENANT_A, STORE_A_X, saleId, PAYER],
  );
  const postRef = nextId();
  await seedPosting({ saleId, lineId, externalId }, postRef, "sale_post", saleId);
  return { saleId, lineId, externalId, postRef };
}

async function seedCreditRow(sale: CreditSale, kind: "void" | "return", id: string, total: number): Promise<void> {
  await env!.admin.query(
    `INSERT INTO sale_credit_reversals
       (tenant_id, store_id, sale_id, kind, void_id, return_id, source_system, external_id, payload_hash,
        business_date, currency_code, reversal_total, refundable_amount, adjustment_amount, payer_id,
        adjustment_ref, actor_user_id, actor_role, reason)
     VALUES ($1, $2, $3, $4, $5, $6, 'pos-112', $7, $8, '2026-12-26', 'EGP', $9, 0, $9, $10,
             gen_random_uuid(), $11, 'tenant_admin', 'customer changed their mind')`,
    [TENANT_A, STORE_A_X, sale.saleId, kind, kind === "void" ? id : null, kind === "return" ? id : null,
      `cr-${id.slice(-6)}`, hashOf(id), total, PAYER, ACTOR_A],
  );
}

async function seedVoid(sale: CreditSale): Promise<Reversal> {
  const voidId = nextId();
  await env!.admin.query(
    `INSERT INTO sale_voids (id, sale_id, tenant_id, store_id, business_date, source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, $4, '2026-12-26', 'pos-112', $5, $6, $7)`,
    [voidId, sale.saleId, TENANT_A, STORE_A_X, `void-${voidId.slice(-6)}`, hashOf(voidId), ACTOR_A],
  );
  await seedCreditRow(sale, "void", voidId, 10);
  const workRef = nextId();
  await seedPosting(sale, workRef, "reversal", voidId);
  return { workRef };
}

/** A return of one unit (5) that takes the whole amount off the debt. */
async function seedReturn(sale: CreditSale, returnSeq: number): Promise<Reversal> {
  const returnId = nextId();
  await env!.admin.query(
    `INSERT INTO sale_returns
       (id, sale_id, tenant_id, store_id, return_seq, business_date, currency_code, return_total,
        source_system, external_id, payload_hash, created_by)
     VALUES ($1, $2, $3, $4, $5, '2026-12-26', 'EGP', 5, 'pos-112', $6, $7, $8)`,
    [returnId, sale.saleId, TENANT_A, STORE_A_X, returnSeq, `ret-${returnId.slice(-6)}`, hashOf(returnId), ACTOR_A],
  );
  await env!.admin.query(
    `INSERT INTO sale_return_lines (tenant_id, store_id, return_id, sale_line_id, quantity, line_amount, tax_amount, returned_quantity_after)
     VALUES ($1, $2, $3, $4, 1, 5, 0, $5)`,
    [TENANT_A, STORE_A_X, returnId, sale.lineId, returnSeq],
  );
  await seedCreditRow(sale, "return", returnId, 5);
  const workRef = nextId();
  await seedPosting(sale, workRef, "reversal", returnId);
  return { workRef };
}

const service = (): ErpnextPostingService => new ErpnextPostingService(env!.app);

async function pull(since: bigint | null = null): Promise<PostingWorkItem[]> {
  return [...(await service().pullPostings({ tenantId: TENANT_A, since, limit: 500 })).items];
}
const refs = (items: readonly PostingWorkItem[]): string[] => items.map((i) => i.workItemRef);

async function ackPosted(workItemRef: string): Promise<void> {
  await service().ackOutcome({
    tenantId: TENANT_A,
    workItemRef,
    outcome: "posted",
    documentRef: { doctype: "Sales Invoice", name: `SINV-${workItemRef.slice(-6)}` },
  });
}

async function rowOf(id: string): Promise<{ status: string; rejection_category: string | null; sequence: bigint }> {
  const r = await env!.admin.query<{ status: string; rejection_category: string | null; sequence: string }>(
    `SELECT status, rejection_category, sequence::text AS sequence FROM erpnext_posting_status WHERE id = $1`,
    [id],
  );
  return { ...r.rows[0]!, sequence: BigInt(r.rows[0]!.sequence) };
}

/** Close every waiting row, so that each test reads only its own. */
async function drain(): Promise<void> {
  await env!.admin.query(
    `UPDATE erpnext_posting_status
        SET status = 'permanently_rejected', rejection_category = 'validation'
      WHERE status = 'pending'`,
  );
}

function switchOn(): void {
  process.env[RESPONSIBILITIES] = "true";
  process.env[REVERSALS] = "true";
}

beforeAll(async () => {
  try {
    env = await startPgEnv();
    await applyAllUpAndCreateAppRole(env);
    await seedCatalogIsolationFixture(env);
    await env.admin.query(
      `INSERT INTO payer_account (id, tenant_id, store_id, category, display_name, external_ref)
       VALUES ($1, $2, NULL, 'credit_customer', 'House', 'CUST-112')`,
      [PAYER, TENANT_A],
    );
  } catch (err) {
    if (process.env["MIGRATION_TEST_ALLOW_SKIP"] === "1") {
      skip = true;
      // eslint-disable-next-line no-console
      console.warn(`[posting-feed-credit-reversals.spec] Docker unavailable: ${String(err)}`);
      return;
    }
    throw err;
  }
}, 240_000);

afterAll(async () => {
  delete process.env[RESPONSIBILITIES];
  delete process.env[REVERSALS];
  if (env) await stopPgEnv(env);
}, 60_000);

afterEach(async () => {
  delete process.env[RESPONSIBILITIES];
  delete process.env[REVERSALS];
  if (!skip) await drain();
});

describe("RTV-112 — switched off", () => {
  it("holds the void and the sale that has it, with credit posting on", async () => {
    if (skip) return;
    process.env[RESPONSIBILITIES] = "true";
    const sale = await seedCreditSale("rtv112-off");
    await seedVoid(sale);
    expect(await pull()).toEqual([]);
  });

  it("does nothing on its own switch while credit posting is off", async () => {
    if (skip) return;
    process.env[REVERSALS] = "true";
    const sale = await seedCreditSale("rtv112-alone");
    await seedVoid(sale);
    expect(await pull()).toEqual([]);
  });
});

describe("RTV-112 — switched on", () => {
  beforeEach(switchOn);

  it("offers the voided sale, then its void once the sale is posted", async () => {
    if (skip) return;
    const sale = await seedCreditSale("rtv112-void");
    const reversal = await seedVoid(sale);

    const before = await pull();
    expect(refs(before)).toEqual([sale.postRef]);
    const cursor = (await rowOf(reversal.workRef)).sequence;

    await ackPosted(sale.postRef);

    const after = await pull(cursor);
    expect(refs(after)).toEqual([reversal.workRef]);
    expect(after[0]!.reversalOf).toMatchObject({
      reversalKind: "void",
      receivableAdjustment: { amount: "10.0000" },
    });
    expect(after[0]!.sale.responsibilities).toEqual([{ payerExternalRef: "CUST-112", amount: "10.0000", sequence: 1 }]);
    expectValid(after[0]!);
  });

  it("builds two returns that pay nothing out on one page, without refundTenders", async () => {
    if (skip) return;
    const sale = await seedCreditSale("rtv112-two-returns");
    const first = await seedReturn(sale, 1);
    const second = await seedReturn(sale, 2);

    await ackPosted(sale.postRef);

    const items = await pull();
    expect(refs(items)).toEqual([first.workRef, second.workRef]);
    for (const item of items) {
      expect(item.reversalOf!.receivableAdjustment!.amount).toBe("5.0000");
      expect(Object.hasOwn(item.reversalOf!, "refundTenders")).toBe(false);
      expectValid(item);
    }
    expect(await pull()).toEqual(items);
  });

  it("gives a waiting void the sale's current mapping when the sale was re-resolved", async () => {
    if (skip) return;
    const sale = await seedCreditSale("rtv112-remapped");
    const reversal = await seedVoid(sale);
    await env!.admin.query(
      `INSERT INTO erpnext_posting_resolution
         (tenant_id, intent_id, resolution_version, sale_line_id, erpnext_item_ref, item_map_id,
          warehouse_ref, warehouse_map_id, resolved_by, payer_external_ref, vat_treatment)
       VALUES ($1, $2, 2, $3, 'ERP-ITEM-NEW', gen_random_uuid(), 'ERP-WH-112', gen_random_uuid(), 'system', 'CUST-112',
               'standard')`,
      [TENANT_A, sale.postRef, sale.lineId],
    );
    await env!.admin.query(`UPDATE erpnext_posting_status SET current_resolution_version = 2 WHERE id = $1`, [sale.postRef]);

    await ackPosted(sale.postRef);

    const items = await pull();
    expect(refs(items)).toEqual([reversal.workRef]);
    expect(items[0]!.sale.lines[0]!.erpnextItemRef.name).toBe("ERP-ITEM-NEW");
    const copied = await env!.admin.query(
      `SELECT vat_treatment FROM erpnext_posting_resolution WHERE intent_id = $1 AND resolution_version = 2`,
      [reversal.workRef],
    );
    expect(copied.rows).toEqual([{ vat_treatment: "standard" }]);
  });

  it("closes the waiting reversals of a sale that needs reconciliation", async () => {
    if (skip) return;
    const sale = await seedCreditSale("rtv112-reconcile");
    const reversal = await seedVoid(sale);

    await service().ackOutcome({
      tenantId: TENANT_A,
      workItemRef: sale.postRef,
      outcome: "permanently_rejected",
      reason: { category: "reconciliation_required", message: "the ERP document differs" },
    });

    expect(await rowOf(reversal.workRef)).toMatchObject({
      status: "permanently_rejected",
      rejection_category: "reconciliation_required",
    });
  });
});

describe("RTV-112 — the re-head script", () => {
  const REHEAD = resolve(__dirname, "..", "..", "..", "..", "..", "..", "docs", "operations", "sql", "sale-credit-reversals-feed-rehead.sql");

  /** As the app role, like the migration owner under FORCE RLS; the psql meta-commands dropped. */
  async function runRehead(): Promise<void> {
    const sql = readFileSync(REHEAD, "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("\\"))
      .join("\n");
    await env!.app.query(sql);
  }

  it("offers again, in order, what was held before the switch", async () => {
    if (skip) return;
    process.env[RESPONSIBILITIES] = "true";
    const waiting = await seedCreditSale("rtv112-rehead-waiting");
    const waitingVoid = await seedVoid(waiting);
    const posted = await seedCreditSale("rtv112-rehead-posted");
    await ackPosted(posted.postRef);
    const first = await seedReturn(posted, 1);
    const second = await seedReturn(posted, 2);
    const cursor = (await rowOf(second.workRef)).sequence;
    const voidBefore = (await rowOf(waitingVoid.workRef)).sequence;

    switchOn();
    expect(await pull(cursor)).toEqual([]);
    await runRehead();

    expect(refs(await pull(cursor))).toEqual([waiting.postRef, first.workRef, second.workRef]);
    expect((await rowOf(waitingVoid.workRef)).sequence).toBe(voidBefore);
  });
});
