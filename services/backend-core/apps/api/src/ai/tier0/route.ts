/**
 * RT-1667 — what the Tier-0 explain routes (Manager Sales, Manager Ops) share:
 *
 *   - `Tier0ExplainController()`: the class guards (the human session, then the tenant context);
 *   - `Tier0ExplainRoute(path, ...roles)`: the decorator stack of an explain POST (role gate, no
 *     platform admin, Idempotency-Key required, 200, `Cache-Control: no-store`, `expensiveRead`);
 *   - `Tier0RouteKit`: the kill switch, the session tenant, the measured latency and the
 *     fire-and-forget audit event (a failure is logged by class only and never changes the response).
 */
import { randomUUID } from "node:crypto";

import {
  Controller,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  Post,
  UnauthorizedException,
  UseGuards,
  applyDecorators,
} from "@nestjs/common";
import type { Logger } from "@data-pulse-2/shared";

import { AUDIT_JOB_ENQUEUER, type AuditJobEnqueuer } from "../../audit";
import { Roles, RolesGuard, SessionOnlyAdminGuard } from "../../auth";
import { ROOT_LOGGER } from "../../common/logging.interceptor";
import { ConsoleRateLimit } from "../../console-rate-limit";
import { TenantContextGuard, type ResolvedContext, type TenantContextRequest } from "../../context";
import { Idempotent } from "../../idempotency";
import { AI_GATEWAY_RUNTIME } from "../ai.tokens";
import type { AiGatewayResult, AiGatewayRuntime } from "../gateway/ai-gateway.types";
import { NOT_FOUND_BODY, NoPlatformAdminGuard } from "../manager-sales/msx.scope";
import type { Tier0Body, Tier0Mapped } from "./answer";

/** A Tier-0 explain controller: the HUMAN cookie session only, then the tenant context. */
export function Tier0ExplainController(): ClassDecorator {
  return applyDecorators(Controller(), UseGuards(SessionOnlyAdminGuard, TenantContextGuard));
}

type RoleCode = Exclude<Parameters<typeof Roles>[number], object>;

/** The decorators of a Tier-0 explain POST; the guards run before request validation. */
export function Tier0ExplainRoute(path: string, ...roles: RoleCode[]): MethodDecorator {
  return applyDecorators(
    Post(path),
    UseGuards(RolesGuard, NoPlatformAdminGuard),
    Roles(...roles),
    Idempotent("required"),
    HttpCode(HttpStatus.OK),
    Header("Cache-Control", "no-store"),
    // An aggregate or a bounded page walk over every store in scope.
    ConsoleRateLimit("expensiveRead"),
  );
}

export const FEATURE_DISABLED_BODY = { kind: "unavailable", family: "gateway", code: "feature_disabled_system" } as const;

export interface Tier0AuditEvent {
  readonly tenantId: string;
  readonly storeId: string | null;
  readonly action: string;
  /** The log component and message of an enqueue failure. */
  readonly component: string;
  readonly failureMessage: string;
  /** Never a figure, a name or the question. */
  readonly metadata: Record<string, unknown>;
}

@Injectable()
export class Tier0RouteKit {
  constructor(
    @Inject(AI_GATEWAY_RUNTIME) private readonly runtime: AiGatewayRuntime,
    @Optional() @Inject(AUDIT_JOB_ENQUEUER) private readonly audit?: AuditJobEnqueuer,
    @Optional() @Inject(ROOT_LOGGER) private readonly logger?: Logger,
  ) {}

  /** The caller's tenant session (401 without one). */
  sessionOf(request: TenantContextRequest): { readonly ctx: ResolvedContext; readonly tenantId: string } {
    const ctx = request.context;
    if (!ctx || ctx.tenantId === null) throw new UnauthorizedException("Unauthorized");
    return { ctx, tenantId: ctx.tenantId };
  }

  /** The run's correlation id: the request id, or a fresh one. */
  correlationIdOf(request: TenantContextRequest): string {
    return request.requestId ?? randomUUID();
  }

  /** The kill switch comes first: with AI off, a caller learns nothing about stores. */
  killSwitchBody(): typeof FEATURE_DISABLED_BODY | null {
    return this.runtime.isEnabled() ? null : FEATURE_DISABLED_BODY;
  }

  /**
   * The 200 body of a mapped result: the non-disclosing 404 and a fault (500) are thrown; an answer
   * gets the latency the route measured (the renderer has no clock) and is handed to `onAnswer`.
   */
  respond<A extends { readonly kind: "answer"; readonly ledger: { readonly latency_ms: number } }, R extends string, U extends string>(
    mapped: Tier0Mapped<A, R, U>,
    started: number,
    feature: string,
    onAnswer: (answer: A) => void,
  ): Tier0Body<A, R, U> {
    if (mapped.kind === "not_found") throw new NotFoundException(NOT_FOUND_BODY);
    if (mapped.kind === "fault") throw new Error(`${feature} run failed: ${mapped.reason}`);
    const body = mapped.body as Tier0Body<A, R, U> & { readonly kind: string };
    if (body.kind !== "answer") return body;
    const timed = body as A;
    const answer: A = { ...timed, ledger: { ...timed.ledger, latency_ms: Math.max(0, Date.now() - started) } };
    onAnswer(answer);
    return answer;
  }

  /** Fire-and-forget: the response never waits for, or fails on, the audit queue. */
  emitAudit(request: TenantContextRequest, event: Tier0AuditEvent): void {
    if (this.audit === undefined) return;
    const logFailure = (err: unknown): void => {
      // Class only, never the payload.
      this.logger?.error(
        { component: event.component, action: event.action, request_id: request.requestId ?? null, err_class: err instanceof Error ? err.name : typeof err },
        event.failureMessage,
      );
    };
    try {
      this.audit
        .enqueue({
          actor_user_id: request.principal?.userId ?? null,
          actor_label: null,
          tenant_id: event.tenantId,
          store_id: event.storeId,
          action: event.action,
          target_type: null,
          target_id: null,
          request_id: request.requestId ?? null,
          metadata: event.metadata,
        })
        .catch(logFailure);
    } catch (err) {
      logFailure(err);
    }
  }
}

/**
 * RT-1696: runs the Gateway and takes the outcome the evidence build recorded for the run, whatever
 * happens (so nothing accumulates in the registry).
 */
export async function runTakingOutcome<A, O>(run: () => Promise<AiGatewayResult<A>>, take: () => O): Promise<{ readonly result: AiGatewayResult<A>; readonly recorded: O }> {
  let result: AiGatewayResult<A>;
  let recorded: O;
  try {
    result = await run();
  } finally {
    recorded = take();
  }
  return { result, recorded };
}
