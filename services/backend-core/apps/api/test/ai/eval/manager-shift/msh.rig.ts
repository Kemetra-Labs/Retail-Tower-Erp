/**
 * RT-1696 — the `msh-gold/1` rig: the Manager Shift route as served, over the synthetic world.
 *
 * REAL: `ManagerShiftController`, `RolesGuard` (on its repository-only path), `NoPlatformAdminGuard`,
 * `ManagerShiftScope` over `ManagerSalesScope`, the request validation pipe, `AiGateway` with its
 * preflight, `managerShiftFeature` (matcher, renderer, strict output schema),
 * `ManagerShiftEvidenceBuilder`, `ManagerShiftOutcomes`, the response mapping and
 * `GlobalExceptionFilter`.
 *
 * SYNTHETIC: the session and tenant-context guards (they hand the case's caller to the route), the
 * membership role lookup, the store-liveness query, the shift-close and open-shift reads and the
 * store-local day (`msh.world.ts`), the entitlement and budget ports (recording fakes), the audit
 * queue and the clock. No provider and no route are registered; a provider call would show in the
 * recording metric (G-S6).
 */
import "reflect-metadata";

import { type CanActivate, type ExecutionContext, type INestApplication } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import supertest from "supertest";

import { AUDIT_JOB_ENQUEUER, type AuditJobEnqueuer, type AuditJobPayload } from "../../../../src/audit";
import { RolesGuard, SessionOnlyAdminGuard } from "../../../../src/auth";
import { GlobalExceptionFilter } from "../../../../src/common/exception.filter";
import { ROOT_LOGGER } from "../../../../src/common/logging.interceptor";
import { MembershipRepository, TenantContextGuard, type TenantContextRequest } from "../../../../src/context";
import type { ResolvedContext } from "../../../../src/context/types";
import { PG_POOL } from "../../../../src/database";
import { AI_GATEWAY_RUNTIME } from "../../../../src/ai/ai.tokens";
import { AiGateway } from "../../../../src/ai/gateway/ai-gateway.service";
import type { AiEvidenceBuildInput, AiReserveInput, AiUsageSettlement } from "../../../../src/ai/gateway/ai-gateway.types";
import { ManagerSalesScope, NoPlatformAdminGuard } from "../../../../src/ai/manager-sales/msx.scope";
import { Tier0RouteKit } from "../../../../src/ai/tier0/route";
import { Tier0CallerScope } from "../../../../src/ai/tier0/scope";
import { ManagerShiftController } from "../../../../src/ai/manager-shift/manager-shift.controller";
import { ManagerShiftEvidenceBuilder } from "../../../../src/ai/manager-shift/msh.evidence";
import { managerShiftFeature } from "../../../../src/ai/manager-shift/msh.feature";
import { ManagerShiftOutcomes } from "../../../../src/ai/manager-shift/msh.outcomes";
import { ManagerShiftScope } from "../../../../src/ai/manager-shift/msh.scope";
import type { EvidencePack } from "../../../../src/ai/ports/model-provider.port";
import { managerCtx, ownerCtx, USER_ID } from "../../manager-sales/__support__/msx-fixtures";
import { SAME_ORIGIN } from "../../../_helpers/same-origin";
import type { MshCaller, MshCase } from "./msh.cases";
import { fakeWorld, READ_AT, STORE_A1, STORE_A2, STORE_A3, TENANT_A, type FakeWorld } from "./msh.world";

const PATH = "/api/v1/ai/manager-shift/explain";

export interface Recorded {
  readonly events: string[];
  readonly reserves: AiReserveInput[];
  readonly settlements: AiUsageSettlement[];
  readonly audits: AuditJobPayload[];
  readonly logs: unknown[];
  readonly packs: EvidencePack[];
  providerCalls: number;
}

export interface MshRig {
  readonly world: FakeWorld;
  readonly recorded: Recorded;
  post(body: Record<string, unknown>): Promise<{ status: number; body: unknown }>;
  close(): Promise<void>;
}

function contextOf(caller: MshCaller): ResolvedContext {
  if (caller === "MS" || caller === "TS") return managerCtx([STORE_A1]);
  return caller === "MA" ? managerCtx([STORE_A1, STORE_A2]) : ownerCtx();
}

export const ROLE: Readonly<Record<MshCaller, string>> = { OA: "owner", TS: "tenant_admin", MA: "store_manager", MS: "store_manager" };

export async function buildRig(testCase: MshCase): Promise<MshRig> {
  const world = fakeWorld(testCase.world ?? {});
  const recorded: Recorded = { events: world.log, reserves: [], settlements: [], audits: [], logs: [], packs: [], providerCalls: 0 };
  const runtime = { isEnabled: () => testCase.killSwitchOff !== true, isProduction: () => false };
  const outcomes = new ManagerShiftOutcomes();
  const builder = new ManagerShiftEvidenceBuilder(world.closes as never, world.open as never, world.days, outcomes, () => new Date(READ_AT));
  let reservations = 0;
  const gateway = new AiGateway({
    features: [managerShiftFeature],
    entitlement: {
      async check() {
        recorded.events.push("entitlement.check");
        return { allowed: true };
      },
      async reserve(input) {
        recorded.events.push("reserve");
        recorded.reserves.push(input);
        reservations += 1;
        return { allowed: true, reservationId: `0191e540-0000-7000-8000-0000000000d${String(reservations)}`, entitlementVersion: 1, runnable: true };
      },
      async settle(settlement) {
        recorded.events.push(`settle.${settlement.outcome}`);
        recorded.settlements.push(settlement);
      },
      reservationTtlMs: 900_000,
    },
    budget: {
      async check() {
        recorded.events.push("budget.check");
        return { allowed: true };
      },
    },
    evidence: {
      async build(input: AiEvidenceBuildInput) {
        const pack = await builder.build(input);
        recorded.packs.push(pack);
        return pack;
      },
    },
    routes: [],
    providers: [],
    runtime,
    metrics: {
      recordRun: () => undefined,
      recordProviderCall: () => {
        recorded.providerCalls += 1;
      },
    },
    logger: { info: (obj, msg) => recorded.logs.push({ obj, msg }), warn: (obj, msg) => recorded.logs.push({ obj, msg }) },
  });

  const liveStores = [STORE_A1, STORE_A2, STORE_A3];
  const pool = {
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (!sql.includes("FROM stores")) return { rows: [], rowCount: 0 };
          if (params?.[0] !== TENANT_A) return { rows: [], rowCount: 0 };
          const requested = params?.[2] as string[] | null;
          const limit = params?.[3] as number;
          const ids = requested === null ? liveStores : liveStores.filter((id) => requested.includes(id));
          return { rows: ids.slice(0, limit).map((id) => ({ id })), rowCount: Math.min(ids.length, limit) };
        },
        release() {},
      };
    },
  };
  const enqueuer: AuditJobEnqueuer = {
    async enqueue(payload) {
      recorded.audits.push(payload);
    },
  };
  const callerCtx = contextOf(testCase.caller);
  const session: CanActivate = { canActivate: () => true };
  const tenantContext: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<TenantContextRequest>();
      req.context = callerCtx;
      (req as unknown as { principal: unknown }).principal = { kind: "session", userId: USER_ID };
      return true;
    },
  };
  const memberships = { findRoleCodeForUserInTenant: async () => ROLE[testCase.caller], isPlatformAdmin: async () => false };

  const moduleRef = await Test.createTestingModule({
    controllers: [ManagerShiftController],
    providers: [
      { provide: AiGateway, useValue: gateway },
      ManagerShiftScope,
      Tier0CallerScope,
      ManagerSalesScope,
      NoPlatformAdminGuard,
      Tier0RouteKit,
      { provide: ManagerShiftOutcomes, useValue: outcomes },
      { provide: PG_POOL, useValue: pool },
      { provide: AI_GATEWAY_RUNTIME, useValue: runtime },
      { provide: MembershipRepository, useValue: memberships },
      { provide: AUDIT_JOB_ENQUEUER, useValue: enqueuer },
      { provide: ROOT_LOGGER, useValue: { error: (obj: unknown) => recorded.logs.push(obj), info: () => undefined, warn: () => undefined } },
    ],
  })
    .overrideGuard(SessionOnlyAdminGuard)
    .useValue(session)
    .overrideGuard(RolesGuard)
    .useValue(new RolesGuard(new Reflector(), memberships as unknown as MembershipRepository))
    .overrideGuard(TenantContextGuard)
    .useValue(tenantContext)
    .compile();
  const app: INestApplication = moduleRef.createNestApplication();
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();

  return {
    world,
    recorded,
    async post(body) {
      const res = await supertest(app.getHttpServer())
        .post(PATH)
        .set(SAME_ORIGIN)
        .set("Idempotency-Key", `rt1696-msh-gold-${String(testCase.id).padStart(4, "0")}`)
        .send(body);
      return { status: res.status, body: res.body as unknown };
    },
    close: async () => {
      await app.close();
    },
  };
}
