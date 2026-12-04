/**
 * RT-1698 (RT-1645 slice a, `[GATED: contract]`): the device-authenticated, admission-bound
 * cashier AI operator session contract `pos-cashier-ai-sessions.openapi.yaml`, 1.1.0-draft since
 * RT-1700 (slice d) serves it (RT-1645 page 104988673, owner-approved 2026-12-03).
 *
 * Structural and AJV only; no app boot. It pins:
 *   1. the two operations and their paths, both served since RT-1700 (no contract-only marker), and the
 *      re-issued token of an idempotent replay;
 *   2. the `device` scheme only, and no client-supplied scope in any request;
 *   3. the strict mint request and the `minted` / `unavailable` union (Gateway codes);
 *   4. the generic 403 `refused` with the optional RT-1619 `admission_ended`;
 *   5. the reusable `X-RT-AI-Session` header and the 401 `ai_session_invalid`, whose
 *      `ai_session_state` is only `expired` or `ended` (no finer cause on the wire);
 *   6. the closed server-side `end_reason` set (RT-1645 §3.4);
 *   7. no PIN, device token, display name or email anywhere.
 */
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import { loadOpenApiContracts } from "../../src/openapi/loader";

const CONTRACT_ID = "pos-cashier-ai-sessions.openapi";
const MINT = { path: "/api/pos/v1/cashier-ai-sessions", method: "post" } as const;
const END = { path: "/api/pos/v1/cashier-ai-sessions/{ai_session_id}/end", method: "post" } as const;

interface Operation {
  operationId?: string;
  security?: Array<Record<string, unknown>>;
  parameters?: Array<{ name?: string; in?: string }>;
  requestBody?: unknown;
  responses?: Record<string, { $ref?: string }>;
  "x-runtime-status"?: string;
  "x-runtime-note"?: string;
  "x-idempotency"?: string;
}
interface Doc {
  info: { version: string };
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, { enum?: string[]; properties?: Record<string, unknown>; required?: string[] }>;
    parameters: Record<string, { name: string; in: string; required: boolean }>;
    responses: Record<string, unknown>;
    securitySchemes: Record<string, Record<string, unknown>>;
  };
}

let doc: Doc;
let otherOperationIds: Set<string | undefined>;
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);

beforeAll(() => {
  const contracts = loadOpenApiContracts();
  const found = contracts.find((c) => c.id === CONTRACT_ID);
  if (found === undefined) throw new Error(`${CONTRACT_ID} not found`);
  doc = found.document as Doc;
  otherOperationIds = new Set(
    contracts
      .filter((c) => c.id !== CONTRACT_ID)
      .flatMap((c) => Object.values((c.document as Doc).paths ?? {}).flatMap((item) => Object.values(item).map((o) => o?.operationId))),
  );
  ajv.addSchema(doc as object, CONTRACT_ID);
});

const op = (route: { path: string; method: string }): Operation => {
  const found = doc.paths[route.path]?.[route.method];
  if (found === undefined) throw new Error(`${route.method} ${route.path} not declared`);
  return found;
};
const validator = (name: string): ValidateFunction => {
  const v = ajv.getSchema(`${CONTRACT_ID}#/components/schemas/${name}`);
  if (v === undefined) throw new Error(`ajv cannot resolve ${name}`);
  return v;
};

const ID = "0191e540-0000-7000-8000-000000000001";
const TOKEN = "A".repeat(42) + "_";
const KEY = "mint-0191e540-0000-7000";

describe("pos-cashier-ai-sessions 1.1.0-draft (RT-1698, RT-1700)", () => {
  it("declares the two operations, unique across contracts, both served since RT-1700", () => {
    expect(doc.info.version).toBe("1.1.0-draft");
    expect(Object.keys(doc.paths).sort()).toEqual([MINT.path, END.path].sort());
    const ops = [op(MINT), op(END)];
    expect(ops.map((o) => o.operationId)).toEqual(["posMintCashierAiSession", "posEndCashierAiSession"]);
    for (const o of ops) {
      expect(otherOperationIds.has(o.operationId)).toBe(false);
      expect(o["x-runtime-status"]).toBeUndefined();
      expect(o["x-runtime-note"]).toBeUndefined();
    }
    expect(op(MINT)["x-idempotency"]).toBe("required");
  });

  it("says an idempotent replay re-issues the token of the same session (only its digest is stored)", () => {
    const text = JSON.stringify(op(MINT));
    expect(text).toContain("RE-ISSUED `ai_session_token`");
    expect(text).not.toContain("returns the original");
  });

  it("uses the device scheme only, and no request names a scope", () => {
    for (const o of [op(MINT), op(END)]) expect(o.security).toEqual([{ device: [] }]);
    expect(Object.keys(doc.components.securitySchemes)).toEqual(["device"]);
    expect(doc.components.securitySchemes["device"]).toMatchObject({ type: "http", scheme: "bearer" });
    expect(doc.components.securitySchemes["device"]!["bearerFormat"]).toBeUndefined();
    const fields = Object.keys(doc.components.schemas["PosCashierAiSessionMintRequest"]!.properties ?? {});
    expect(fields.sort()).toEqual(["admission_id", "idempotency_key", "user_id"]);
    expect(op(END).parameters?.map((p) => `${p.in}:${p.name}`)).toEqual(["path:ai_session_id"]);
  });

  it("declares the mint and end responses", () => {
    expect(Object.keys(op(MINT).responses ?? {}).sort()).toEqual(["200", "400", "401", "403", "409", "429"]);
    expect(Object.keys(op(END).responses ?? {}).sort()).toEqual(["200", "400", "401"]);
    expect(op(MINT).responses?.["403"]?.$ref).toBe("#/components/responses/Refused");
  });

  describe("AJV fixtures", () => {
    it.each([
      ["a valid mint request", "PosCashierAiSessionMintRequest", { admission_id: ID, user_id: ID, idempotency_key: KEY }, true],
      ["a smuggled store_id", "PosCashierAiSessionMintRequest", { admission_id: ID, user_id: ID, idempotency_key: KEY, store_id: ID }, false],
      ["a short idempotency key", "PosCashierAiSessionMintRequest", { admission_id: ID, user_id: ID, idempotency_key: "short" }, false],
      ["no admission", "PosCashierAiSessionMintRequest", { user_id: ID, idempotency_key: KEY }, false],
      [
        "minted",
        "PosCashierAiSessionMintResponse",
        { kind: "minted", ai_session_id: ID, ai_session_token: TOKEN, audience: "rt.pos.cashier_ai", expires_at: "2026-12-03T10:05:00Z", ttl_seconds: 300, server_time: "2026-12-03T10:00:00Z" },
        true,
      ],
      [
        "minted with another audience",
        "PosCashierAiSessionMintResponse",
        { kind: "minted", ai_session_id: ID, ai_session_token: TOKEN, audience: "rt.console", expires_at: "2026-12-03T10:05:00Z", ttl_seconds: 300, server_time: "2026-12-03T10:00:00Z" },
        false,
      ],
      [
        "minted past the 900 s ceiling",
        "PosCashierAiSessionMintResponse",
        { kind: "minted", ai_session_id: ID, ai_session_token: TOKEN, audience: "rt.pos.cashier_ai", expires_at: "2026-12-03T10:20:00Z", ttl_seconds: 1200, server_time: "2026-12-03T10:00:00Z" },
        false,
      ],
      [
        "a token that is not 256-bit base64url",
        "PosCashierAiSessionMintResponse",
        { kind: "minted", ai_session_id: ID, ai_session_token: "abc", audience: "rt.pos.cashier_ai", expires_at: "2026-12-03T10:05:00Z", ttl_seconds: 300, server_time: "2026-12-03T10:00:00Z" },
        false,
      ],
      ["unavailable, kill switch", "PosCashierAiSessionMintResponse", { kind: "unavailable", code: "feature_disabled_system" }, true],
      ["unavailable with an unknown code", "PosCashierAiSessionMintResponse", { kind: "unavailable", code: "quota_exhausted" }, false],
      ["ended", "PosCashierAiSessionEnded", { kind: "ended" }, true],
      ["ended naming a reason", "PosCashierAiSessionEnded", { kind: "ended", end_reason: "superseded" }, false],
      ["refused", "RefusedError", { error: { code: "refused", message: "Refused", request_id: "r1" } }, true],
      ["refused, authorization revoked", "RefusedError", { error: { code: "refused", message: "Refused", request_id: "r1", admission_ended: "authorization_revoked" } }, true],
      ["refused naming suspension", "RefusedError", { error: { code: "refused", message: "Refused", request_id: "r1", admission_ended: "cashier_suspended" } }, false],
      ["ai_session_invalid expired", "AiSessionInvalidError", { error: { code: "ai_session_invalid", message: "x", request_id: "r1", ai_session_state: "expired" } }, true],
      ["ai_session_invalid ended", "AiSessionInvalidError", { error: { code: "ai_session_invalid", message: "x", request_id: "r1", ai_session_state: "ended" } }, true],
      ["ai_session_invalid disclosing suspension", "AiSessionInvalidError", { error: { code: "ai_session_invalid", message: "x", request_id: "r1", ai_session_state: "cashier_suspended" } }, false],
    ])("%s", (_label, name, payload, ok) => {
      expect(validator(name)(payload)).toBe(ok);
    });
  });

  it("defines the reusable AI header and 401 for every Cashier Copilot route", () => {
    expect(doc.components.parameters["AiSessionToken"]).toMatchObject({ name: "X-RT-AI-Session", in: "header", required: true });
    expect(doc.components.responses["AiSessionInvalid"]).toBeDefined();
  });

  it("keeps the closed server-side end_reason set (RT-1645 §3.4)", () => {
    expect(doc.components.schemas["PosCashierAiSessionEndReason"]!.enum).toEqual([
      "expired",
      "client_end",
      "superseded",
      "admission_ended",
      "authorization_revoked",
      "cashier_ineligible",
      "cashier_suspended",
      "device_revoked",
    ]);
  });

  it("names no PIN, device token, display name or email in any schema", () => {
    const text = JSON.stringify(doc.components.schemas);
    for (const field of ['"pin"', '"pin_hash"', '"device_token"', '"display_name"', '"email"', '"phone"', '"tenant_id"', '"store_id"', '"device_id"']) {
      expect(text).not.toContain(field);
    }
  });
});
