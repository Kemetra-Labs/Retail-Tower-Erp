/**
 * RTV-58 — the support access contract (`support-access.openapi.yaml`). Load-only plus AJV fixtures; no app and no database.
 */
import "reflect-metadata";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import { loadOpenApiContracts } from "../../src/openapi/loader";

const CONTRACT_ID = "support-access.openapi";
const STAFF = "/api/v1/platform/support-access";
const SHOP = "/api/v1/support-access";
const ID = "00580000-0000-4000-8000-00000000c001";
const T0 = "2026-12-23T10:00:00Z";
const T1 = "2026-12-23T14:00:00Z";

interface Operation {
  operationId: string;
  "x-runtime-status"?: string;
  responses: Record<string, { $ref?: string }>;
}
interface Doc {
  security: unknown;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
}

let doc: Doc;
let ajv: Ajv;
const validator = (name: string): ValidateFunction =>
  ajv.compile({ $ref: `${CONTRACT_ID}#/components/schemas/${name}` });

beforeAll(async () => {
  const contract = (await loadOpenApiContracts()).find((c) => c.id === CONTRACT_ID);
  doc = contract?.document as unknown as Doc;
  ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(doc, CONTRACT_ID);
});

const requested = {
  id: ID,
  kind: "view",
  repair_group: null as string | null,
  parent_grant_id: null as string | null,
  status: "requested",
  reason: "Till 2 shows old prices",
  ticket_ref: null,
  requested_at: T0,
  request_expires_at: T1,
  starts_at: null as string | null,
  expires_at: null as string | null,
  ended_at: null as string | null,
  end_reason: null as string | null,
};
const active = { ...requested, status: "active", starts_at: T0, expires_at: T1 };

describe("support access contract", () => {
  it("declares exactly these operations, all served", () => {
    const found = Object.entries(doc.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, op]) => [path, method, op.operationId, op["x-runtime-status"] ?? "served"]),
    );
    expect(found).toEqual([
      [STAFF, "get", "listOwnSupportAccess", "served"],
      [STAFF, "post", "requestSupportAccess", "served"],
      [`${STAFF}/{grant_id}/withdraw`, "post", "withdrawSupportAccess", "served"],
      [`${STAFF}/{grant_id}/end`, "post", "endSupportAccess", "served"],
      [`${STAFF}/emergency`, "post", "startEmergencySupportAccess", "served"],
      [`${STAFF}/{grant_id}/report`, "post", "reportEmergencySupportAccess", "served"],
      [SHOP, "get", "listShopSupportAccess", "served"],
      [`${SHOP}/{grant_id}/approve`, "post", "approveSupportAccess", "served"],
      [`${SHOP}/{grant_id}/decline`, "post", "declineSupportAccess", "served"],
      [`${SHOP}/{grant_id}/stop`, "post", "stopSupportAccess", "served"],
      [`${SHOP}/{grant_id}/close-review`, "post", "closeEmergencySupportAccessReview", "served"],
      [`${SHOP}/notices`, "get", "listSupportAccessNotices", "served"],
      [`${SHOP}/notices/{notice_id}/seen`, "post", "markSupportAccessNoticeSeen", "served"],
    ]);
    expect(doc.security).toEqual([{ cookieAuth: [] }]);
  });

  it("only an owner decides or stops; an owner or tenant admin reads", () => {
    const refusal = (path: string, method: string): string | undefined => doc.paths[path]?.[method]?.responses["403"]?.$ref;
    for (const action of ["approve", "decline", "stop", "close-review"]) {
      expect(refusal(`${SHOP}/{grant_id}/${action}`, "post")).toBe("#/components/responses/ShopOwnerRequired");
    }
    for (const [path, method] of [[SHOP, "get"], [`${SHOP}/notices`, "get"], [`${SHOP}/notices/{notice_id}/seen`, "post"]] as const) {
      expect(refusal(path, method)).toBe("#/components/responses/ShopReaderRequired");
    }
  });

  it("every shop operation declares the guard's 404", () => {
    const shop = Object.entries(doc.paths).filter(([path]) => path.startsWith(SHOP));
    expect(shop).toHaveLength(7);
    for (const [, methods] of shop) for (const op of Object.values(methods)) expect(op.responses["404"]).toBeDefined();
  });

  it.each([
    [{ tenant_id: ID, kind: "view", reason: "Till 2 shows old prices" }, true],
    [{ tenant_id: ID, kind: "view", reason: "Till 2 shows old prices", ticket_ref: "RTV-1" }, true],
    [{ tenant_id: ID, kind: "repair", repair_group: "tills", reason: "Till 2 shows old prices" }, true],
    [{ tenant_id: ID, kind: "repair", reason: "Till 2 shows old prices" }, false],
    [{ tenant_id: ID, kind: "repair", repair_group: "prices", reason: "Till 2 shows old prices" }, false],
    [{ tenant_id: ID, kind: "view", repair_group: "tills", reason: "Till 2 shows old prices" }, false],
    [{ tenant_id: ID, kind: "emergency", reason: "Till 2 shows old prices" }, false],
    [{ tenant_id: ID, kind: "view", reason: "help" }, false],
    [{ tenant_id: ID, kind: "view" }, false],
    [{ tenant_id: ID, kind: "view", reason: "Till 2 shows old prices", duration_hours: 24 }, false],
  ])("request %j is valid: %s", (body, valid) => {
    expect(validator("RequestSupportAccessRequest")(body)).toBe(valid);
  });

  const attempt = { at: T0, note: "Called, no answer" };
  it.each([
    [{ contact_attempts: [attempt, attempt] }, true],
    [{ contact_attempts: [attempt] }, false],
    [{}, false],
    [{ contact_attempts: [attempt, { at: T0 }] }, false],
    [{ contact_attempts: [attempt, attempt], duration_hours: 4 }, false],
  ])("emergency entry with %j is valid: %s", (extra, valid) => {
    const body = { tenant_id: ID, reason: "No till can sell", ...extra };
    expect(validator("StartEmergencySupportAccessRequest")(body)).toBe(valid);
  });

  it("an emergency grant carries its details, and the shop sees who closed the review", () => {
    const grant = { ...active, kind: "emergency", request_expires_at: null };
    const details = { contact_attempts: [attempt, attempt], report: null, reported_at: null, needs_review: true, reviewed_at: null };
    const staff = { ...grant, tenant_id: ID, emergency: { ...details, notice_overdue: false } };
    expect(validator("StaffSupportAccessGrant")(staff)).toBe(true);
    expect(validator("StaffSupportAccessGrant")({ ...staff, emergency: { ...staff.emergency, reviewed_by_name: "Olive" } })).toBe(false);
    const till = { action: "till_revoked", at: T0, target_id: ID };
    const shop = {
      ...grant, staff_name: "Sam", decided_by_name: null,
      emergency: { ...details, reviewed_by_name: null, till_actions: [till], till_actions_truncated: false },
    };
    expect(validator("ShopSupportAccessGrant")(shop)).toBe(true);
  });

  it.each([
    [{ duration_hours: 1 }, true],
    [{ duration_hours: 4 }, true],
    [{ duration_hours: 24 }, true],
    [{ duration_hours: 48 }, false],
    [{}, false],
  ])("approval %j is valid: %s", (body, valid) => {
    expect(validator("ApproveSupportAccessRequest")(body)).toBe(valid);
  });

  it.each([
    ["requested", requested, true],
    ["lapsed", { ...requested, status: "lapsed" }, true],
    ["active", active, true],
    ["expired", { ...active, status: "expired" }, true],
    ["declined", { ...requested, status: "ended", ended_at: T1, end_reason: "declined" }, true],
    ["stopped", { ...active, status: "ended", ended_at: T1, end_reason: "stopped_by_owner" }, true],
    ["suspended while requested", { ...requested, status: "ended", ended_at: T1, end_reason: "tenant_suspended" }, true],
    ["suspended while active", { ...active, status: "ended", ended_at: T1, end_reason: "tenant_suspended" }, true],
    ["active without an end time", { ...active, expires_at: null }, false],
    ["ended without a reason", { ...active, status: "ended", ended_at: T1 }, false],
    ["waiting, ended with its parent", { ...requested, status: "ended", ended_at: T1, end_reason: "stopped_by_owner" }, true],
    ["repair", { ...active, kind: "repair", repair_group: "sync", parent_grant_id: ID }, true],
    ["started without a request", { ...active, kind: "emergency", request_expires_at: null }, true],
    ["declined after approval", { ...active, status: "ended", ended_at: T1, end_reason: "declined" }, false],
  ])("a %s grant is valid: %#", (_name, grant, valid) => {
    expect(validator("StaffSupportAccessGrant")({ ...grant, tenant_id: ID })).toBe(valid);
    expect(validator("ShopSupportAccessGrant")({ ...grant, staff_name: "Sam", decided_by_name: null })).toBe(valid);
  });

  it("staff never see who in the shop decided, and the shop never sees an email or user id", () => {
    const fields = (name: string): string[] => Object.keys(doc.components.schemas[name]?.properties ?? {});
    expect(fields("StaffSupportAccessGrant").filter((f) => /decided|name|email|user/.test(f))).toEqual([]);
    expect(fields("ShopSupportAccessGrant").filter((f) => /email|user/.test(f))).toEqual([]);
  });

  it("audit metadata is closed and never carries the reason", () => {
    const valid = validator("SupportAccessAuditMetadata");
    const row = { actor_kind: "shop_owner", outcome: "succeeded", grant_id: ID, kind: "view" };
    expect(valid({ ...row, duration_hours: 4 })).toBe(true);
    expect(valid({ ...row, end_reason: "stopped_by_owner" })).toBe(true);
    expect(valid({ ...row, kind: "repair", repair_group: "tills" })).toBe(true);
    expect(valid({ ...row, duration_hours: 4, end_reason: "declined" })).toBe(false);
    expect(valid({ ...row, reason: "text" })).toBe(false);
  });
});
