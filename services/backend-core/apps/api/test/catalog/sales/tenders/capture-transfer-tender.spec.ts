/**
 * RTV-170: `mobile_wallet` and `instapay` sale tenders, end to end against a
 * real RLS-forced Postgres (the capture harness). Migration 0200.
 *   - gate off (the default): 400, and nothing is recorded;
 *   - gate on: recorded and read back with the reference, valid against
 *     `Sale` in sales.yaml; a replay is the same sale, a changed reference a 409;
 *   - the posting feed carries both methods, valid against posting-feed.yaml;
 *   - a credit void mirrors the wallet tender, and refuses cash in its place.
 */
import { resolve } from "node:path";

import { runWithTenantContext } from "@data-pulse-2/db";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";

import { buildWorkItem } from "../../../../src/erp-sync/erpnext-posting/posting-work-item.projection";
import { loadOpenApiContracts } from "../../../../src/openapi/loader";
import {
  captureBody,
  idempKey,
  PRODUCT_A_ACTIVE,
  resetHarness,
  startCaptureHarness,
  stopCaptureHarness,
  STORE_A_X,
  TENANT_A,
  type HarnessHandle,
} from "../capture/__capture-harness";
import { APPROVER_MANAGER, APPROVER_OWNER, APPROVER_TENANT_ADMIN } from "../__support__/void-approval-fixture";

const TENDERS_FLAG = "POS_SALE_TENDERS_ENABLED";
const TRANSFER_FLAG = "POS_SALE_TRANSFER_TENDER_ENABLED";
const h: HarnessHandle = { harness: null, dockerSkipped: false };
const PAYER = "01700000-0000-7000-8000-00000000a0a2";

const OPENAPI = resolve(__dirname, "..", "..", "..", "..", "..", "..", "packages", "contracts", "openapi");

function validator(dir: string, id: string, schema: string): ValidateFunction {
  const contract = loadOpenApiContracts({ dir: resolve(OPENAPI, dir) }).find((c) => c.id === id);
  if (!contract) throw new Error(`${dir}/${id} not found`);
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...(contract.document as object), $id: id });
  return ajv.compile({ $ref: `${id}#/components/schemas/${schema}` });
}
const validateSale = validator("pos-sales", "sales", "Sale");
const validateReversal = validator("pos-sales", "sales", "CreditSaleReversal");
const validateFeedTender = validator("erpnext-connector", "posting-feed", "SaleTender");

function expectValid(validate: ValidateFunction, value: unknown): void {
  validate(value);
  expect(validate.errors ?? []).toEqual([]);
}

const admin = () => h.harness!.env.admin;
const skip = (): boolean => h.dockerSkipped || !h.harness;

beforeAll(async () => {
  Object.assign(h, await startCaptureHarness());
  if (!h.harness) return;
  await admin().query(
    `INSERT INTO erpnext_item_map
       (id, tenant_id, tenant_product_id, erpnext_item_ref, state, suggestion_source, confirmed_by, confirmed_at)
     VALUES (gen_random_uuid(), $1, $2, 'ERP-ITEM-RTV170', 'confirmed', 'manual', $3, now())
     ON CONFLICT DO NOTHING`,
    [TENANT_A, PRODUCT_A_ACTIVE, "01900000-0000-7000-8000-0000000be170"],
  );
  await admin().query(
    `INSERT INTO payer_account (id, tenant_id, store_id, category, display_name, external_ref, status)
     VALUES ($1, $2, $3, 'corporate', 'RTV-170 corp', 'CUST-170', 'active')`,
    [PAYER, TENANT_A, STORE_A_X],
  );
}, 180_000);
afterAll(async () => {
  await stopCaptureHarness(h);
}, 60_000);
beforeEach(() => {
  resetHarness(h);
  process.env[TENDERS_FLAG] = "true";
  process.env[TRANSFER_FLAG] = "true";
});
afterEach(async () => {
  delete process.env[TENDERS_FLAG];
  delete process.env[TRANSFER_FLAG];
  if (!h.harness) return;
  const sales = "SELECT id FROM sales WHERE source_system = 'pos-1'";
  for (const sql of [
    `DELETE FROM sale_credit_reversal_tenders`,
    `DELETE FROM sale_credit_reversals`,
    `DELETE FROM sale_approval_uses`,
    `DELETE FROM sale_voids WHERE sale_id IN (${sales})`,
    `DELETE FROM sale_responsibilities WHERE sale_id IN (${sales})`,
    `DELETE FROM sale_tenders WHERE sale_id IN (${sales})`,
    `DELETE FROM sale_lines WHERE sale_id IN (${sales})`,
    `DELETE FROM sales WHERE source_system = 'pos-1'`,
    `DELETE FROM outbox_events`,
  ]) {
    await admin().query(sql);
  }
});

let keySeq = 0;
const post = (path: string, body: Record<string, unknown>) =>
  h.harness!.http().post(path).set("Idempotency-Key", idempKey(`rtv170k${(keySeq += 1)}`)).send(body);
const capture = (body: Record<string, unknown>) => post("/api/pos/v1/sales", body);

// captureBody() posts posTotal 12.5000.
const SPLIT = [
  { method: "cash", amount: "2.5" },
  { method: "mobile_wallet", amount: "4", reference: "4821AB" },
  { method: "instapay", amount: "6" },
];
const STORED = [
  { method: "cash", amount: "2.5000" },
  { method: "instapay", amount: "6.0000" },
  { method: "mobile_wallet", amount: "4.0000", reference: "4821AB" },
];

describe("RTV-170: capture", () => {
  it("is a 400 while the gate is off, and nothing is recorded", async () => {
    if (skip()) return;
    delete process.env[TRANSFER_FLAG];
    for (const method of ["mobile_wallet", "instapay"]) {
      const res = await capture(captureBody({ externalId: `rtv170-off-${method}`, tenders: [{ method, amount: "12.5" }] }));
      expect(res.status).toBe(400);
    }
    const n = await admin().query(`SELECT 1 FROM sales WHERE external_id LIKE 'rtv170-off-%'`);
    expect(n.rows).toHaveLength(0);
  });

  it("records a split and reads it back, valid against the contract", async () => {
    if (skip()) return;
    const res = await capture(captureBody({ externalId: "rtv170-split", tenders: SPLIT }));
    expect(res.status).toBe(201);
    expect(res.body.tenders).toEqual(STORED);
    expectValid(validateSale, res.body);
    const read = await h.harness!.http().get(`/api/pos/v1/sales/${res.body.saleRef}`);
    expect(read.status).toBe(200);
    expect(read.body.tenders).toEqual(STORED);
  });

  it("still requires the tenders to add up to the sale", async () => {
    if (skip()) return;
    const res = await capture(
      captureBody({ externalId: "rtv170-sum", tenders: [{ method: "instapay", amount: "12.4999" }] }),
    );
    expect({ status: res.status, code: res.body.error?.code }).toEqual({ status: 422, code: "sale_tender_mismatch" });
  });

  it("a replay is the same sale; a changed reference is a 409", async () => {
    if (skip()) return;
    const body = (reference: string) =>
      captureBody({ externalId: "rtv170-replay", tenders: [{ method: "mobile_wallet", amount: "12.5", reference }] });
    const first = await capture(body("AB12"));
    expect(first.status).toBe(201);
    const again = await capture(body("AB12"));
    expect(again.status).toBe(200);
    expect(again.body.saleRef).toBe(first.body.saleRef);
    expect((await capture(body("AB13"))).status).toBe(409);
  });
});

describe("RTV-170: posting feed", () => {
  it("the sale carries both methods and the reference, valid against the feed contract", async () => {
    if (skip()) return;
    const cap = await capture(
      captureBody({
        externalId: "rtv170-feed",
        posTotal: "9.0000",
        lines: [
          {
            lineName: "Mapped widget",
            unitPrice: "3.0000",
            currencyCode: "USD",
            quantity: "3",
            lineAmount: "9.0000",
            unit: "ea",
            tenantProductRef: PRODUCT_A_ACTIVE,
          },
        ],
        tenders: [
          { method: "instapay", amount: "4" },
          { method: "mobile_wallet", amount: "5", reference: "Q7" },
        ],
      }),
    );
    expect(cap.status).toBe(201);
    const saleRef = cap.body.saleRef as string;
    const item = await runWithTenantContext(h.harness!.env.app, { tenantId: TENANT_A, isPlatformAdmin: false }, (client) =>
      buildWorkItem(client, {
        id: "01900000-0000-7000-8000-0000000b7170",
        kind: "sale_post",
        saleId: saleRef,
        sourceRefId: saleRef,
        sourceSystem: "pos-1",
        externalId: "rtv170-feed",
        payloadHash: "a".repeat(64),
        sequence: "1",
      }),
    );
    expect(item!.sale.tenders).toEqual([
      { method: "instapay", amount: "4.0000" },
      { method: "mobile_wallet", amount: "5.0000", reference: "Q7" },
    ]);
    for (const tender of item!.sale.tenders!) expectValid(validateFeedTender, tender);
  });
});

describe("RTV-170: credit void of a sale part-paid by wallet", () => {
  async function creditSale(externalId: string): Promise<string> {
    const guard = h.harness!.contextGuard;
    guard.userId = APPROVER_MANAGER;
    const res = await capture(
      captureBody({
        externalId,
        tenders: [{ method: "mobile_wallet", amount: "2.5", reference: "W1" }],
        responsibilities: [{ payerRef: PAYER, amount: "10", sequence: 1 }],
      }),
    );
    guard.userId = APPROVER_TENANT_ADMIN;
    expect(res.status).toBe(201);
    return res.body.saleRef as string;
  }

  async function voidWith(saleRef: string, approvalId: string, refundTenders: unknown[]) {
    const r = await admin().query<{ amount: string; day: string }>(
      `SELECT pos_total::text AS amount, business_date::text AS day FROM sales WHERE id = $1`,
      [saleRef],
    );
    return post(`/api/pos/v1/sales/${saleRef}/credit-reversals`, {
      sourceSystem: "pos-1",
      externalId: `evt-${approvalId}`,
      kind: "void",
      refundTenders,
      reason: "customer cancelled the order",
      businessDate: r.rows[0]!.day,
      approval: {
        approvalId,
        action: "sale.void",
        saleRef,
        amount: r.rows[0]!.amount,
        requesterUserId: APPROVER_TENANT_ADMIN,
        approverUserId: APPROVER_OWNER,
        policyVersion: "rt114-2026-10-07",
        approvedAt: new Date().toISOString(),
      },
    });
  }

  it("mirrors the wallet tender with its own refund reference", async () => {
    if (skip()) return;
    const saleRef = await creditSale("rtv170-cv-1");
    const res = await voidWith(saleRef, "01700000-0000-7000-8000-00000000c001", [
      { method: "mobile_wallet", amount: "2.5", reference: "R9" },
    ]);
    expect(res.status).toBe(201);
    expectValid(validateReversal, res.body);
    expect(res.body.refundTenders).toEqual([{ method: "mobile_wallet", amount: "2.5000", reference: "R9" }]);
  });

  it("refuses cash, or the other phone method, in its place", async () => {
    if (skip()) return;
    const saleRef = await creditSale("rtv170-cv-2");
    for (const [i, method] of ["cash", "instapay"].entries()) {
      const res = await voidWith(saleRef, `01700000-0000-7000-8000-00000000d00${i}`, [{ method, amount: "2.5" }]);
      expect({ status: res.status, code: res.body.error?.code }).toEqual({
        status: 422,
        code: "credit_reversal_refund_mismatch",
      });
    }
  });
});
