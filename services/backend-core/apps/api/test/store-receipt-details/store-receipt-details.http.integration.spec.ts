/**
 * RTV-166 — the store receipt details over HTTP against real Postgres (every migration incl. 0199, the NOBYPASSRLS
 * pool) and the real module graph; only cookie authentication is faked (the RT-387 harness and seed: DEV_X in
 * STORE_A_X, DEV_Y in STORE_A_Y, DEV_B in tenant B).
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import type request from "supertest";

import { StoreReceiptDetailsModule } from "../../src/store-receipt-details/store-receipt-details.module";
import { idempotencyProviders } from "../_helpers/idempotency-providers";
import { scopedHttpHarness } from "../_helpers/scoped-http-harness";
import { STORE_A_X, STORE_A_Y, STORE_B_X, TENANT_A } from "../catalog/__support__/isolation-harness";
import {
  NON_EXISTENT,
  S_DELETED,
  SES_ADMIN_SPEC,
  SES_OWNER_ALL,
  SES_OWNER_SPEC,
} from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import {
  auditRows,
  SES_ADMIN_ALL,
  SES_MANAGER,
  SES_OWNER_B,
  SES_STAFF,
  seedPolicyFixture,
  TOKEN_B,
  TOKEN_X,
  TOKEN_Y,
  USER_ADMIN_ALL,
} from "../cash-variance-policy/__support__/policy-fixture";

const path = (storeId: string): string => `/api/v1/stores/${storeId}/receipt-details`;
const DEVICE_READ = "/api/pos/v1/store/receipt-details";
const CHANGED = "store_receipt_details.changed";

const h = scopedHttpHarness({
  label: "RTV-166 store-receipt-details",
  contractId: "store-receipt-details.openapi",
  module: StoreReceiptDetailsModule,
  seed: seedPolicyFixture,
  providers: idempotencyProviders(),
});
const skip = (): boolean => h.skipped();

let keySeq = 0;
function save(storeId: string, session: string | null, body: object): request.Test {
  keySeq += 1;
  return h.post(path(storeId), session, body).set("Idempotency-Key", `rtv166-key-${String(keySeq).padStart(8, "0")}`);
}

function deviceRead(token: string, headers: Record<string, string> = {}): request.Test {
  let req = h.get(DEVICE_READ, null).set("Authorization", `Bearer ${token}`);
  for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
  return req;
}

const code = (res: request.Response): [number, string | undefined] => [
  res.status,
  (res.body as { error?: { code?: string } }).error?.code,
];

async function revisions(): Promise<number> {
  const r = await h.env().admin.query<{ n: string }>("SELECT count(*)::text AS n FROM store_receipt_detail_revisions");
  return Number(r.rows[0]!.n);
}

const FIRST = { branchName: "Nasr City", branchAddress: "1 Street, Cairo", taxRegistrationId: "123-456-789" };
let current = "";

describe("store receipt details", () => {
  it("answers null before any save, on the till and in the Console", async () => {
    if (skip()) return;
    const device = await deviceRead(TOKEN_X).expect(200);
    h.conforms("DeviceStoreReceiptDetails", device.body);
    expect(device.body).toEqual({ details: null });
    const console_ = await h.get(path(STORE_A_X), SES_OWNER_ALL).expect(200);
    h.conforms("StoreReceiptDetails", console_.body);
    expect(console_.body).toEqual({ storeId: STORE_A_X, current: null });
  });

  it("saves, records the change, and only that store's till reads it", async () => {
    if (skip()) return;
    const before = await deviceRead(TOKEN_X).expect(200);
    const res = await save(STORE_A_X, SES_ADMIN_ALL, { expectedRevisionId: null, ...FIRST }).expect(200);
    h.conforms("StoreReceiptDetails", res.body);
    expect(res.body.current).toMatchObject({ ...FIRST, updatedByUserId: USER_ADMIN_ALL });
    current = res.body.current.revisionId as string;

    const own = await deviceRead(TOKEN_X).expect(200);
    expect(own.body).toEqual({ details: { revisionId: current, ...FIRST } });
    expect(own.headers["etag"]).not.toBe(before.headers["etag"]);
    const unchanged = await deviceRead(TOKEN_X, { "If-None-Match": own.headers["etag"] as string }).expect(304);
    expect(unchanged.text).toBe("");

    expect((await deviceRead(TOKEN_Y).expect(200)).body).toEqual({ details: null });
    expect((await deviceRead(TOKEN_B).expect(200)).body).toEqual({ details: null });

    const audit = await auditRows(h.env().admin, CHANGED);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_user_id: USER_ADMIN_ALL, tenant_id: TENANT_A, store_id: STORE_A_X, target_id: current });
    expect(audit[0]!.metadata).toMatchObject({ old_value: null, new_value: { branch_name: FIRST.branchName } });
  });

  it("writes nothing for a save that changes nothing, and refuses a stale revision", async () => {
    if (skip()) return;
    await save(STORE_A_X, SES_OWNER_ALL, { expectedRevisionId: current, ...FIRST }).expect(200);
    expect(code(await save(STORE_A_X, SES_OWNER_ALL, { expectedRevisionId: null, ...FIRST }))).toEqual([
      409,
      "store_receipt_details_changed_concurrently",
    ]);
    expect(await revisions()).toBe(1);
    expect(await auditRows(h.env().admin, CHANGED)).toHaveLength(1);
  });

  it.each([
    ["a blank name", { ...FIRST, branchName: "   " }],
    ["an empty address", { ...FIRST, branchAddress: "" }],
    ["a long tax id", { ...FIRST, taxRegistrationId: "1".repeat(65) }],
    ["a NUL", { ...FIRST, branchName: "a\u0000b" }],
    ["a missing field", { branchName: "x", branchAddress: "y" }],
    ["an unknown key", { ...FIRST, tenantId: TENANT_A }],
  ])("refuses %s with 400 and writes nothing", async (_label, body) => {
    if (skip()) return;
    expect(code(await save(STORE_A_X, SES_OWNER_ALL, { expectedRevisionId: current, ...body }))).toEqual([400, "validation_error"]);
    expect(await revisions()).toBe(1);
  });

  it("is the non-disclosing 404 for another tenant, a store out of scope, a deleted or absent store and a lower role", async () => {
    if (skip()) return;
    const body = { expectedRevisionId: null, ...FIRST };
    for (const [storeId, session] of [
      [STORE_A_Y, SES_OWNER_SPEC],
      [STORE_A_Y, SES_ADMIN_SPEC],
      [STORE_B_X, SES_OWNER_ALL],
      [STORE_A_X, SES_OWNER_B],
      [STORE_A_X, SES_STAFF],
      [S_DELETED, SES_OWNER_SPEC],
      [NON_EXISTENT, SES_OWNER_ALL],
    ] as const) {
      expect((await h.get(path(storeId), session)).status).toBe(404);
      expect((await save(storeId, session, body)).status).toBe(404);
    }
    // A store manager reads their own store and never saves.
    await h.get(path(STORE_A_X), SES_MANAGER).expect(200);
    expect((await save(STORE_A_X, SES_MANAGER, body)).status).toBe(404);
    expect((await h.get(path(STORE_A_X), null)).status).toBe(401);
    expect(await revisions()).toBe(1);
  });

  it("keeps the till read to the device bearer and refuses any query key", async () => {
    if (skip()) return;
    expect((await h.get(DEVICE_READ, SES_OWNER_ALL)).status).toBe(401);
    expect(code(await h.get(DEVICE_READ, null, { store_id: STORE_A_Y }).set("Authorization", `Bearer ${TOKEN_X}`))).toEqual([
      400,
      "validation_error",
    ]);
  });

  it("lets only one of two saves made from the same revision through", async () => {
    if (skip()) return;
    const both = await Promise.all(
      ["Branch one", "Branch two"].map((branchName) =>
        save(STORE_A_X, SES_OWNER_ALL, { expectedRevisionId: current, ...FIRST, branchName }),
      ),
    );
    expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await revisions()).toBe(2);
    expect(await auditRows(h.env().admin, CHANGED)).toHaveLength(2);
  });
});
