/**
 * AiGateway — RT-655 (RT-643 F-2). The provider-agnostic gateway above
 * `ModelProviderPort`.
 *
 * `run(featureId, scope)` is DENY-BY-DEFAULT, in the AD-AI-ENT-001 D-1 order:
 *
 *   1. authorize            (layers 2-4: session principal + store scope; D-4 refuse)
 *   2. kill switch          (layer 0; defaults off)
 *   3. entitlement check    (layers 1, 6: `ai-entitlements`, RT-664)
 *   4. budget pre-check     (layer 7: internal spend cap, free credit)
 *   5. quota reservation    (layer 7: Option A reserve, RT-664)
 *   6. evidence-pack hook
 *   7. route resolution     (static allowlist; empty by default)
 *   8. port.generate        (one attempt, gateway-owned timeout)
 *   9. Zod output validation + evidence-ref membership
 *   6b. Tier 0 (RT-1542): a `deterministic_no_model` feature skips 7-8 and
 *      runs its pure executor on the pack instead; no provider is resolved or
 *      requested. Its output takes step 9 unchanged.
 *   3b. Tier 0 preflight (RT-1539): an optional, pure product check of a
 *      `deterministic_no_model` feature, between the entitlement check (3) and
 *      the budget pre-check (4). A decline ends the run as `{ kind: "declined" }`
 *      with nothing budgeted, reserved, read or settled.
 *  3c. Understand (RT-1640 L-2, RT-1818): a Tier-0 feature may declare ONE
 *      `assist.understand` step. A preflight decline whose code it `rescues`
 *      continues only if the step's route resolves (allowlist, E-9,
 *      capabilities) AND the budget pre-check passes for that route as a
 *      METERED run (no zero-cost marker); otherwise the run ends with the
 *      same pre-reserve decline as before. After the reservation,
 *      `interpret()` builds the step's typed pack, makes the run's ONE provider
 *      attempt (gateway timeout, abort, fault), validates the output strictly,
 *      applies it to a gateway-owned params copy and re-checks authorization
 *      and the policy input (C5). Evidence and the executor then get that
 *      copy. Any provider or validation failure answers the floor decline and
 *      releases; a programmer error is `internal_error` and releases.
 *  10. settle the reservation: commit a validated `ok`, release anything else
 *      (D-8: never charged); a deterministic fallback for every failure
 *      (RT-643 §5)
 *
 * Steps 1-5 complete before ANY evidence is read or provider request is built
 * ("deny before spend"); the first deny ends the run and later layers are never
 * consulted, so an unauthorized caller learns nothing about plan or system
 * state, and a disabled system reserves nothing. An unknown or unavailable
 * state is a deny. The step logic lives in `ai-gateway.authorize.ts`,
 * `.routing.ts`, `.output.ts` and `.settlement.ts`; this class orchestrates
 * them.
 *
 * Every failure ends in a fallback: `run()` never rejects. An unexpected throw
 * from a feature hook or a dependency becomes `internal_error`.
 *
 * Retries: none. RT-643 §5 allows at most one for idempotent read summaries;
 * RT-655 does not require it, so the gateway makes exactly one attempt. Since
 * RT-1640 L-2 a run-local counter refuses (throws, `internal_error`) any second
 * provider attempt before it is sent, on every path (C1).
 *
 * Logging discipline (AD-AI-PROV-001 E-5): only business-class fields are
 * logged. Prompt, system text, evidence, completions, raw output and error
 * MESSAGES never reach the logger; faults log the error class only.
 */
import { Inject, Injectable } from "@nestjs/common";

import { estimateInputTokens } from "../token-estimate";
import type {
  EvidencePack,
  ModelRequest,
  ModelResult,
  ModelUsage,
} from "../ports/model-provider.port";
import { isModelResult } from "../ports/model-result-guard";
import { AI_GATEWAY_DEPS } from "../ai.tokens";
import {
  DETERMINISTIC_ROUTE_KEY,
  UNDERSTAND_PARAMS_KEY,
  assertFeatureAssist,
  assertStrictOutputSchema,
  isDeterministicFeature,
  type AiDeterministicDecline,
  type AiDeterministicFeatureDefinition,
  type AiFeatureDefinition,
  type AiRegisteredFeature,
  type AiUnderstandStep,
} from "./ai-feature";
import { authorizeScope, type Principal } from "./ai-gateway.authorize";
import { interpretResult, validateOutput } from "./ai-gateway.output";
import { errorClass, fallback, providerOutcome, type Fallback } from "./ai-gateway.result";
import { resolveRoute, type ResolvedRoute } from "./ai-gateway.routing";
import {
  resultUsage,
  usageOutcome,
  usageTelemetry,
  type AiReservedDecline,
  type AiSettledResult,
} from "./ai-gateway.settlement";
import {
  AI_FALLBACK_REASONS,
  type AiFallbackReason,
  type AiGatewayDeps,
  type AiGatewayResult,
  type AiPolicyInput,
  type AiRunScope,
  type AiRunTelemetry,
} from "./ai-gateway.types";

/** What a run observed, for the one summary log line and metric. */
interface RunTrace {
  feature: string;
  routeKey: string | null;
  faultClass: string | null;
  providerRequested: boolean;
  /** C1 (RT-1640 L-2): provider attempts this run made. A second is refused before it is sent. */
  providerAttempts: number;
  /**
   * RT-1640 L-2: on an assisted run whose interpretation failed, the truthful fallback reason the
   * ledger settles while the caller gets the floor decline (a closed enum value, never free text).
   * The run log carries it so a failed interpretation is not indistinguishable from a clean decline.
   */
  interpretFailure: string | null;
}

const FALLBACK_REASON_SET: ReadonlySet<string> = new Set(AI_FALLBACK_REASONS);

/**
 * RT-1640 L-2: a rescuable preflight decline whose Understand route resolved and whose metered
 * budget passed. `decline` is the floor the run answers if the interpretation fails or the run
 * cannot reserve; `policy` is a snapshot of the policy input taken before interpretation, for the
 * C5 re-check; `params` is the gateway-owned frozen params copy the preflight saw, which is the
 * one interpreted.
 */
interface Rescue {
  readonly feature: AiDeterministicFeatureDefinition;
  readonly decline: AiDeterministicDecline;
  readonly understand: AiUnderstandStep;
  readonly routed: ResolvedRoute;
  readonly policy: AiPolicyInput;
  readonly params: Readonly<Record<string, unknown>>;
}

/** The gateway-owned params copy of an assisted run, taken before any await (or why it failed). */
type OwnedParams = { readonly params: Readonly<Record<string, unknown>> } | { readonly error: unknown };

/** Steps 1-4 passed: the feature and the caller's policy input. */
interface Gated {
  readonly kind: "gated";
  readonly feature: AiRegisteredFeature;
  readonly policy: AiPolicyInput;
  /** RT-1640 L-2: present only when the run continues through an Understand step. */
  readonly rescue?: Rescue;
  /**
   * RT-1640 L-2: the gateway-owned frozen params copy the preflight approved, on an assisted
   * feature whose preflight passed. Evidence and execute read it, never the caller's live object.
   */
  readonly params?: Readonly<Record<string, unknown>>;
}

/**
 * How a run that reserved ends: what is settled on the ledger and what the caller gets. They
 * differ only on an assisted run whose interpretation failed: the ledger records the truthful,
 * released condition and the caller gets the floor decline (RT-1640 C3).
 */
interface RunEnd {
  readonly ledger: AiSettledResult;
  readonly result: AiGatewayResult;
}

/** What `interpret()` produced (RT-1640 L-2). */
type Interpretation =
  | { readonly kind: "failed"; readonly ledger: Fallback }
  | { readonly kind: "declined"; readonly decline: AiDeterministicDecline }
  | { readonly kind: "params"; readonly params: Readonly<Record<string, unknown>>; readonly usage: ModelUsage };

/** A Tier-0 preflight declined: nothing budgeted, reserved, read or settled (RT-1539). */
type Declined = Extract<AiGatewayResult, { kind: "declined" }>;

/** A run that reserved ends in one of these: a decline never reserves. */
type Settled = Exclude<AiGatewayResult, { kind: "declined" }>;

/** What the ledger records about a run, filled in as the run goes. */
type MutableTelemetry = { -readonly [K in keyof AiRunTelemetry]: AiRunTelemetry[K] };

@Injectable()
export class AiGateway {
  private readonly features: ReadonlyMap<string, AiRegisteredFeature>;

  constructor(@Inject(AI_GATEWAY_DEPS) private readonly deps: AiGatewayDeps) {
    for (const route of deps.routes) {
      if (route.routeKey === DETERMINISTIC_ROUTE_KEY) {
        throw new Error(`AI route key "${DETERMINISTIC_ROUTE_KEY}" is reserved for Tier 0 and cannot be a model route`);
      }
      if (route.timeoutMs >= deps.entitlement.reservationTtlMs) {
        throw new Error(
          `AI route "${route.routeKey}": timeoutMs must be shorter than the reservation TTL ` +
            `(${deps.entitlement.reservationTtlMs} ms), or the sweeper could release a live call`,
        );
      }
    }
    const features = new Map<string, AiRegisteredFeature>();
    for (const feature of deps.features) {
      // RT-1542: Tier 0 and model routes never cross, in either direction.
      if (isDeterministicFeature(feature) !== (feature.routeKey === DETERMINISTIC_ROUTE_KEY)) {
        throw new Error(
          `AI feature "${feature.featureId}": only a deterministic feature may use route "${DETERMINISTIC_ROUTE_KEY}", ` +
            `and it must use no other`,
        );
      }
      if (features.has(feature.featureId)) {
        throw new Error(`Duplicate AI feature "${feature.featureId}"`);
      }
      assertStrictOutputSchema(feature);
      assertFeatureAssist(feature);
      features.set(feature.featureId, feature);
    }
    this.features = features;
  }

  async run<T = unknown>(featureId: string, scope: AiRunScope): Promise<AiGatewayResult<T>> {
    const trace: RunTrace = {
      feature: "unknown",
      routeKey: null,
      faultClass: null,
      providerRequested: false,
      providerAttempts: 0,
      interpretFailure: null,
    };
    let result: AiGatewayResult;
    try {
      result = await this.execute(featureId, scope, trace);
    } catch (error) {
      trace.faultClass = errorClass(error);
      result = fallback("internal_error", trace.providerRequested);
    }
    this.report(trace, scope, result);
    return result as AiGatewayResult<T>;
  }

  private async execute(
    featureId: string,
    scope: AiRunScope,
    trace: RunTrace,
  ): Promise<AiGatewayResult> {
    const gated = await this.gate(featureId, scope, trace);
    if (gated.kind !== "gated") return gated;
    const reserved = await this.reserve(gated, scope);
    if (typeof reserved !== "string") {
      // RT-1640 L-2: a rescued run that cannot reserve (quota, replay, no key, port down) answers
      // the unchanged pre-reserve floor decline, exactly as the Tier-0 feature does without an
      // assist: nothing was reserved, read or called, so nothing is settled.
      return gated.rescue === undefined ? reserved : { kind: "declined", decline: gated.rescue.decline };
    }

    const rescue = gated.rescue;
    const telemetry: MutableTelemetry =
      rescue === undefined
        ? {
            requestId: scope.correlationId,
            promptTemplateId: gated.feature.promptTemplateId,
            promptTemplateVersion: gated.feature.promptTemplateVersion,
            outputSchemaId: gated.feature.outputSchemaId,
          }
        : this.assistTelemetry(rescue, scope);
    let end: RunEnd;
    try {
      if (rescue === undefined) {
        const result = await this.generate(gated.feature, scope, trace, telemetry, gated.params);
        end = { ledger: result, result };
      } else {
        end = await this.assisted(rescue, scope, trace, telemetry);
      }
    } catch (error) {
      trace.faultClass = errorClass(error);
      const failed = fallback("internal_error", trace.providerRequested);
      end = { ledger: failed, result: failed };
    }
    await this.settleRun({
      tenantId: gated.policy.tenantId,
      reservationId: reserved,
      result: end.ledger,
      telemetry,
      trace,
      scope,
    });
    return end.result;
  }

  /** Steps 1-4: everything that must pass before any quota is reserved or evidence read. */
  private async gate(featureId: string, scope: AiRunScope, trace: RunTrace): Promise<Fallback | Declined | Gated> {
    const principal = authorizeScope(scope, featureId);
    if ("reason" in principal) return fallback(principal.reason);
    const feature = this.features.get(featureId);
    if (feature === undefined) return fallback("unknown_feature");
    trace.feature = feature.featureId;

    const policy = this.policyInput(principal, feature, scope);
    // RT-1640 C5: the pre-interpretation policy input and the gateway-owned params copy, both
    // taken before any port is awaited. The preflight sees that copy, and it is the one interpreted.
    const withStep = hasAssist(feature);
    const pinned = withStep ? { ...policy, storeIds: [...policy.storeIds] } : undefined;
    const owned = withStep ? ownParams(scope) : undefined;
    const denied = await this.denyOnEntitlement(policy);
    if (denied !== null) return fallback(denied);
    const preflightParams = owned === undefined ? undefined : unwrapOwned(owned);
    const decline = this.preflight(feature, scope, preflightParams);
    if (decline !== null) {
      const rescue =
        pinned === undefined || preflightParams === undefined
          ? null
          : await this.rescue(feature, decline, policy, { policy: pinned, params: preflightParams });
      return rescue === null ? { kind: "declined", decline } : { kind: "gated", feature, policy, rescue };
    }
    const overBudget = await this.denyOnBudget(policy, feature);
    if (overBudget !== null) return fallback(overBudget);
    return preflightParams === undefined ? { kind: "gated", feature, policy } : { kind: "gated", feature, policy, params: preflightParams };
  }

  /**
   * Step 3c (RT-1640 L-2): may a rescuable preflight decline continue through the feature's
   * Understand step? Only if its route resolves exactly as a model feature's would (allowlist,
   * E-9, capabilities) AND the budget pre-check passes for that route as a metered run: the
   * zero-cost marker is never set here. Anything else (including a throwing budget) is null, and
   * the run ends with the unchanged pre-reserve decline: nothing reserved, read or called.
   */
  private async rescue(
    feature: AiRegisteredFeature,
    decline: AiDeterministicDecline,
    policy: AiPolicyInput,
    pinned: { readonly policy: AiPolicyInput; readonly params: Readonly<Record<string, unknown>> },
  ): Promise<Rescue | null> {
    if (!isDeterministicFeature(feature) || feature.assist === undefined) return null;
    const understand = feature.assist.understand;
    if (!understand.rescues.includes(decline.code)) return null;
    const routed = resolveRoute(understand, this.deps);
    if ("reason" in routed) return null;
    const budget = await this.attempt(() => this.deps.budget.check({ ...policy, routeKey: understand.routeKey }));
    if (budget?.allowed !== true) return null;
    return { feature, decline, understand, routed, ...pinned };
  }

  /**
   * Step 5: reserve one request unit (D-3) under the run's Idempotency-Key.
   * Returns the reservation id, or the fallback. A replay of the key (a
   * reservation another call took) never reaches the provider.
   */
  private async reserve(gated: Gated, scope: AiRunScope): Promise<Fallback | string> {
    const idempotencyKey = scope.idempotencyKey;
    if (idempotencyKey === undefined) return fallback("entitlement_unavailable");
    const reservation = await this.attempt(() =>
      this.deps.entitlement.reserve({
        ...gated.policy,
        ctx: scope.ctx,
        idempotencyKey,
        units: 1,
        correlationId: scope.correlationId,
      }),
    );
    if (reservation === null) return fallback("entitlement_unavailable");
    if (!reservation.allowed) return fallback(this.denyReason(reservation));
    return reservation.runnable ? reservation.reservationId : fallback("entitlement_unavailable");
  }

  /** Step 10: commit or release. A failed settle is logged by class and left to the TTL sweeper. */
  private async settleRun(run: {
    readonly tenantId: string;
    readonly reservationId: string;
    readonly result: AiSettledResult;
    readonly telemetry: AiRunTelemetry;
    readonly trace: RunTrace;
    readonly scope: AiRunScope;
  }): Promise<void> {
    try {
      await this.deps.entitlement.settle({
        tenantId: run.tenantId,
        reservationId: run.reservationId,
        outcome: usageOutcome(run.result),
        telemetry: run.telemetry,
      });
    } catch (error) {
      this.contain(() =>
        this.deps.logger?.warn(
          {
            event: "ai.gateway.settle_failed",
            err_class: errorClass(error),
            feature: run.trace.feature,
            route: run.trace.routeKey,
            correlation_id: run.scope.correlationId,
          },
          "ai gateway settle failed",
        ),
      );
    }
  }

  private policyInput(
    principal: Principal,
    feature: AiRegisteredFeature,
    scope: AiRunScope,
  ): AiPolicyInput {
    return {
      tenantId: principal.tenantId,
      userId: principal.userId,
      featureId: feature.featureId,
      storeIds: scope.storeIds,
      principalKind: principal.kind,
    };
  }

  /** Steps 6-9: evidence, route, one provider attempt, validation. */
  private async generate(
    feature: AiRegisteredFeature,
    scope: AiRunScope,
    trace: RunTrace,
    telemetry: MutableTelemetry,
    owned?: Readonly<Record<string, unknown>>,
  ): Promise<Settled> {
    // RT-1640 L-2: an assisted feature uses the copy its preflight saw; any other feature is as before.
    const params = owned ?? scope.params ?? {};
    const pack = await this.buildEvidence(feature, scope, params);
    if (pack === null) return fallback("evidence_unavailable");
    if (isDeterministicFeature(feature)) return this.executeDeterministic(feature, params, pack, trace, telemetry);

    const routed = resolveRoute(feature, this.deps);
    if ("reason" in routed) return fallback(routed.reason);
    trace.routeKey = routed.route.routeKey;
    telemetry.routeKey = routed.route.routeKey;
    telemetry.providerKey = routed.provider.providerKey;
    telemetry.modelId = routed.route.modelId;

    const request = this.buildRequest(feature, routed, pack, scope);
    if (estimateInputTokens(request) > routed.route.maxInputTokens) {
      return fallback("context_too_large");
    }

    trace.providerRequested = true;
    const outcome = await this.callProvider(routed, request, trace);
    this.recordProviderCall(routed, outcome);
    if (outcome === "fault") return fallback("provider_error", true);
    this.recordUsage(outcome, telemetry);
    const result = interpretResult(outcome, feature, routed.route, pack);
    if (result.kind === "ok") telemetry.evidenceRefIds = result.evidenceRefs;
    return result;
  }

  /** The ledger row of an assisted run starts as the Understand attempt's (C3). */
  private assistTelemetry(rescue: Rescue, scope: AiRunScope): MutableTelemetry {
    return {
      requestId: scope.correlationId,
      routeKey: rescue.routed.route.routeKey,
      promptTemplateId: rescue.understand.promptTemplateId,
      promptTemplateVersion: rescue.understand.promptTemplateVersion,
      outputSchemaId: rescue.understand.outputSchemaId,
      providerKey: rescue.routed.provider.providerKey,
      modelId: rescue.routed.route.modelId,
    };
  }

  /**
   * Steps 6-9 of an assisted run (RT-1640 L-2). A failed interpretation answers the floor decline
   * and settles its truthful released outcome. A validated decline commits (`reserved`). Validated
   * params go to the evidence build and the executor, which answer deterministically; the answer
   * carries the Understand route and the attempt's real usage.
   */
  private async assisted(rescue: Rescue, scope: AiRunScope, trace: RunTrace, telemetry: MutableTelemetry): Promise<RunEnd> {
    trace.routeKey = rescue.routed.route.routeKey;
    // The gateway-owned params copy the preflight saw: frozen, so no hook can change what the next
    // step reads.
    const interpreted = await this.interpret(rescue, rescue.params, scope, trace, telemetry);
    if (interpreted.kind === "failed") {
      trace.interpretFailure = interpreted.ledger.reason;
      return { ledger: interpreted.ledger, result: { kind: "declined", decline: rescue.decline } };
    }
    if (interpreted.kind === "declined") {
      const declined: AiReservedDecline = { kind: "declined", decline: interpreted.decline, reserved: true };
      return { ledger: declined, result: declined };
    }
    // From here the row describes the deterministic answer: its schema, and its refs only once it
    // validates (an Understand ref never stands in for an answer ref).
    telemetry.outputSchemaId = rescue.feature.outputSchemaId;
    delete telemetry.evidenceRefIds;
    const pack = await this.buildEvidence(rescue.feature, scope, interpreted.params);
    if (pack === null) {
      // KNOWN GAP (pre-existing semantics, design v2 C3 "post-call", fix is M-1): the provider
      // answered, but no 0055 ledger outcome means "validated interpretation, evidence read
      // failed". `not_attempted` would be false (a request was sent), so this releases as the
      // existing post-call default, `provider_unavailable`. Never charged. Pinned by a test.
      const failed = fallback("evidence_unavailable", true);
      return { ledger: failed, result: failed };
    }
    const answered = this.executeDeterministic(rescue.feature, interpreted.params, pack, trace, telemetry, {
      routeKey: rescue.routed.route.routeKey,
      usage: interpreted.usage,
    });
    return { ledger: answered, result: answered };
  }

  /**
   * RT-1640 L-2 `interpret()`: pack → token estimate → the run's one provider attempt (gateway
   * timeout, abort, fault) → result guard → strict output validation against the Understand pack
   * → `apply` → the C5 re-check. A provider or validation failure is `failed` (the caller answers
   * the floor); a misbehaving hook or a changed authorization throws (`internal_error`).
   */
  private async interpret(
    rescue: Rescue,
    params: Readonly<Record<string, unknown>>,
    scope: AiRunScope,
    trace: RunTrace,
    telemetry: MutableTelemetry,
  ): Promise<Interpretation> {
    const { understand, routed } = rescue;
    // The step viewed as a model feature, so request building and validation are the existing code.
    const step: AiFeatureDefinition = { ...understand, featureId: rescue.feature.featureId };
    const pack = understandPack(understand, params);
    const request = this.buildRequest(step, routed, pack, scope);
    if (estimateInputTokens(request) > routed.route.maxInputTokens) {
      return { kind: "failed", ledger: fallback("context_too_large") };
    }

    trace.providerRequested = true;
    const outcome = await this.callProvider(routed, request, trace);
    this.recordProviderCall(routed, outcome);
    if (outcome === "fault") return { kind: "failed", ledger: fallback("provider_error", true) };
    this.recordUsage(outcome, telemetry);
    const validated = interpretResult(outcome, step, routed.route, pack);
    if (validated.kind !== "ok") return { kind: "failed", ledger: validated };
    telemetry.evidenceRefIds = validated.evidenceRefs;

    // C5 note: whether the intent's skill and template belong to this run is the feature's own
    // check (its strict output schema and `apply`, Manager Sales in L-3); the gateway enforces what
    // it can generically: only `UNDERSTAND_PARAMS_KEY` changes and the policy input is unchanged.
    const applied = applyUnderstanding(understand, params, validated.output);
    this.recheckAuthorization(rescue, scope);
    return "decline" in applied
      ? { kind: "declined", decline: applied.decline }
      : { kind: "params", params: applied.params, usage: validated.usage };
  }

  /**
   * C5 (RT-1640): after interpretation and before any read, authorization is re-run and the
   * policy input (tenant, user, feature, stores, principal kind) must deep-equal the snapshot
   * taken before it. Any difference is a programmer error: it throws, which is `internal_error`,
   * released, nothing read.
   */
  private recheckAuthorization(rescue: Rescue, scope: AiRunScope): void {
    const principal = authorizeScope(scope, rescue.feature.featureId);
    if ("reason" in principal) throw new Error("authorization changed during interpretation");
    if (!samePlainData(this.policyInput(principal, rescue.feature, scope), rescue.policy)) {
      throw new Error("the policy input changed during interpretation");
    }
  }

  private recordProviderCall(routed: ResolvedRoute, outcome: ModelResult | "fault"): void {
    this.contain(() =>
      this.deps.metrics.recordProviderCall({
        provider: routed.provider.providerKey,
        route: routed.route.routeKey,
        outcome: providerOutcome(outcome),
      }),
    );
  }

  /** Real token counts and the provider request id, as reported; nothing is summed (C3). */
  private recordUsage(outcome: ModelResult, telemetry: MutableTelemetry): void {
    Object.assign(telemetry, usageTelemetry(resultUsage(outcome)));
    if (outcome.kind === "ok" && outcome.providerRequestId !== undefined) {
      telemetry.providerRequestId = outcome.providerRequestId;
    }
  }

  /**
   * Step 6b, Tier 0 (RT-1542). No route is resolved and no provider exists: the
   * feature's pure executor answers from the pack. Output validation is the same
   * `validateOutput` as for model output. A throw propagates to `execute`, which
   * records `internal_error` and releases. Zero tokens, no provider or model,
   * and no provider call is ever recorded.
   *
   * RT-1640 L-2: on an assisted run (`assisted` set) the executor answers in the same way, but the
   * run made one Understand attempt, so the result keeps that route and its real usage, and the
   * ledger keeps the attempt's route, provider, model and tokens.
   */
  private executeDeterministic(
    feature: AiDeterministicFeatureDefinition,
    params: Readonly<Record<string, unknown>>,
    pack: EvidencePack,
    trace: RunTrace,
    telemetry: MutableTelemetry,
    assisted?: { readonly routeKey: string; readonly usage: ModelUsage },
  ): Settled {
    if (assisted === undefined) {
      trace.routeKey = DETERMINISTIC_ROUTE_KEY;
      telemetry.routeKey = DETERMINISTIC_ROUTE_KEY;
    }
    // Frozen deep copies: the executor cannot mutate the pack that the
    // cited-refs check below validates against, nor the caller's params.
    const raw = feature.execute(deepFreeze(structuredClone(pack)), deepFreeze(structuredClone(params)));
    // A returned promise is refused by validation below; mark it handled so a
    // rejected one never becomes an unhandledRejection that kills the process.
    if (isThenable(raw)) Promise.resolve(raw).catch(() => undefined);
    const validated = validateOutput(raw, feature, pack, assisted !== undefined);
    if ("kind" in validated) return validated;
    telemetry.evidenceRefIds = validated.refs;
    return {
      kind: "ok",
      output: validated.output,
      evidenceRefs: validated.refs,
      routeKey: assisted?.routeKey ?? DETERMINISTIC_ROUTE_KEY,
      // Exact, not estimated: Tier 0 makes no provider request, so zero is the
      // true count. The ledger telemetry carries no token fields at all. An
      // assisted run reports its one attempt's real usage, never zeros.
      usage: assisted?.usage ?? { inputTokens: 0, outputTokens: 0, reported: true },
    };
  }

  /** Steps 2-3: kill switch, then entitlement. A throw or unknown state fails closed. */
  private async denyOnEntitlement(policy: AiPolicyInput): Promise<AiFallbackReason | null> {
    if (!this.deps.runtime.isEnabled()) return "feature_disabled_system";
    const entitlement = await this.attempt(() => this.deps.entitlement.check(policy));
    return entitlement?.allowed === true ? null : this.denyReason(entitlement);
  }

  /** Step 4: the budget pre-check. */
  private async denyOnBudget(policy: AiPolicyInput, feature: AiRegisteredFeature): Promise<AiFallbackReason | null> {
    const budget = await this.attempt(() =>
      this.deps.budget.check({
        ...policy,
        routeKey: feature.routeKey,
        // Set here from the registered tier, never from the caller (RT-1542).
        ...(isDeterministicFeature(feature) ? { providerCost: "zero" as const } : {}),
      }),
    );
    return budget?.allowed === true ? null : this.denyReason(budget);
  }

  /**
   * Step 3b (RT-1539): an optional Tier-0 `preflight`, after the kill switch and
   * entitlement and before budget and reserve. Pure and synchronous on a frozen
   * copy of the params; a throw, a promise or a malformed result throws here,
   * which `run` records as `internal_error` with nothing reserved.
   */
  private preflight(
    feature: AiRegisteredFeature,
    scope: AiRunScope,
    owned?: Readonly<Record<string, unknown>>,
  ): AiDeterministicDecline | null {
    if (!isDeterministicFeature(feature) || feature.preflight === undefined) return null;
    // RT-1640 L-2: an assisted feature's preflight gets the gateway-owned copy taken in `gate`.
    const raw: unknown = feature.preflight(owned ?? deepFreeze(structuredClone(scope.params ?? {})));
    if (isThenable(raw)) {
      Promise.resolve(raw).catch(() => undefined);
      throw new Error("preflight must be synchronous");
    }
    if (raw === null) return null;
    const code = (raw as { code?: unknown } | undefined)?.code;
    if (typeof raw !== "object" || typeof code !== "string" || code.length === 0) {
      throw new Error("preflight returned a malformed result");
    }
    return { code };
  }

  /** A throwing port yields null, which the caller reads as `entitlement_unavailable`. */
  private async attempt<T>(operation: () => Promise<T>): Promise<T | null> {
    try {
      return await operation();
    } catch {
      return null;
    }
  }

  /** A deny with a missing or out-of-set reason is an unknown state: fail closed. */
  private denyReason(decision: { allowed: boolean; reason?: string } | null): AiFallbackReason {
    const reason = decision?.reason;
    return reason !== undefined && FALLBACK_REASON_SET.has(reason)
      ? (reason as AiFallbackReason)
      : "entitlement_unavailable";
  }

  /** Step 5. Null (no request) when the build fails or yields no evidence. */
  private async buildEvidence(
    feature: AiRegisteredFeature,
    scope: AiRunScope,
    params: Readonly<Record<string, unknown>>,
  ): Promise<EvidencePack | null> {
    const pack = await this.attempt(() =>
      this.deps.evidence.build({
        ctx: scope.ctx,
        featureId: feature.featureId,
        storeIds: scope.storeIds,
        correlationId: scope.correlationId,
        params,
      }),
    );
    return pack !== null && Array.isArray(pack.items) && pack.items.length > 0 ? pack : null;
  }

  private buildRequest(
    feature: AiFeatureDefinition,
    routed: ResolvedRoute,
    pack: EvidencePack,
    scope: AiRunScope,
  ): ModelRequest {
    return {
      route: routed.route,
      promptTemplateId: feature.promptTemplateId,
      promptTemplateVersion: feature.promptTemplateVersion,
      system: feature.renderSystemPrompt(),
      evidencePack: pack,
      outputSchemaId: feature.outputSchemaId,
      correlationId: scope.correlationId,
    };
  }

  /**
   * Step 7. The gateway owns the timeout: it races the call against a timer and
   * aborts the signal on expiry, so a hung or signal-ignoring adapter cannot
   * stall the run. The timer is always cleared and a late settle is ignored
   * (Promise.race subscribes to `call`, so a rejection that arrives after the
   * timeout already won is handled). A throw or a malformed result is a
   * `fault` (OPTIONAL_DEGRADE covers programmer errors too). Never retried.
   *
   * C1 (RT-1640 L-2): this is the only place a provider is called, and a run
   * makes at most one attempt. A second attempt throws BEFORE anything is sent,
   * outside the fault handling below, so the run ends `internal_error`.
   */
  private async callProvider(
    routed: ResolvedRoute,
    request: ModelRequest,
    trace: RunTrace,
  ): Promise<ModelResult | "fault"> {
    if (trace.providerAttempts > 0) throw new Error("a second provider attempt in one run is refused");
    trace.providerAttempts += 1;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ModelResult>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ kind: "unavailable", cause: "timeout" });
      }, routed.route.timeoutMs);
    });
    const call = Promise.resolve().then(() => routed.provider.generate(request, controller.signal));
    try {
      const result: unknown = await Promise.race([call, timeout]);
      if (isModelResult(result)) return result;
      trace.faultClass = "invalid_model_result";
      return "fault";
    } catch (error) {
      trace.faultClass = errorClass(error);
      return "fault";
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Observability must never change or fail a run: a throwing metric sink or
   * logger is contained, including after a paid provider answer was validated.
   */
  private contain(emit: () => void): void {
    try {
      emit();
    } catch {
      // intentionally contained: see the method comment
    }
  }

  /** One metric and one log line per run; business-class fields only (E-5). */
  private report(trace: RunTrace, scope: AiRunScope, result: AiGatewayResult): void {
    const outcome = result.kind === "ok" ? "ok" : result.kind === "declined" ? "declined" : result.reason;
    const declineReason = result.kind === "declined" ? result.decline.code : undefined;
    this.contain(() => this.deps.metrics.recordRun({ feature: trace.feature, outcome }, declineReason));
    this.contain(() => this.log(trace, scope, result, outcome));
  }

  private log(trace: RunTrace, scope: AiRunScope, result: AiGatewayResult, outcome: string): void {
    const logger = this.deps.logger;
    if (logger === undefined) return;
    if (trace.faultClass !== null) {
      logger.warn(
        {
          event: "ai.gateway.fault",
          reason: outcome,
          err_class: trace.faultClass,
          feature: trace.feature,
          route: trace.routeKey,
          correlation_id: scope.correlationId,
        },
        "ai gateway fault",
      );
    }
    logger.info(
      {
        event: "ai.gateway.run",
        feature: trace.feature,
        route: trace.routeKey,
        outcome,
        provider_requested: trace.providerRequested,
        ...(trace.interpretFailure === null ? {} : { interpret_failure: trace.interpretFailure }),
        correlation_id: scope.correlationId,
      },
      "ai gateway run",
    );
  }
}

/**
 * The gateway-owned, frozen params copy of an assisted run (RT-1640 L-2). A clone failure is kept
 * and thrown only where the preflight would have thrown it, so the deny order is unchanged.
 */
function ownParams(scope: AiRunScope): OwnedParams {
  try {
    return { params: deepFreeze(structuredClone(scope.params ?? {})) };
  } catch (error) {
    return { error };
  }
}

function unwrapOwned(owned: OwnedParams): Readonly<Record<string, unknown>> {
  if ("error" in owned) throw owned.error;
  return owned.params;
}

/** True for a Tier-0 feature that declares an Understand step (RT-1640 L-2). */
function hasAssist(feature: AiRegisteredFeature): boolean {
  return isDeterministicFeature(feature) && feature.assist !== undefined;
}

/**
 * The Understand step's typed pack (RT-1640 L-2): synchronous, with at least one item. Returned as
 * a frozen copy, so the cited-refs check validates against exactly what was sent. A misbehaving
 * hook throws (`internal_error`): nothing is sent.
 */
function understandPack(understand: AiUnderstandStep, params: Readonly<Record<string, unknown>>): EvidencePack {
  const raw: unknown = understand.pack(params);
  if (isThenable(raw)) {
    Promise.resolve(raw).catch(() => undefined);
    throw new Error("understand.pack must be synchronous");
  }
  const items = (raw as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items) || items.length === 0) throw new Error("understand.pack returned no evidence items");
  return deepFreeze(structuredClone(raw as EvidencePack));
}

/**
 * Runs the Understand step's `apply` on frozen copies (RT-1640 L-2, C5). It returns exactly one of
 * `{ params }` (a plain object in which only `UNDERSTAND_PARAMS_KEY` may differ from the input) or
 * `{ decline }` (a non-empty code). Anything else throws (`internal_error`). The returned params are
 * a new frozen gateway-owned copy.
 */
function applyUnderstanding(
  understand: AiUnderstandStep,
  params: Readonly<Record<string, unknown>>,
  output: unknown,
): { readonly params: Readonly<Record<string, unknown>> } | { readonly decline: AiDeterministicDecline } {
  const raw: unknown = understand.apply(params, deepFreeze(structuredClone(output)));
  if (isThenable(raw)) {
    Promise.resolve(raw).catch(() => undefined);
    throw new Error("understand.apply must be synchronous");
  }
  if (raw === null || typeof raw !== "object") throw new Error("understand.apply returned a malformed result");
  const keys = Object.keys(raw);
  if (keys.length === 1 && keys[0] === "decline") {
    const code = (raw as { decline?: { code?: unknown } | null }).decline?.code;
    if (typeof code !== "string" || code.length === 0) throw new Error("understand.apply returned a malformed decline");
    return { decline: { code } };
  }
  const next = (raw as { params?: unknown }).params;
  if (keys.length !== 1 || keys[0] !== "params" || !isPlainRecord(next)) {
    throw new Error("understand.apply returned a malformed result");
  }
  const copy = deepFreeze(structuredClone(next));
  for (const key of new Set([...Object.keys(params), ...Object.keys(copy)])) {
    if (key === UNDERSTAND_PARAMS_KEY) continue;
    if (Object.hasOwn(params, key) !== Object.hasOwn(copy, key) || !samePlainData(params[key], copy[key])) {
      throw new Error("understand.apply changed a params key other than the intent");
    }
  }
  return { params: copy };
}

/** A plain object from any realm (structuredClone returns objects of the main realm). */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.prototype.toString.call(value) !== "[object Object]") return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * Deep equality of plain data (primitives, dense arrays, plain objects), independent of the realm
 * an object was created in. Anything else (a Date, a Map, a class instance, a sparse array or one
 * with non-index properties) is equal only to itself, so an unexpected value fails the C5
 * comparison closed. Exported for its unit test only.
 */
export function samePlainData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && isDenseArray(a) && isDenseArray(b) && sameItems(a, b);
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && samePlainData(a[key], b[key]))
  );
}

/** Recursively freezes a plain-data value (the cloned evidence pack). */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** Every index present and no other own property (fail closed on holes or extra keys). */
function isDenseArray(value: readonly unknown[]): boolean {
  const keys = Object.keys(value);
  if (keys.length !== value.length) return false;
  for (let i = 0; i < value.length; i += 1) if (!(i in value)) return false;
  return true;
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (!samePlainData(a[i], b[i])) return false;
  return true;
}
