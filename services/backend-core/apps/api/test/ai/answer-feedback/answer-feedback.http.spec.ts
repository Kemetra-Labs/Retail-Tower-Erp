/**
 * RTV-85 — the Ask answer rating over HTTP, DB-less: the real controller, request pipe, exception filter and
 * idempotency interceptor; fake session guards, membership role and audit queue.
 *
 *   - a rating is a 204 and ONE `ai.answer.rated` event that holds the request's fields and nothing else;
 *   - a template of another Ask, a reason on `right`, free text and a smuggled tenant are a 400;
 *   - the role is the rated Ask's own: a store manager cannot rate the sync Ask, `store_staff` none;
 *   - with the kill switch off every rating is the same 404;
 *   - a same-key retry records nothing more; a failing audit queue does not change the response.
 */
import "reflect-metadata";

import type { CanActivate, ExecutionContext, INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { AnswerFeedbackController } from "../../../src/ai/answer-feedback/answer-feedback.controller";
import { AnswerFeedbackRequestSchema, RATED_ASKS, WRONG_REASONS } from "../../../src/ai/answer-feedback/answer-feedback.request";
import { AI_GATEWAY_RUNTIME } from "../../../src/ai/ai.tokens";
import { NoPlatformAdminGuard } from "../../../src/ai/manager-sales/msx.scope";
import { Tier0RouteKit } from "../../../src/ai/tier0/route";
import { AUDIT_JOB_ENQUEUER, type AuditJobPayload } from "../../../src/audit";
import { RolesGuard, SessionOnlyAdminGuard } from "../../../src/auth";
import { GlobalExceptionFilter } from "../../../src/common/exception.filter";
import { ROOT_LOGGER } from "../../../src/common/logging.interceptor";
import { MembershipRepository, TenantContextGuard, type TenantContextRequest } from "../../../src/context";
import { PG_POOL } from "../../../src/database";
import { idempotencyProviders } from "../../_helpers/idempotency-providers";
import { allContracts, contractDocument } from "../../_helpers/openapi-contract";
import { SAME_ORIGIN } from "../../_helpers/same-origin";
import { STORE_A1, TENANT_A, USER_ID, managerCtx, ownerCtx } from "../manager-sales/__support__/msx-fixtures";

const PATH = "/api/v1/ai/answer-feedback";
const NOT_FOUND = { error: { code: "not_found", message: "Not Found" } };
const RIGHT = { featureId: "ai.manager_stock.ask_explain", templateId: "ST-02", verdict: "right" };
const WRONG = { ...RIGHT, verdict: "wrong", reason: "figure_wrong" };
const OPS = { featureId: "ai.manager_ops.ask_explain", templateId: "OPS-01", verdict: "right" };

interface World {
  readonly role?: string | null;
  readonly platform?: boolean;
  readonly enabled?: boolean;
  readonly auditFails?: boolean;
}

const pass: CanActivate = { canActivate: () => true };
let app: INestApplication | null = null;
let audits: AuditJobPayload[] = [];
let logs: unknown[] = [];

async function start({ role = "owner", platform = false, enabled = true, auditFails = false }: World = {}): Promise<void> {
  audits = [];
  logs = [];
  const session: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<TenantContextRequest>();
      req.context = role === "store_manager" ? managerCtx([STORE_A1], STORE_A1) : ownerCtx({ isPlatformAdmin: platform, storeId: STORE_A1 });
      (req as unknown as { principal: unknown }).principal = { userId: USER_ID };
      return true;
    },
  };
  const client = { query: async () => ({ rows: [], rowCount: 0 }), release: () => undefined };
  const moduleRef = await Test.createTestingModule({
    controllers: [AnswerFeedbackController],
    providers: [
      NoPlatformAdminGuard,
      Tier0RouteKit,
      ...idempotencyProviders(),
      { provide: PG_POOL, useValue: { connect: async () => client } },
      { provide: AI_GATEWAY_RUNTIME, useValue: { isEnabled: () => enabled, isProduction: () => false } },
      { provide: MembershipRepository, useValue: { findRoleCodeForUserInTenant: async () => role } },
      {
        provide: AUDIT_JOB_ENQUEUER,
        useValue: {
          async enqueue(payload: AuditJobPayload) {
            if (auditFails) throw new Error("queue down");
            audits.push(payload);
          },
        },
      },
      { provide: ROOT_LOGGER, useValue: { error: (o: unknown) => logs.push(o), info: () => undefined, warn: () => undefined } },
    ],
  })
    .overrideGuard(SessionOnlyAdminGuard)
    .useValue(pass)
    .overrideGuard(TenantContextGuard)
    .useValue(session)
    .overrideGuard(RolesGuard)
    .useValue(pass)
    .compile();
  app = moduleRef.createNestApplication();
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();
}

afterEach(async () => {
  await app?.close();
  app = null;
});

let keys = 0;
const newKey = (): string => ["rtv85", "feedback", "key", String((keys += 1)).padStart(4, "0")].join("-");
const rate = (body: object, key = newKey()): request.Test => request(app!.getHttpServer()).post(PATH).set(SAME_ORIGIN).set("Idempotency-Key", key).send(body);

describe("consoleRateAiAnswer over HTTP", () => {
  it.each([
    ["right", RIGHT, { verdict: "right" }],
    ["wrong with a reason", WRONG, { verdict: "wrong", reason: "figure_wrong" }],
    ["wrong without one", { ...RIGHT, verdict: "wrong" }, { verdict: "wrong" }],
  ])("%s: 204, no body, one audit event with these fields only", async (_name, body, kept) => {
    await start();
    const res = await rate(body);
    expect([res.status, res.text, res.headers["cache-control"]]).toEqual([204, "", "no-store"]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "ai.answer.rated", tenant_id: TENANT_A, store_id: null, actor_user_id: USER_ID, actor_label: null, target_type: null, target_id: null });
    expect(audits[0]!.metadata).toEqual({ feature_id: body.featureId, template_id: "ST-02", ...kept });
  });

  it("a refused body is a 400 and records nothing", async () => {
    await start();
    const refused = [
      { ...RIGHT, templateId: "OPS-01" },
      { ...RIGHT, reason: "not_clear" },
      { ...WRONG, reason: "because Ahmed said so" },
      { ...WRONG, comment: "free text" },
      { ...RIGHT, tenant_id: TENANT_A },
      { ...RIGHT, featureId: "ai.other" },
      { featureId: RIGHT.featureId, templateId: "ST-02" },
    ];
    for (const body of refused) expect([body, (await rate(body)).status]).toEqual([body, 400]);
    const noKey = await request(app!.getHttpServer()).post(PATH).set(SAME_ORIGIN).send(RIGHT);
    expect(noKey.status).toBe(400);
    expect(audits).toHaveLength(0);
  });

  it("the role is the rated Ask's own: a store manager rates stock, never the sync Ask", async () => {
    await start({ role: "store_manager" });
    expect((await rate(RIGHT)).status).toBe(204);
    const res = await rate(OPS);
    expect([res.status, res.body]).toMatchObject([404, NOT_FOUND]);
    expect(audits).toHaveLength(1);
  });

  it.each<[string, World]>([
    ["store staff", { role: "store_staff" }],
    ["no membership", { role: null }],
    ["a platform admin", { platform: true }],
    ["the kill switch off", { enabled: false }],
  ])("%s: the non-disclosing 404, nothing recorded", async (_name, world) => {
    await start(world);
    const res = await rate(RIGHT);
    expect([res.status, res.body]).toMatchObject([404, NOT_FOUND]);
    expect(audits).toHaveLength(0);
  });

  it("a same-key retry replays the 204 and records nothing more", async () => {
    await start();
    const key = newKey();
    expect((await rate(WRONG, key)).status).toBe(204);
    const again = await rate(WRONG, key);
    expect([again.status, again.headers["idempotent-replayed"]]).toEqual([204, "true"]);
    expect(audits).toHaveLength(1);
  });

  it("a failing audit queue is logged by class and does not change the response", async () => {
    await start({ auditFails: true });
    expect((await rate(RIGHT)).status).toBe(204);
    await new Promise((resolve) => setImmediate(resolve));
    expect(logs).toEqual([expect.objectContaining({ component: "answer_feedback.audit", action: "ai.answer.rated", err_class: "Error" })]);
  });
});

describe("the request and the contract", () => {
  const doc = contractDocument(allContracts(), "ai-answer-feedback.openapi") as {
    paths: Record<string, { post: Record<string, unknown> }>;
    components: { schemas: { AiAnswerFeedbackRequest: { required: string[]; properties: Record<string, { enum?: string[] }> } } };
  };
  const schema = doc.components.schemas.AiAnswerFeedbackRequest;

  it("names the same Asks, verdicts and reasons, and the audit action", () => {
    expect(doc.paths[PATH]!.post).toMatchObject({ operationId: "consoleRateAiAnswer", "x-idempotency": "required", "x-audit-action": "ai.answer.rated" });
    expect([...schema.properties["featureId"]!.enum!].sort()).toEqual(Object.keys(RATED_ASKS).sort());
    expect(schema.properties["reason"]!.enum).toEqual([...WRONG_REASONS]);
    expect(schema.properties["verdict"]!.enum).toEqual(["right", "wrong"]);
    expect(Object.keys(schema.properties).sort()).toEqual(["featureId", "reason", "templateId", "verdict"]);
  });

  it("every template of every Ask can be rated", () => {
    for (const [featureId, { templateIds }] of Object.entries(RATED_ASKS)) {
      for (const templateId of templateIds) expect(AnswerFeedbackRequestSchema.safeParse({ featureId, templateId, verdict: "right" }).success).toBe(true);
    }
  });
});
