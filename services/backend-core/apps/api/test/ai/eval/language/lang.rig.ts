/**
 * RT-1819 (RT-1640 slice L-3) — the `lang-gold/1` rig: the msx replay rig (`msx.replay.rig.ts`) with
 * the Gateway's routing, providers, budget, entitlement, quota and runtime injectable, so a row can
 * allowlist the synthetic Understand route and script a `FakeModelProvider` or a
 * `RecordedModelProvider`.
 *
 * REAL: `ManagerSalesController`, `RolesGuard`, `NoPlatformAdminGuard`, `ManagerSalesScope`, the
 * request validation pipe, `AiGateway` with its preflight and Understand step, `managerSalesFeature`
 * (matcher, Understand, renderer, output schema), `ManagerSalesEvidenceBuilder`, the response mapping
 * (with the C3 guard) and `GlobalExceptionFilter`; the sales reads' own pure assemblers.
 *
 * SYNTHETIC: the session and tenant-context guards, the membership role lookup, the store-liveness
 * query, the reads' fact rows (the msx world), the entitlement and budget ports (recording fakes)
 * and the audit queue. No network: a provider is a fake or a recorded fixture, wrapped to record
 * every request that reaches the port.
 */
import "reflect-metadata";

import { type CanActivate, type ExecutionContext, type INestApplication } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import supertest from "supertest";

import { AUDIT_JOB_ENQUEUER, type AuditJobEnqueuer } from "../../../../src/audit";
import { RolesGuard, SessionOnlyAdminGuard } from "../../../../src/auth";
import { GlobalExceptionFilter } from "../../../../src/common/exception.filter";
import { ROOT_LOGGER } from "../../../../src/common/logging.interceptor";
import { MembershipRepository, TenantContextGuard, type TenantContextRequest } from "../../../../src/context";
import type { ResolvedContext } from "../../../../src/context/types";
import { PG_POOL } from "../../../../src/database";
import { AI_GATEWAY_RUNTIME } from "../../../../src/ai/ai.tokens";
import type { AiRegisteredFeature } from "../../../../src/ai/gateway/ai-feature";
import { AiGateway } from "../../../../src/ai/gateway/ai-gateway.service";
import type {
  AiBudgetDecision,
  AiBudgetInput,
  AiEntitlementDecision,
  AiEvidenceBuildInput,
  AiGatewayResult,
  AiReserveInput,
  AiRunScope,
} from "../../../../src/ai/gateway/ai-gateway.types";
import { ManagerSalesController } from "../../../../src/ai/manager-sales/manager-sales.controller";
import { ManagerSalesEvidenceBuilder } from "../../../../src/ai/manager-sales/msx.evidence";
import { managerSalesFeature } from "../../../../src/ai/manager-sales/msx.feature";
import { ManagerSalesScope, NoPlatformAdminGuard } from "../../../../src/ai/manager-sales/msx.scope";
import type { ModelProviderPort, ModelRequest, ModelRouteDescriptor } from "../../../../src/ai/ports/model-provider.port";
import { Tier0RouteKit } from "../../../../src/ai/tier0/route";
import { fakeReads, managerCtx, ownerCtx, USER_ID, type FakeReads } from "../../manager-sales/__support__/msx-fixtures";
import { SAME_ORIGIN } from "../../../_helpers/same-origin";
import type { Recorded } from "../manager-sales/msx.replay.rig";
import { REPLAY_OTHER, REPLAY_SALES } from "../manager-sales/msx.replay.world";
import type { MsxCaller, MsxPrecondition } from "../manager-sales/msx.types";
import { AS_OF, BASELINE_WEEK, STORE_A1, STORE_A2, STORE_A3 } from "../manager-sales/msx.world";

export const LANG_PATH = "/api/v1/ai/manager-sales/explain";
const RESERVATION_PREFIX = "0191e540-0000-7000-8000-0000000001c";
const liveStores = [STORE_A1, STORE_A2, STORE_A3];
/** A synthetic header the rig's tenant-context guard copies to `requestId` (the run's correlation id). */
const REQUEST_ID_HEADER = "x-lang-request-id";

export interface LangRigOptions {
  readonly caller: MsxCaller;
  readonly preconditions?: readonly MsxPrecondition[];
  /** A hostile display name for one store (the reads serve it; the model must never see it). */
  readonly hostileName?: { readonly store: string; readonly text: string };
  /** The membership role the caller has (default: from the caller). */
  readonly membershipRole?: string;
  /** The resolved context's source (an `ai_operator` cashier, S05). */
  readonly contextSource?: "session" | "ai_operator";
  /** The caller's active store (S07: an owner is not narrowed by it). */
  readonly activeStore?: string | null;
  readonly routes?: readonly ModelRouteDescriptor[];
  readonly providers?: readonly ModelProviderPort[];
  /** The budget decision per input (default: everything allowed). */
  readonly budget?: (input: AiBudgetInput) => AiBudgetDecision | Promise<AiBudgetDecision>;
  readonly entitlement?: AiEntitlementDecision;
  readonly quotaExhausted?: boolean;
  readonly production?: boolean;
  readonly features?: readonly AiRegisteredFeature[];
  /** The request id the route uses as the run's correlation id (N10 canary). */
  readonly requestId?: string;
}

/** What a row observed beyond the msx `Recorded`: Gateway results, evidence params and provider requests. */
export interface LangRecorded extends Recorded {
  readonly results: AiGatewayResult[];
  readonly scopes: AiRunScope[];
  readonly evidenceParams: Readonly<Record<string, unknown>>[];
  readonly requests: ModelRequest[];
  /** Each Gateway result by the run's correlation id (the request id), so concurrent posts pair exactly. */
  readonly resultsByCorrelation: Map<string, AiGatewayResult>;
  /** Each granted reservation with the reserve input that won it. */
  readonly grants: { readonly reservationId: string; readonly input: AiReserveInput }[];
}

export interface LangRig {
  readonly reads: FakeReads;
  readonly recorded: LangRecorded;
  readonly gateway: AiGateway;
  /** `requestId` (optional) becomes the run's correlation id; `result` is that run's Gateway result. */
  post(body: Record<string, unknown>, key: string | null, requestId?: string): Promise<{ status: number; body: unknown; result?: AiGatewayResult }>;
  close(): Promise<void>;
}

/** Wraps a provider so every request that reaches the port is recorded (the "calls" of a row). */
export function recordingProvider(inner: ModelProviderPort, requests: ModelRequest[]): ModelProviderPort {
  return {
    providerKey: inner.providerKey,
    generate(request, signal) {
      requests.push(request);
      return inner.generate(request, signal);
    },
  };
}

function contextOf(caller: MsxCaller, options: LangRigOptions): ResolvedContext {
  if (caller.role === "platform_admin") return ownerCtx({ isPlatformAdmin: true });
  const base = caller.storeAccess === "all" ? ownerCtx({ storeId: options.activeStore ?? null }) : managerCtx(caller.storeIds, options.activeStore ?? null);
  return options.contextSource === "ai_operator" ? { ...base, source: "ai_operator" } : base;
}

export async function buildLangRig(options: LangRigOptions): Promise<LangRig> {
  const preconditions = new Set(options.preconditions ?? []);
  const caller = options.caller;
  const scope = caller.storeAccess === "all" ? undefined : caller.storeIds;
  const reads = fakeReads({
    ...(scope === undefined ? {} : { scope }),
    summaryAsOf: (from) => (from === BASELINE_WEEK.from ? AS_OF.ssb : AS_OF.ss),
    sales: preconditions.has("store_a2_no_sales") ? REPLAY_SALES.filter((sale) => sale.store !== STORE_A2) : REPLAY_SALES,
    other: REPLAY_OTHER,
    ...(options.hostileName === undefined ? {} : { names: { [options.hostileName.store]: options.hostileName.text } }),
    ...(preconditions.has("summary_read_throws") ? { fail: "summary" as const } : {}),
  });
  const recorded: LangRecorded = {
    events: [],
    checks: [],
    budgetChecks: [],
    reserves: [],
    settlements: [],
    audits: [],
    logs: [],
    providerCalls: 0,
    granted: new Set(),
    results: [],
    scopes: [],
    evidenceParams: [],
    requests: [],
    resultsByCorrelation: new Map(),
    grants: [],
  };
  const ledger = new Map<string, string>();
  const callerCtx = contextOf(caller, options);
  const callerRole = options.membershipRole ?? (caller.role === "store_manager" ? "store_manager" : "owner");
  const entitlementDecision: AiEntitlementDecision = preconditions.has("tenant_owner_opted_out")
    ? { allowed: false, reason: "feature_disabled_tenant" }
    : (options.entitlement ?? { allowed: true });

  async function logged<T>(name: string, read: () => Promise<T>): Promise<T> {
    recorded.events.push(name);
    try {
      return await read();
    } catch (err) {
      recorded.events.push(`${name}.failed`);
      throw err;
    }
  }
  const loggedReads = {
    summary: { summary: (input: Parameters<FakeReads["summary"]["summary"]>[0]) => logged("read.summary", () => reads.summary.summary(input)) },
    byStore: { byStore: (input: Parameters<FakeReads["byStore"]["byStore"]>[0]) => logged("read.byStore", () => reads.byStore.byStore(input)) },
  };
  const builder = new ManagerSalesEvidenceBuilder(loggedReads.summary as never, loggedReads.byStore as never);
  const evidence = {
    build(input: AiEvidenceBuildInput) {
      recorded.evidenceParams.push(input.params ?? {});
      return builder.build(input);
    },
  };

  const runtime = { isEnabled: () => !preconditions.has("kill_switch_off"), isProduction: () => options.production === true };
  const gateway = new AiGateway({
    features: options.features ?? [managerSalesFeature],
    entitlement: {
      async check(input) {
        recorded.events.push("entitlement.check");
        recorded.checks.push(input);
        return entitlementDecision;
      },
      async reserve(input) {
        recorded.events.push("reserve");
        recorded.reserves.push(input);
        if (options.quotaExhausted === true) return { allowed: false, reason: "quota_exhausted" };
        const key = [input.tenantId, input.featureId, input.idempotencyKey].join("|");
        const held = ledger.get(key);
        if (held !== undefined) return { allowed: true, reservationId: held, entitlementVersion: 1, runnable: false };
        const reservationId = `${RESERVATION_PREFIX}${String(ledger.size + 1)}`;
        ledger.set(key, reservationId);
        recorded.granted.add(reservationId);
        recorded.grants.push({ reservationId, input });
        return { allowed: true, reservationId, entitlementVersion: 1, runnable: true };
      },
      async settle(settlement) {
        recorded.events.push(`settle.${settlement.outcome}`);
        recorded.settlements.push(settlement);
      },
      reservationTtlMs: 900_000,
    },
    budget: {
      async check(input) {
        recorded.events.push("budget.check");
        recorded.budgetChecks.push(input);
        return (await options.budget?.(input)) ?? { allowed: true };
      },
    },
    evidence,
    routes: options.routes ?? [],
    providers: (options.providers ?? []).map((p) => recordingProvider(p, recorded.requests)),
    runtime,
    metrics: {
      recordRun: () => undefined,
      recordProviderCall: () => {
        recorded.providerCalls += 1;
      },
    },
    logger: { info: (obj, msg) => recorded.logs.push({ obj, msg }), warn: (obj, msg) => recorded.logs.push({ obj, msg }) },
  });
  // The controller's Gateway: the real one, with each run's scope and result recorded.
  const routeGateway = {
    async run(featureId: string, runScope: AiRunScope) {
      recorded.scopes.push(runScope);
      const result = await gateway.run(featureId, runScope);
      recorded.results.push(result);
      recorded.resultsByCorrelation.set(runScope.correlationId, result);
      return result;
    },
  };

  const pool = {
    async connect() {
      return {
        async query(sql: string, params?: unknown[]) {
          if (!sql.includes("FROM stores")) return { rows: [], rowCount: 0 };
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
  const session: CanActivate = { canActivate: () => true };
  const tenantContext: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<TenantContextRequest>();
      req.context = callerCtx;
      const header = req.headers[REQUEST_ID_HEADER];
      const requestId = options.requestId ?? (typeof header === "string" ? header : undefined);
      if (requestId !== undefined) (req as unknown as { requestId: string }).requestId = requestId;
      (req as unknown as { principal: unknown }).principal = { kind: "session", userId: USER_ID };
      return true;
    },
  };
  const memberships = { findRoleCodeForUserInTenant: async () => callerRole, isPlatformAdmin: async () => caller.role === "platform_admin" };
  const moduleRef = await Test.createTestingModule({
    controllers: [ManagerSalesController],
    providers: [
      { provide: AiGateway, useValue: routeGateway },
      ManagerSalesScope,
      NoPlatformAdminGuard,
      Tier0RouteKit,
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
  const app: INestApplication = moduleRef.createNestApplication({ logger: false });
  app.useGlobalFilters(new GlobalExceptionFilter());
  await app.init();

  return {
    reads,
    recorded,
    gateway,
    async post(body, key, requestId) {
      let req = supertest(app.getHttpServer()).post(LANG_PATH).set(SAME_ORIGIN);
      if (key !== null) req = req.set("Idempotency-Key", key);
      if (requestId !== undefined) req = req.set(REQUEST_ID_HEADER, requestId);
      const res = await req.send(body);
      const result = requestId === undefined ? undefined : recorded.resultsByCorrelation.get(requestId);
      return { status: res.status, body: res.body as unknown, ...(result === undefined ? {} : { result }) };
    },
    close: async () => {
      await app.close();
    },
  };
}
