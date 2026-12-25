/**
 * RTV-97 — the company's ERPNext connection and its transit warehouse need access to every store; a
 * store's warehouse mapping needs access to that store (RT-131: a role never widens a membership).
 * Real module graph over real Postgres; only cookie authentication is faked.
 *
 * Docker policy: HARD failure unless MIGRATION_TEST_ALLOW_SKIP=1.
 */
import "reflect-metadata";

import { Module } from "@nestjs/common";

import { ConnectorModule } from "../../src/connector/connector.module";
import { ErpnextWarehouseMapModule } from "../../src/erp-sync/erpnext-warehouse-map/erpnext-warehouse-map.module";
import { STORE_A_X, STORE_A_Y } from "../catalog/__support__/isolation-harness";
import {
  NON_EXISTENT,
  seedReadStoreScope,
  SES_ADMIN_SPEC,
  SES_OWNER_ALL,
  SES_OWNER_ALL_ACTIVE,
  SES_OWNER_SPEC,
} from "../catalog/erpnext-reconciliation/__support__/read-store-scope";
import { idempotencyProviders } from "../_helpers/idempotency-providers";
import { scopedHttpHarness } from "../_helpers/scoped-http-harness";

@Module({ imports: [ConnectorModule, ErpnextWarehouseMapModule] })
class ErpSurfaces {}

const h = scopedHttpHarness({
  label: "RTV-97 company-wide ERP access",
  contractId: "cash-variance-policy.openapi", // unused: no body is schema-checked here
  module: ErpSurfaces,
  seed: seedReadStoreScope,
  providers: idempotencyProviders(),
});

const INSTANCES = "/api/v1/connector/instances";
const MAPPINGS = "/api/v1/catalog/erpnext-warehouse-mappings";
const TRANSIT = "/api/v1/catalog/erpnext-transit-warehouse-mapping";
const LIMITED = [["owner", SES_OWNER_SPEC], ["tenant_admin", SES_ADMIN_SPEC]] as const;
const ORIGIN = "http://127.0.0.1";

let keys = 0;
function post(path: string, session: string, body: object = {}) {
  keys += 1;
  return h.post(path, session, body).set("Origin", ORIGIN).set("Idempotency-Key", `rtv97-${String(keys).padStart(10, "0")}`);
}

/** Every row a refused write could have touched. */
async function state(): Promise<unknown> {
  const rows = async (sql: string) => (await h.env().admin.query(sql)).rows;
  return {
    instances: await rows(`SELECT id, disabled_at FROM connector_registration ORDER BY id`),
    credentials: await rows(`SELECT id, revoked_at FROM auth_tokens WHERE scope = 'connector' ORDER BY id`),
    mappings: await rows(`SELECT id, version, retired_at FROM erpnext_warehouse_map ORDER BY id`),
  };
}

async function refusedUnchanged(session: string, path: string, body: object = {}): Promise<void> {
  const before = await state();
  const res = await post(path, session, body);
  expect([path, res.status]).toEqual([path, 404]);
  expect(await state()).toEqual(before);
}

const register = (ref: string) => ({ display_name: ref, erpnext_site_ref: ref, environment: "staging" });

it.each(LIMITED)("refuses a store-limited %s on every connector write", async (_role, session) => {
  if (h.skipped()) return;
  const made = await post(INSTANCES, SES_OWNER_ALL, register(`rtv97-${session.slice(-2)}`)).expect(201);
  const id = made.body.id as string;
  await refusedUnchanged(session, INSTANCES, register("rtv97-limited"));
  await refusedUnchanged(session, `${INSTANCES}/${id}/credentials`);
  const issued = await post(`${INSTANCES}/${id}/credentials`, SES_OWNER_ALL).expect(201);
  await refusedUnchanged(session, `${INSTANCES}/${id}/credentials/rotate`);
  await refusedUnchanged(session, `/api/v1/connector/credentials/${issued.body.credential_id}/revoke`);
  await refusedUnchanged(session, `${INSTANCES}/${id}/disable`);
});

it("lets an all-store owner with an active store manage the connection", async () => {
  if (h.skipped()) return;
  const made = await post(INSTANCES, SES_OWNER_ALL_ACTIVE, register("rtv97-active")).expect(201);
  const issued = await post(`${INSTANCES}/${made.body.id}/credentials`, SES_OWNER_ALL_ACTIVE).expect(201);
  await post(`${INSTANCES}/${made.body.id}/credentials/rotate`, SES_OWNER_ALL_ACTIVE).expect(201);
  await post(`/api/v1/connector/credentials/${issued.body.credential_id}/revoke`, SES_OWNER_ALL_ACTIVE).expect(200);
  await post(`${INSTANCES}/${made.body.id}/disable`, SES_OWNER_ALL_ACTIVE).expect(200);
});

it.each(LIMITED)("lets a store-limited %s map its own store only", async (_role, session) => {
  if (h.skipped()) return;
  await h.env().admin.query(`UPDATE erpnext_warehouse_map SET retired_at = now() WHERE retired_at IS NULL`);
  await refusedUnchanged(session, MAPPINGS, { store_id: STORE_A_Y, erpnext_warehouse_ref: "rtv97-y" });
  await refusedUnchanged(session, MAPPINGS, { store_id: NON_EXISTENT, erpnext_warehouse_ref: "rtv97-none" });
  const other = await post(MAPPINGS, SES_OWNER_ALL, { store_id: STORE_A_Y, erpnext_warehouse_ref: "rtv97-y" }).expect(201);
  await refusedUnchanged(session, `${MAPPINGS}/${other.body.id}/retire`, { version: other.body.version });
  // A stale version must not tell a limited caller that the other store's mapping exists.
  await refusedUnchanged(session, `${MAPPINGS}/${other.body.id}/retire`, { version: 999 });
  const own = await post(MAPPINGS, session, { store_id: STORE_A_X, erpnext_warehouse_ref: "rtv97-x" }).expect(201);
  await post(`${MAPPINGS}/${own.body.id}/retire`, session, { version: own.body.version }).expect(200);
});

it.each(LIMITED)("refuses a store-limited %s on the transit warehouse, set and retire", async (_role, session) => {
  if (h.skipped()) return;
  await h.env().admin.query(`UPDATE erpnext_warehouse_map SET retired_at = now() WHERE retired_at IS NULL`);
  await refusedUnchanged(session, TRANSIT, { erpnext_warehouse_ref: "rtv97-transit" });
  const transit = await post(TRANSIT, SES_OWNER_ALL, { erpnext_warehouse_ref: "rtv97-transit" }).expect(201);
  await refusedUnchanged(session, `${TRANSIT}/${transit.body.id}/retire`, { version: transit.body.version });
  await post(`${TRANSIT}/${transit.body.id}/retire`, SES_OWNER_ALL, { version: transit.body.version }).expect(200);
});
