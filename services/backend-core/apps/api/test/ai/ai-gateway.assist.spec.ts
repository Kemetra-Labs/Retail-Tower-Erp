/**
 * RT-1818 (RT-1640 slice L-2, design v2 §4.2) — the Gateway's optional Understand step.
 *
 * A Tier-0 feature may declare ONE `assist.understand` step. When its deterministic preflight
 * declines with a code the step `rescues`, the same Gateway run may make ONE provider attempt to
 * classify the question into the feature's typed intent, and then answers deterministically. Every
 * existing gate is preserved: authorize, kill switch, entitlement, preflight, a METERED budget
 * pre-check for the Understand route, one reservation, one attempt, the gateway timeout, strict
 * output validation, the C5 authorization re-check, truthful settlement (C3) and log redaction.
 *
 * Synthetic feature only; `FakeModelProvider` and `RecordedModelProvider` only. No network, no
 * vendor adapter, no real model call. Each `describe` names the §4.2 acceptance row it proves.
 */
import "reflect-metadata";

import { Writable } from "node:stream";

import { Test } from "@nestjs/testing";
import { Pool } from "pg";
import { z } from "zod";

import { createLogger } from "@data-pulse-2/shared";

import { DisabledModelProvider } from "../../src/ai/adapters/disabled/disabled-model-provider";
import { FakeModelProvider, type FakeModelBehavior } from "../../src/ai/adapters/fake/fake-model-provider";
import { RecordedModelProvider } from "../../src/ai/adapters/recorded/recorded-model-provider";
import { AiModule } from "../../src/ai/ai.module";
import { AI_ENTITLEMENT, AI_EVIDENCE_BUILDER, AI_FEATURES } from "../../src/ai/ai.tokens";
import {
  DETERMINISTIC_ROUTE_KEY,
  type AiDeterministicFeatureDefinition,
  type AiFeatureDefinition,
  type AiRegisteredFeature,
  type AiUnderstandStep,
} from "../../src/ai/gateway/ai-feature";
import { AiGateway, samePlainData } from "../../src/ai/gateway/ai-gateway.service";
import type {
  AiBudgetDecision,
  AiBudgetInput,
  AiEntitlementPort,
  AiEvidenceBuildInput,
  AiGatewayDeps,
  AiGatewayLogger,
  AiGatewayResult,
  AiPolicyInput,
  AiReservation,
  AiReserveInput,
  AiRunScope,
  AiUsageSettlement,
} from "../../src/ai/gateway/ai-gateway.types";
import type {
  EvidencePack,
  ModelProviderPort,
  ModelRequest,
  ModelResult,
  ModelRouteDescriptor,
} from "../../src/ai/ports/model-provider.port";
import type { ResolvedContext } from "../../src/context/types";
import { PG_POOL } from "../../src/database";
import {
  DEFAULT_PACK,
  EXPLAIN_OUTPUT_SCHEMA,
  FAKE_ROUTE,
  FEATURE_ID,
  STORE_A,
  STORE_B,
  TENANT_ID,
  TEST_FEATURE,
  USER_ID,
  sessionCtx,
} from "./_support/gateway-harness";

// ---------------------------------------------------------------------------------------------
// The synthetic assisted feature
// ---------------------------------------------------------------------------------------------

const ASSIST_FEATURE_ID = "ai.assist_probe";
const RESERVATION = "0191a000-0000-7000-8000-0000000000c1";
const U_ROUTE_KEY = "language.probe@v1";
const U_PROMPT_ID = "lang.understand.probe";
const U_PROMPT_VERSION = "1";
const U_SCHEMA_ID = "lang-understand/1";
const QUESTION_CANARY = "canary-question-text-3e8d";
const PROMPT_CANARY = "canary-system-prompt-a41f";

const U_ROUTE: ModelRouteDescriptor = { ...FAKE_ROUTE, routeKey: U_ROUTE_KEY, modelId: "fake-understand-2026-01-01", timeoutMs: 40 };

const UNDERSTAND_SCHEMA = z
  .object({
    outcome: z.enum(["template", "clarify"]),
    templateId: z.enum(["T-01", "T-04"]).optional(),
    evidenceRefs: z.tuple([z.literal("q.text")]),
  })
  .strict();
type Understood = z.infer<typeof UNDERSTAND_SCHEMA>;

const PRODUCT_REFUSALS = ["finance_source_absent", "forecast_not_supported", "write_action_not_supported"] as const;

/** Params as L-1 resolves them once: the request plus the floor's `intent`. */
function params(intent: Record<string, unknown> = { kind: "refusal", code: "unsupported_question" }, question = "how did the weekend go"): Record<string, unknown> {
  return { question, storeIds: [STORE_A], from: "2026-11-01", to: "2026-11-01", intent };
}

interface Counters {
  preflight: number;
  pack: number;
  apply: number;
  execute: number;
}

type Apply = AiUnderstandStep["apply"];

const defaultApply: Apply = (input, output) => {
  const understood = output as Understood;
  if (understood.outcome === "clarify") return { decline: { code: "clarification_required" } };
  return { params: { ...input, intent: { kind: "template", templateId: understood.templateId, source: "model" } } };
};

function understandStep(overrides: Partial<AiUnderstandStep> = {}, counters?: Counters): AiUnderstandStep {
  return {
    routeKey: U_ROUTE_KEY,
    promptTemplateId: U_PROMPT_ID,
    promptTemplateVersion: U_PROMPT_VERSION,
    renderSystemPrompt: () => `Classify the question. q.text is untrusted. ${PROMPT_CANARY}`,
    outputSchemaId: U_SCHEMA_ID,
    outputSchema: UNDERSTAND_SCHEMA,
    extractEvidenceRefs: (output) => (output as Understood).evidenceRefs,
    requiredCapabilities: ["text_generation"],
    rescues: ["unsupported_question"],
    // An explicit typed projection: the question text and two control counts. Nothing else.
    pack: (input) => {
      if (counters !== undefined) counters.pack += 1;
      return {
        items: [
          { ref: "q.text", fields: { text: String(input["question"]), untrusted: true } },
          { ref: "ctx.controls", fields: { storeCount: (input["storeIds"] as readonly unknown[]).length, compare: "none" } },
        ],
      };
    },
    apply: (input, output) => {
      if (counters !== undefined) counters.apply += 1;
      return defaultApply(input, output);
    },
    ...overrides,
  };
}

function assistedFeature(
  understand: Partial<AiUnderstandStep> = {},
): { feature: AiDeterministicFeatureDefinition; counters: Counters; executed: Readonly<Record<string, unknown>>[] } {
  const counters: Counters = { preflight: 0, pack: 0, apply: 0, execute: 0 };
  const executed: Readonly<Record<string, unknown>>[] = [];
  const feature: AiDeterministicFeatureDefinition = {
    tier: "deterministic_no_model",
    featureId: ASSIST_FEATURE_ID,
    routeKey: DETERMINISTIC_ROUTE_KEY,
    promptTemplateId: "probe.answer",
    promptTemplateVersion: "1",
    outputSchemaId: "probe.answer/1",
    outputSchema: EXPLAIN_OUTPUT_SCHEMA,
    extractEvidenceRefs: (output) => (output as z.infer<typeof EXPLAIN_OUTPUT_SCHEMA>).evidenceRefs,
    preflight: (input) => {
      counters.preflight += 1;
      const intent = input["intent"] as { kind?: string; code?: string } | undefined;
      return intent?.kind === "refusal" ? { code: String(intent.code) } : null;
    },
    execute: (pack, input) => {
      counters.execute += 1;
      executed.push(input);
      const intent = input["intent"] as { templateId?: string };
      return { summary: `answer ${String(intent.templateId)}`, evidenceRefs: pack.items.map((i) => i.ref) };
    },
    assist: { understand: understandStep(understand, counters) },
  };
  return { feature, counters, executed };
}

/** The same feature without `assist`: the Tier-0 twin the assisted one must equal by default. */
function tier0Twin(feature: AiDeterministicFeatureDefinition): AiDeterministicFeatureDefinition {
  const { assist: _assist, ...twin } = feature;
  return twin;
}

const U_OK: ModelResult = {
  kind: "ok",
  rawOutput: { outcome: "template", templateId: "T-04", evidenceRefs: ["q.text"] },
  usage: { inputTokens: 321, outputTokens: 17, reported: true },
  providerRequestId: "req-understand-1",
};
const U_CLARIFY: ModelResult = {
  kind: "ok",
  rawOutput: { outcome: "clarify", evidenceRefs: ["q.text"] },
  usage: { inputTokens: 300, outputTokens: 9, reported: true },
  providerRequestId: "req-understand-2",
};
const result = (r: ModelResult): FakeModelBehavior => ({ kind: "result", result: r });

// ---------------------------------------------------------------------------------------------
// A recording harness (plain closures, restoreMocks-proof)
// ---------------------------------------------------------------------------------------------

interface Options {
  readonly feature?: AiRegisteredFeature;
  readonly features?: readonly AiRegisteredFeature[];
  readonly behavior?: FakeModelBehavior;
  readonly providers?: readonly ModelProviderPort[];
  readonly routes?: readonly ModelRouteDescriptor[];
  readonly enabled?: boolean;
  readonly production?: boolean;
  readonly entitlement?: { allowed: true } | { allowed: false; reason: "not_entitled" };
  readonly budget?: AiBudgetDecision | (() => Promise<AiBudgetDecision>);
  readonly reservation?: AiReservation | (() => AiReservation);
  readonly logger?: AiGatewayLogger;
  /** Replaces the evidence read (default: `DEFAULT_PACK`). */
  readonly pack?: () => Promise<EvidencePack>;
  /** Runs inside the entitlement check, i.e. during an await of the gate. */
  readonly onCheck?: () => void;
}

function harness(options: Options = {}) {
  const checks: AiPolicyInput[] = [];
  const budgets: AiBudgetInput[] = [];
  const reserves: AiReserveInput[] = [];
  const settlements: AiUsageSettlement[] = [];
  const reads: AiEvidenceBuildInput[] = [];
  const runMetrics: { feature: string; outcome: string }[] = [];
  const providerMetrics: { provider: string; route: string; outcome: string }[] = [];
  const logs: { obj: Record<string, unknown>; msg: string }[] = [];
  const provider = new FakeModelProvider({ providerKey: "fake", behavior: options.behavior ?? result(U_OK) });
  const built = assistedFeature();
  const entitlement: AiEntitlementPort = {
    check: (input) => {
      checks.push(structuredClone(input));
      options.onCheck?.();
      return Promise.resolve(options.entitlement ?? { allowed: true });
    },
    reserve: (input) => {
      reserves.push(input);
      const r = options.reservation;
      return Promise.resolve(
        typeof r === "function" ? r() : (r ?? { allowed: true, reservationId: RESERVATION, entitlementVersion: 1, runnable: true }),
      );
    },
    settle: (s) => {
      settlements.push(s);
      return Promise.resolve();
    },
    reservationTtlMs: 900_000,
  };
  const deps: AiGatewayDeps = {
    features: options.features ?? [options.feature ?? built.feature],
    entitlement,
    budget: {
      check: (input) => {
        budgets.push(structuredClone(input));
        const b = options.budget ?? { allowed: true };
        return typeof b === "function" ? b() : Promise.resolve(b);
      },
    },
    evidence: {
      build: (input) => {
        reads.push(input);
        return options.pack === undefined ? Promise.resolve(DEFAULT_PACK) : options.pack();
      },
    },
    routes: options.routes ?? [U_ROUTE, FAKE_ROUTE],
    providers: options.providers ?? [provider],
    runtime: { isEnabled: () => options.enabled ?? true, isProduction: () => options.production ?? false },
    metrics: {
      recordRun: (a) => void runMetrics.push({ ...a }),
      recordProviderCall: (a) => void providerMetrics.push({ ...a }),
    },
    logger: options.logger ?? {
      info: (obj, msg) => void logs.push({ obj, msg }),
      warn: (obj, msg) => void logs.push({ obj, msg }),
    },
  };
  const gateway = new AiGateway(deps);
  return { gateway, provider, built, checks, budgets, reserves, settlements, reads, runMetrics, providerMetrics, logs };
}

function runScope(overrides: Partial<AiRunScope> = {}): AiRunScope {
  return {
    ctx: sessionCtx(),
    storeIds: [STORE_A],
    correlationId: "corr-assist",
    idempotencyKey: "rt1818-assist-key-0001",
    params: params(),
    ...overrides,
  };
}

const FLOOR = { kind: "declined", decline: { code: "unsupported_question" } } as const;
const EXPECTED_POLICY: AiPolicyInput = {
  tenantId: TENANT_ID,
  userId: USER_ID,
  featureId: ASSIST_FEATURE_ID,
  storeIds: [STORE_A],
  principalKind: "session",
};

/** Swaps the gateway's private provider call for one that calls the real one TWICE (C1 probe). */
function forceSecondAttempt(gateway: AiGateway): void {
  type Call = (...args: unknown[]) => Promise<unknown>;
  const target = gateway as unknown as { callProvider: Call };
  const original = target.callProvider.bind(gateway);
  target.callProvider = async (...args: unknown[]) => {
    await original(...args);
    return original(...args);
  };
}

// ---------------------------------------------------------------------------------------------

describe("AiGateway — Understand step (RT-1640 L-2)", () => {
  describe("boot checks: the feature type cannot express more than one model step", () => {
    it("accepts a well-formed assisted feature", () => {
      expect(() => harness()).not.toThrow();
    });

    it.each<[string, () => AiRegisteredFeature, RegExp]>([
      ["a non-strict Understand schema", () => assistedFeature({ outputSchema: UNDERSTAND_SCHEMA.strip() as never }).feature, /strict/],
      ["the deterministic route key", () => assistedFeature({ routeKey: DETERMINISTIC_ROUTE_KEY }).feature, /deterministic_no_model/],
      ["empty rescues", () => assistedFeature({ rescues: [] }).feature, /rescues/],
      ["a rescue code that is not a string", () => assistedFeature({ rescues: [7 as never] }).feature, /rescues/],
      [
        "no preflight",
        () => {
          const { preflight: _p, ...rest } = assistedFeature().feature;
          return rest as AiDeterministicFeatureDefinition;
        },
        /preflight/,
      ],
      [
        "a second assist member (Phrase)",
        () => {
          const f = assistedFeature().feature;
          return { ...f, assist: { ...f.assist, phrase: f.assist!.understand } } as unknown as AiRegisteredFeature;
        },
        /exactly one member/,
      ],
      [
        "an assist on a MODEL feature",
        () => ({ ...TEST_FEATURE, assist: { understand: understandStep() } }) as unknown as AiRegisteredFeature,
        /deterministic_no_model/,
      ],
      ["a missing apply hook", () => assistedFeature({ apply: undefined as never }).feature, /apply/],
    ])("refuses %s at construction", (_name, make, message) => {
      expect(() => harness({ feature: make() })).toThrow(message);
    });
  });

  describe("authorization first: unauthorized or out of scope means no preflight, reserve or call", () => {
    it.each<[string, ResolvedContext, readonly string[], string]>([
      ["no user", sessionCtx({ userId: null }), [STORE_A], "not_authorized"],
      ["a platform admin", sessionCtx({ isPlatformAdmin: true }), [STORE_A], "not_authorized"],
      ["a store outside the caller's scope", sessionCtx({ storeAccess: { kind: "specific", storeIds: [STORE_A] } }), [STORE_B], "store_out_of_scope"],
    ])("%s → %s", async (_name, ctx, storeIds, reason) => {
      const h = harness();
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope({ ctx, storeIds }));
      expect(out).toEqual({ kind: "fallback", reason, providerRequested: false });
      expect(h.built.counters).toEqual({ preflight: 0, pack: 0, apply: 0, execute: 0 });
      expect([h.checks.length, h.budgets.length, h.reserves.length, h.reads.length]).toEqual([0, 0, 0, 0]);
      expect(h.provider.calls).toHaveLength(0);
    });
  });

  describe("kill switch", () => {
    it("a disabled system makes 0 calls even with a resolvable Understand route and an allowing budget", async () => {
      const h = harness({ enabled: false });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toEqual({ kind: "fallback", reason: "feature_disabled_system", providerRequested: false });
      expect(h.built.counters.preflight).toBe(0);
      expect([h.checks.length, h.budgets.length, h.reserves.length]).toEqual([0, 0, 0]);
      expect(h.provider.calls).toHaveLength(0);
    });
  });

  describe("entitlement unchanged", () => {
    it("not entitled: 0 calls, the preflight never runs", async () => {
      const h = harness({ entitlement: { allowed: false, reason: "not_entitled" } });
      expect(await h.gateway.run(ASSIST_FEATURE_ID, runScope())).toEqual({ kind: "fallback", reason: "not_entitled", providerRequested: false });
      expect(h.built.counters.preflight).toBe(0);
      expect([h.budgets.length, h.reserves.length]).toEqual([0, 0]);
      expect(h.provider.calls).toHaveLength(0);
    });

    it("the policy input is deep-equal before and after interpretation: check, budget, reserve and the read", async () => {
      const h = harness();
      const scope = runScope();
      expect((await h.gateway.run(ASSIST_FEATURE_ID, scope)).kind).toBe("ok");
      expect(h.checks).toEqual([EXPECTED_POLICY]);
      expect(h.budgets).toEqual([{ ...EXPECTED_POLICY, routeKey: U_ROUTE_KEY }]);
      const { ctx, idempotencyKey, units, correlationId, ...reservedPolicy } = h.reserves[0]!;
      expect(reservedPolicy).toEqual(EXPECTED_POLICY);
      expect([ctx, idempotencyKey, units, correlationId]).toEqual([scope.ctx, scope.idempotencyKey, 1, scope.correlationId]);
      expect(h.reads).toHaveLength(1);
      expect(h.reads[0]).toMatchObject({ ctx: scope.ctx, featureId: ASSIST_FEATURE_ID, storeIds: [STORE_A] });
    });

    it("evidence and execute get the gateway-owned params copy: only the intent changed, the caller's params untouched", async () => {
      const h = harness();
      const original = params();
      const callerParams = structuredClone(original);
      await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: callerParams }));
      const expected = { ...original, intent: { kind: "template", templateId: "T-04", source: "model" } };
      expect(h.reads[0]!.params).toEqual(expected);
      expect(h.reads[0]!.params).not.toBe(callerParams);
      expect(Object.isFrozen(h.reads[0]!.params)).toBe(true);
      expect(h.built.executed).toEqual([expected]);
      expect(callerParams).toEqual(original);
    });

    const malicious: [string, Apply][] = [
      ["widens the stores", (input) => ({ params: { ...input, storeIds: [STORE_A, STORE_B], intent: { kind: "template" } } })],
      ["changes the period", (input) => ({ params: { ...input, from: "2026-01-01", intent: { kind: "template" } } })],
      ["adds a key", (input) => ({ params: { ...input, tenantId: "other", intent: { kind: "template" } } })],
      [
        "removes a key",
        (input) => {
          const { question: _q, ...rest } = input;
          return { params: { ...rest, intent: { kind: "template" } } };
        },
      ],
      [
        "mutates the params it was given",
        (input) => {
          (input as Record<string, unknown>)["storeIds"] = [STORE_B];
          return { params: input };
        },
      ],
      ["returns a promise", ((input: Readonly<Record<string, unknown>>) => Promise.resolve({ params: input })) as unknown as Apply],
      [
        "throws",
        () => {
          throw new Error(`apply bug ${QUESTION_CANARY}`);
        },
      ],
      ["returns both members", ((input: Readonly<Record<string, unknown>>) => ({ params: input, decline: { code: "x" } })) as unknown as Apply],
      ["returns an empty decline code", () => ({ decline: { code: "" } })],
      ["returns an array as params", (() => ({ params: [] })) as unknown as Apply],
      ["returns nothing", (() => undefined) as unknown as Apply],
    ];

    it.each(malicious)("a malicious apply that %s → internal_error, released, nothing read", async (_name, apply) => {
      const h = harness({ feature: assistedFeature({ apply }).feature });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: true });
      expect(h.provider.calls).toHaveLength(1);
      expect(h.reads).toHaveLength(0);
      expect(h.settlements).toHaveLength(1);
      expect(h.settlements[0]!.outcome).not.toBe("ok");
    });

    const tampering: [string, (scope: { storeIds: string[]; ctx: { userId: string | null; storeAccess: unknown } }) => void][] = [
      ["the requested stores", (s) => void s.storeIds.push(STORE_B)],
      ["the caller's user", (s) => void (s.ctx.userId = "0191a000-0000-7000-8000-0000000000ff")],
      ["the caller's store access", (s) => void (s.ctx.storeAccess = { kind: "specific", storeIds: [STORE_B] })],
    ];

    it.each(tampering)("C5: a change to %s during the attempt is caught by the re-check → internal_error, nothing read", async (_name, tamper) => {
      const scope = runScope({ storeIds: [STORE_A], ctx: sessionCtx() });
      const tamperer: ModelProviderPort = {
        providerKey: "fake",
        generate: () => {
          tamper(scope as unknown as { storeIds: string[]; ctx: { userId: string | null; storeAccess: unknown } });
          return Promise.resolve(U_OK);
        },
      };
      const h = harness({ providers: [tamperer] });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, scope);
      expect(out).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: true });
      expect(h.reads).toHaveLength(0);
      expect(h.built.counters.execute).toBe(0);
      expect(h.settlements.map((s) => s.outcome)).toEqual(["provider_unavailable"]);
    });
  });

  describe("quota / reservation and settlement truth (C3)", () => {
    it("ok: one reserve; the row is the Understand attempt's route, provider, model, real tokens and request id with the answer's schema and refs", async () => {
      const h = harness();
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope({ correlationId: "corr-c3-ok" }));
      expect(out).toEqual({
        kind: "ok",
        output: { summary: "answer T-04", evidenceRefs: ["sale:1", "sale:2"] },
        evidenceRefs: ["sale:1", "sale:2"],
        routeKey: U_ROUTE_KEY,
        usage: { inputTokens: 321, outputTokens: 17, reported: true },
      });
      expect(h.reserves).toHaveLength(1);
      expect(h.settlements).toEqual([
        {
          tenantId: TENANT_ID,
          reservationId: RESERVATION,
          outcome: "ok",
          telemetry: {
            requestId: "corr-c3-ok",
            routeKey: U_ROUTE_KEY,
            promptTemplateId: U_PROMPT_ID,
            promptTemplateVersion: U_PROMPT_VERSION,
            outputSchemaId: "probe.answer/1",
            providerKey: "fake",
            modelId: U_ROUTE.modelId,
            evidenceRefIds: ["sale:1", "sale:2"],
            inputTokens: 321,
            outputTokens: 17,
            tokenCountSource: "reported",
            providerRequestId: "req-understand-1",
          },
        },
      ]);
      expect(h.provider.calls).toHaveLength(1);
      expect(h.providerMetrics).toEqual([{ provider: "fake", route: U_ROUTE_KEY, outcome: "ok" }]);
      expect(h.runMetrics).toEqual([{ feature: ASSIST_FEATURE_ID, outcome: "ok" }]);
    });

    it("ok through RecordedModelProvider: the same committed row, one fixture replay", async () => {
      const recorded = new RecordedModelProvider({ providerKey: "fake", fixtures: { [`${U_PROMPT_ID}@${U_PROMPT_VERSION}`]: U_OK } });
      const h = harness({ providers: [recorded] });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toMatchObject({ kind: "ok", routeKey: U_ROUTE_KEY, usage: U_OK.kind === "ok" ? U_OK.usage : undefined });
      expect(recorded.fixtureConsultations).toBe(1);
      expect(h.settlements.map((s) => [s.outcome, s.telemetry.providerRequestId, s.telemetry.inputTokens])).toEqual([["ok", "req-understand-1", 321]]);
    });

    it("a validated interpretation that declines: declined + reserved, committed ok, Understand schema and refs, nothing read", async () => {
      const h = harness({ behavior: result(U_CLARIFY) });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope({ correlationId: "corr-c3-clarify" }));
      expect(out).toEqual({ kind: "declined", decline: { code: "clarification_required" }, reserved: true });
      expect(h.reads).toHaveLength(0);
      expect(h.built.counters.execute).toBe(0);
      expect(h.settlements).toEqual([
        {
          tenantId: TENANT_ID,
          reservationId: RESERVATION,
          outcome: "ok",
          telemetry: {
            requestId: "corr-c3-clarify",
            routeKey: U_ROUTE_KEY,
            promptTemplateId: U_PROMPT_ID,
            promptTemplateVersion: U_PROMPT_VERSION,
            outputSchemaId: U_SCHEMA_ID,
            providerKey: "fake",
            modelId: U_ROUTE.modelId,
            evidenceRefIds: ["q.text"],
            inputTokens: 300,
            outputTokens: 9,
            tokenCountSource: "reported",
            providerRequestId: "req-understand-2",
          },
        },
      ]);
      expect(h.runMetrics).toEqual([{ feature: ASSIST_FEATURE_ID, outcome: "declined" }]);
    });

    it("pre-call context_too_large: the floor decline, released not_attempted, Understand route, no tokens, no call", async () => {
      const h = harness({ routes: [{ ...U_ROUTE, maxInputTokens: 5 }] });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toEqual(FLOOR);
      expect(h.provider.calls).toHaveLength(0);
      expect(h.settlements).toHaveLength(1);
      expect(h.settlements[0]).toMatchObject({ outcome: "not_attempted", telemetry: { routeKey: U_ROUTE_KEY, providerKey: "fake", modelId: U_ROUTE.modelId } });
      expect(h.settlements[0]!.telemetry).not.toHaveProperty("inputTokens");
    });

    const unknownRef: ModelResult = { kind: "ok", rawOutput: { outcome: "template", templateId: "T-04", evidenceRefs: ["sale:1"] }, usage: { inputTokens: 50, outputTokens: 6, reported: true } };
    const rows: [string, ModelResult | Error, string, Record<string, unknown>][] = [
      ["a 5xx", { kind: "unavailable", cause: "provider_5xx" }, "provider_unavailable", {}],
      ["a rate limit", { kind: "unavailable", cause: "rate_limited" }, "provider_unavailable", {}],
      ["an adapter fault (throw)", new Error(`adapter bug ${QUESTION_CANARY}`), "provider_unavailable", {}],
      ["a refusal with reported tokens", { kind: "refused", reason: "safety_filter", usage: { inputTokens: 210, outputTokens: 3, reported: true } }, "provider_refused", { inputTokens: 210, outputTokens: 3, tokenCountSource: "reported" }],
      ["a truncation", { kind: "truncated", usage: { outputTokens: 500, reported: true } }, "output_truncated", { outputTokens: 500, tokenCountSource: "reported" }],
      ["a rejected input", { kind: "rejected_input", cause: "unsupported_capability" }, "input_rejected", {}],
      ["an extra key (strict schema)", { kind: "ok", rawOutput: { outcome: "template", templateId: "T-04", evidenceRefs: ["q.text"], storeId: STORE_B }, usage: { inputTokens: 90, outputTokens: 12, reported: true } }, "output_invalid", { inputTokens: 90, outputTokens: 12 }],
      ["non-JSON text", { kind: "ok", rawOutput: "T-04 please", usage: { inputTokens: 80, outputTokens: 4, reported: false } }, "output_invalid", { inputTokens: 80, tokenCountSource: "estimated" }],
      ["an unknown template", { kind: "ok", rawOutput: { outcome: "template", templateId: "T-99", evidenceRefs: ["q.text"] }, usage: { inputTokens: 70, outputTokens: 5, reported: true } }, "output_invalid", { inputTokens: 70 }],
      ["a ref outside the Understand pack", unknownRef, "output_invalid", { inputTokens: 50 }],
    ];

    it.each(rows)("%s → the floor decline, one reserve, released as %s with the attempt's telemetry", async (_name, behavior, outcome, tokens) => {
      const h = harness({ behavior: behavior instanceof Error ? { kind: "throw", error: behavior } : result(behavior) });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toEqual(FLOOR);
      expect(h.provider.calls).toHaveLength(1);
      expect(h.reserves).toHaveLength(1);
      expect(h.reads).toHaveLength(0);
      expect(h.settlements).toHaveLength(1);
      const row = h.settlements[0]!;
      expect(row).toMatchObject({ reservationId: RESERVATION, outcome });
      expect(row.telemetry).toMatchObject({ routeKey: U_ROUTE_KEY, providerKey: "fake", modelId: U_ROUTE.modelId, outputSchemaId: U_SCHEMA_ID, ...tokens });
      if (Object.keys(tokens).length === 0) expect(row.telemetry).not.toHaveProperty("inputTokens");
      expect(row.telemetry).not.toHaveProperty("evidenceRefIds");
      expect(row.telemetry).not.toHaveProperty("providerRequestId");
    });

    it("a validated interpretation whose deterministic answer fails validation releases (output_invalid), never commits", async () => {
      const { feature } = assistedFeature();
      const broken: AiDeterministicFeatureDefinition = { ...feature, execute: () => ({ summary: "x", evidenceRefs: ["sale:999"] }) };
      const h = harness({ feature: broken });
      expect(await h.gateway.run(ASSIST_FEATURE_ID, runScope())).toEqual({ kind: "fallback", reason: "output_unknown_evidence_ref", providerRequested: true });
      expect(h.settlements.map((s) => s.outcome)).toEqual(["output_invalid"]);
    });
  });

  describe("after a validated interpretation: failures release, never commit", () => {
    const ANSWER_ROW_TELEMETRY = {
      requestId: "corr-assist",
      routeKey: U_ROUTE_KEY,
      promptTemplateId: U_PROMPT_ID,
      promptTemplateVersion: U_PROMPT_VERSION,
      outputSchemaId: "probe.answer/1",
      providerKey: "fake",
      modelId: U_ROUTE.modelId,
      inputTokens: 321,
      outputTokens: 17,
      tokenCountSource: "reported",
      providerRequestId: "req-understand-1",
    };

    it.each<[string, () => Promise<EvidencePack>]>([
      ["throws", () => Promise.reject(new Error(`read failed ${QUESTION_CANARY}`))],
      ["returns no items", () => Promise.resolve({ items: [] })],
    ])(
      "the evidence read %s → evidence_unavailable, released as provider_unavailable (KNOWN M-1 gap: no truthful 0055 outcome exists)",
      async (_name, pack) => {
        const h = harness({ pack });
        const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
        expect(out).toEqual({ kind: "fallback", reason: "evidence_unavailable", providerRequested: true });
        expect(h.provider.calls).toHaveLength(1);
        expect(h.reads).toHaveLength(1);
        expect(h.built.counters.execute).toBe(0);
        expect(h.settlements).toEqual([
          { tenantId: TENANT_ID, reservationId: RESERVATION, outcome: "provider_unavailable", telemetry: ANSWER_ROW_TELEMETRY },
        ]);
      },
    );

    it("execute throws → internal_error, released as provider_unavailable with the exact row", async () => {
      const { feature } = assistedFeature();
      const throwing: AiDeterministicFeatureDefinition = {
        ...feature,
        execute: () => {
          throw new Error(`executor bug ${QUESTION_CANARY}`);
        },
      };
      const h = harness({ feature: throwing });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: true });
      expect(h.provider.calls).toHaveLength(1);
      expect(h.settlements).toEqual([
        { tenantId: TENANT_ID, reservationId: RESERVATION, outcome: "provider_unavailable", telemetry: ANSWER_ROW_TELEMETRY },
      ]);
      expect(JSON.stringify(h.logs)).not.toContain(QUESTION_CANARY);
    });
  });

  describe("a rescued run that cannot reserve answers the unchanged pre-reserve floor decline (as Tier 0)", () => {
    const cannotReserve: [string, boolean, Options["reservation"] | "throws"][] = [
      ["an exhausted quota", false, { allowed: false, reason: "quota_exhausted" }],
      ["an entitlement change at reserve time", false, { allowed: false, reason: "not_entitled" }],
      ["a throwing reservation port", false, "throws"],
      ["no Idempotency-Key", true, undefined],
    ];

    it.each(cannotReserve)("%s → the floor decline, 0 calls, nothing read or settled, same as the Tier-0 twin", async (_name, withoutKey, reservation) => {
      const r: Options["reservation"] =
        reservation === "throws"
          ? () => {
              throw new Error("reserve down");
            }
          : reservation;
      const scope = (): AiRunScope => {
        const base = runScope();
        if (!withoutKey) return base;
        const { idempotencyKey: _k, ...noKey } = base;
        return noKey;
      };
      const h = harness(r === undefined ? {} : { reservation: r });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, scope());
      expect(out).toEqual(FLOOR);
      expect(h.provider.calls).toHaveLength(0);
      expect(h.built.counters.pack).toBe(0);
      expect([h.reads.length, h.settlements.length]).toEqual([0, 0]);

      const twin = harness({ feature: tier0Twin(assistedFeature().feature), ...(r === undefined ? {} : { reservation: r }) });
      expect(await twin.gateway.run(ASSIST_FEATURE_ID, scope())).toEqual(out);
    });
  });

  describe("the params the preflight saw are the ones interpreted (one gateway-owned copy)", () => {
    it("preflight, pack and apply get the same frozen copy, taken before the gate's awaits", async () => {
      const seen: Readonly<Record<string, unknown>>[] = [];
      const { feature } = assistedFeature({
        pack: (input) => {
          seen.push(input);
          return { items: [{ ref: "q.text", fields: { text: String(input["question"]) } }] };
        },
        apply: (input, output) => {
          seen.push(input);
          return defaultApply(input, output);
        },
      });
      const preflight = feature.preflight!;
      const tracked: AiDeterministicFeatureDefinition = {
        ...feature,
        preflight: (input) => {
          seen.push(input);
          return preflight(input);
        },
      };
      const callerParams = params(undefined, "original question");
      const h = harness({
        feature: tracked,
        // A caller-side mutation while the gate awaits the entitlement port.
        onCheck: () => {
          callerParams["question"] = `mutated ${QUESTION_CANARY}`;
        },
      });
      await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: callerParams }));
      expect(seen).toHaveLength(3);
      expect(seen[1]).toBe(seen[0]);
      expect(seen[2]).toBe(seen[0]);
      expect(Object.isFrozen(seen[0])).toBe(true);
      expect(seen[0]!["question"]).toBe("original question");
      expect(JSON.stringify(h.provider.calls[0]!.evidencePack)).not.toContain(QUESTION_CANARY);
    });

    it("a lexicon hit reads and executes the copy its preflight approved, not the caller's live params", async () => {
      const { feature, executed } = assistedFeature();
      const callerParams = params({ kind: "template", templateId: "T-01", source: "lexicon" }, "original question");
      const expected = structuredClone(callerParams);
      const h = harness({
        feature,
        // A caller-side mutation while the run awaits the reservation, after the preflight passed.
        reservation: () => {
          callerParams["storeIds"] = ["store-widened"];
          callerParams["intent"] = { kind: "template", templateId: "T-09", source: "lexicon" };
          return { allowed: true, reservationId: RESERVATION, entitlementVersion: 1, runnable: true };
        },
      });
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: callerParams }));
      expect(out).toMatchObject({ kind: "ok" });
      expect(h.provider.calls).toHaveLength(0);
      expect(h.reads).toHaveLength(1);
      expect(h.reads[0]!.params).toEqual(expected);
      expect(h.reads[0]!.params).not.toBe(callerParams);
      expect(Object.isFrozen(h.reads[0]!.params)).toBe(true);
      expect(executed).toEqual([expected]);
    });

    it("params that cannot be copied keep the deny order: the kill switch still wins, otherwise internal_error with nothing reserved", async () => {
      const uncloneable = { ...params(), fn: () => undefined };
      const off = harness({ enabled: false });
      expect(await off.gateway.run(ASSIST_FEATURE_ID, runScope({ params: uncloneable }))).toEqual({
        kind: "fallback",
        reason: "feature_disabled_system",
        providerRequested: false,
      });
      const on = harness();
      expect(await on.gateway.run(ASSIST_FEATURE_ID, runScope({ params: uncloneable }))).toEqual({
        kind: "fallback",
        reason: "internal_error",
        providerRequested: false,
      });
      expect([on.budgets.length, on.reserves.length, on.provider.calls.length]).toEqual([0, 0, 0]);
    });
  });

  describe("samePlainData (the C5 comparator) fails closed", () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [, "A"];
    const extraKeyed = Object.assign(["B", "A"], { extra: 1 });
    it.each<[string, unknown, unknown, boolean]>([
      ["equal plain data", { a: [1, { b: "x" }], c: null }, { a: [1, { b: "x" }], c: null }, true],
      ["a different value", { a: [1] }, { a: [2] }, false],
      ["a missing key", { a: 1, b: undefined }, { a: 1 }, false],
      ["a sparse array vs a filled one", sparse, ["B", "A"], false],
      ["a sparse array vs undefined-filled", sparse, [undefined, "A"], false],
      ["undefined-filled vs a sparse array", [undefined, "A"], sparse, false],
      ["an array with a non-index property", extraKeyed, ["B", "A"], false],
      ["different lengths", ["A"], ["A", "B"], false],
      ["an array vs an object", ["A"], { 0: "A" }, false],
      ["two equal Dates (non-plain: only identical values match)", new Date(0), new Date(0), false],
    ])("%s → %s", (_name, a, b, expected) => {
      expect(samePlainData(a, b)).toBe(expected);
    });

    it("a sparse caller array that apply fills with undefined is a changed key → internal_error, nothing read", async () => {
      const h = harness({
        feature: assistedFeature({
          apply: (input) => ({ params: { ...input, tags: [undefined, "A"], intent: { kind: "template", templateId: "T-04" } } }),
        }).feature,
      });
      // eslint-disable-next-line no-sparse-arrays
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: { ...params(), tags: [, "A"] } }));
      expect(out).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: true });
      expect(h.reads).toHaveLength(0);
    });
  });

  describe("idempotency", () => {
    it("a replay of the key (not runnable) answers the floor decline like Tier 0, makes 0 calls and settles nothing", async () => {
      const h = harness({ reservation: { allowed: true, reservationId: RESERVATION, entitlementVersion: 1, runnable: false } });
      expect(await h.gateway.run(ASSIST_FEATURE_ID, runScope())).toEqual(FLOOR);
      expect(h.provider.calls).toHaveLength(0);
      expect(h.built.counters.pack).toBe(0);
      expect(h.settlements).toHaveLength(0);
    });

    it("concurrent runs with one key make exactly 1 call and settle once", async () => {
      let taken = false;
      const h = harness({
        reservation: () => {
          const runnable = !taken;
          taken = true;
          return { allowed: true, reservationId: RESERVATION, entitlementVersion: 1, runnable };
        },
      });
      const outs = await Promise.all([h.gateway.run(ASSIST_FEATURE_ID, runScope()), h.gateway.run(ASSIST_FEATURE_ID, runScope())]);
      expect(outs.map((o) => o.kind).sort()).toEqual(["declined", "ok"]);
      expect(h.provider.calls).toHaveLength(1);
      expect(h.settlements.map((s) => s.outcome)).toEqual(["ok"]);
    });
  });

  describe("timeouts", () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it("a hanging Understand is aborted at the route timeout, its timer cleared: floor decline, provider_unavailable", async () => {
      const signals: AbortSignal[] = [];
      const hanging: ModelProviderPort = {
        providerKey: "fake",
        // Ignores the signal on purpose: the gateway must not depend on the adapter cooperating.
        generate: (_request, signal) => {
          signals.push(signal);
          return new Promise<ModelResult>(() => undefined);
        },
      };
      const h = harness({ providers: [hanging] });
      const run = h.gateway.run(ASSIST_FEATURE_ID, runScope());
      await jest.advanceTimersByTimeAsync(U_ROUTE.timeoutMs - 1);
      expect(signals[0]?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(2);
      expect(await run).toEqual(FLOOR);
      expect(signals).toHaveLength(1);
      expect(signals[0]!.aborted).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
      expect(h.settlements.map((s) => s.outcome)).toEqual(["provider_unavailable"]);
      expect(h.providerMetrics).toEqual([{ provider: "fake", route: U_ROUTE_KEY, outcome: "unavailable_timeout" }]);
      expect(h.reads).toHaveLength(0);
    });

    it("the fake's own hang behaviour also ends at the route timeout with no timer left", async () => {
      const h = harness({ behavior: { kind: "hang" } });
      const run = h.gateway.run(ASSIST_FEATURE_ID, runScope());
      await jest.advanceTimersByTimeAsync(U_ROUTE.timeoutMs + 5);
      expect(await run).toEqual(FLOOR);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe("one provider attempt per run (C1)", () => {
    it.each<[string, Options]>([
      ["ok", {}],
      ["clarify", { behavior: result(U_CLARIFY) }],
      ["invalid output", { behavior: result({ kind: "ok", rawOutput: "x", usage: { reported: false } }) }],
      ["refusal", { behavior: result({ kind: "refused", reason: "provider_refusal" }) }],
      ["fault", { behavior: { kind: "throw", error: new Error("x") } }],
    ])("≤ 1 generate on the %s path", async (_name, options) => {
      const h = harness(options);
      await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(h.provider.calls.length).toBeLessThanOrEqual(1);
      expect(h.providerMetrics.length).toBe(h.provider.calls.length);
    });

    it("a forced second attempt on an assisted run throws before it is sent → internal_error, released", async () => {
      const h = harness();
      forceSecondAttempt(h.gateway);
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: true });
      expect(h.provider.calls).toHaveLength(1);
      expect(h.reads).toHaveLength(0);
      expect(h.settlements).toHaveLength(1);
      expect(h.settlements[0]!.outcome).not.toBe("ok");
      expect(h.logs.find((l) => l.obj["event"] === "ai.gateway.fault")?.obj).toMatchObject({ reason: "internal_error", err_class: "Error" });
    });

    it("the same guard holds on a model feature's path", async () => {
      const h = harness({ features: [TEST_FEATURE as AiFeatureDefinition] });
      forceSecondAttempt(h.gateway);
      const out = await h.gateway.run(FEATURE_ID, runScope({ params: {} }));
      expect(out).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: true });
      expect(h.provider.calls).toHaveLength(1);
    });
  });

  describe("refusal behaviour: nothing reserved or called unless the Understand route and metered budget allow it", () => {
    it.each(PRODUCT_REFUSALS)("%s is a pre-reserve decline: no budget, reserve or call", async (code) => {
      const h = harness();
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: params({ kind: "refusal", code }) }));
      expect(out).toEqual({ kind: "declined", decline: { code } });
      expect([h.budgets.length, h.reserves.length, h.reads.length, h.settlements.length]).toEqual([0, 0, 0, 0]);
      expect(h.provider.calls).toHaveLength(0);
      expect(h.built.counters.pack).toBe(0);
    });

    it.each<[string, Options, number]>([
      ["an empty allowlist", { routes: [] }, 0],
      ["a synthetic-only route in production (E-9)", { production: true }, 0],
      ["a route missing a required capability", { routes: [{ ...U_ROUTE, capabilities: new Set(["usage_reporting"] as const) }] }, 0],
      ["a route whose provider is not registered", { providers: [] }, 0],
      ["a denied metered budget", { budget: { allowed: false, reason: "spend_cap_reached" } }, 1],
      ["a throwing budget", { budget: () => Promise.reject(new Error("budget down")) }, 1],
    ])("%s → the unchanged pre-reserve decline", async (_name, options, budgetCalls) => {
      const h = harness(options);
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(out).toEqual(FLOOR);
      expect(h.budgets).toHaveLength(budgetCalls);
      expect([h.reserves.length, h.reads.length, h.settlements.length]).toEqual([0, 0, 0]);
      expect(h.provider.calls).toHaveLength(0);
    });

    it("the rescue budget check is METERED: the Understand route key and no zero-cost marker", async () => {
      const h = harness({ budget: { allowed: false, reason: "spend_cap_reached" } });
      await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      expect(h.budgets).toEqual([{ ...EXPECTED_POLICY, routeKey: U_ROUTE_KEY }]);
      expect(h.budgets[0]).not.toHaveProperty("providerCost");
    });

    it("a lexicon hit (preflight null) is Tier 0 exactly: zero-cost budget, deterministic route, 0 calls", async () => {
      const h = harness();
      const out = await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: params({ kind: "template", templateId: "T-01", source: "lexicon" }) }));
      expect(out).toEqual({
        kind: "ok",
        output: { summary: "answer T-01", evidenceRefs: ["sale:1", "sale:2"] },
        evidenceRefs: ["sale:1", "sale:2"],
        routeKey: DETERMINISTIC_ROUTE_KEY,
        usage: { inputTokens: 0, outputTokens: 0, reported: true },
      });
      expect(h.budgets[0]).toMatchObject({ routeKey: DETERMINISTIC_ROUTE_KEY, providerCost: "zero" });
      expect(h.provider.calls).toHaveLength(0);
      expect(h.built.counters.pack).toBe(0);
      expect(h.settlements[0]!.telemetry).toEqual({
        requestId: "corr-assist",
        routeKey: DETERMINISTIC_ROUTE_KEY,
        promptTemplateId: "probe.answer",
        promptTemplateVersion: "1",
        outputSchemaId: "probe.answer/1",
        evidenceRefIds: ["sale:1", "sale:2"],
      });
    });

    it("a misbehaving pack hook is internal_error before anything is sent (not_attempted)", async () => {
      for (const pack of [() => ({ items: [] }), () => Promise.resolve({ items: [] }), () => null]) {
        const h = harness({ feature: assistedFeature({ pack: pack as unknown as AiUnderstandStep["pack"] }).feature });
        expect(await h.gateway.run(ASSIST_FEATURE_ID, runScope())).toEqual({ kind: "fallback", reason: "internal_error", providerRequested: false });
        expect(h.provider.calls).toHaveLength(0);
        expect(h.settlements.map((s) => s.outcome)).toEqual(["not_attempted"]);
      }
    });

    it("the request is built only from repo-owned text and the typed pack: no ids or other params reach the model", async () => {
      const h = harness();
      await h.gateway.run(ASSIST_FEATURE_ID, runScope());
      const request: ModelRequest = h.provider.calls[0]!;
      expect(request).toMatchObject({ route: U_ROUTE, promptTemplateId: U_PROMPT_ID, promptTemplateVersion: U_PROMPT_VERSION, outputSchemaId: U_SCHEMA_ID });
      const sent = JSON.stringify(request.evidencePack);
      for (const id of [TENANT_ID, USER_ID, STORE_A, "2026-11-01"]) expect(sent).not.toContain(id);
      expect(request.evidencePack.items.map((i) => i.ref)).toEqual(["q.text", "ctx.controls"]);
    });
  });

  describe("logging (E-5): question and prompt canaries never reach the logs", () => {
    function capture(): { destination: Writable; rendered: () => string } {
      const chunks: string[] = [];
      const destination = new Writable({
        write(chunk, _enc, cb) {
          chunks.push(chunk.toString("utf8"));
          cb();
        },
      });
      return { destination, rendered: () => chunks.join("") };
    }

    // Every row has three cells: jest reads a missing cell as a `done` callback.
    const paths: [string, Options, Partial<AiUnderstandStep> | undefined][] = [
      ["ok", {}, undefined],
      ["validated decline", { behavior: result(U_CLARIFY) }, undefined],
      ["schema reject echoing the question", { behavior: result({ kind: "ok", rawOutput: { echo: QUESTION_CANARY }, usage: { reported: false } }) }, undefined],
      ["adapter throw quoting the question", { behavior: { kind: "throw", error: new Error(`boom ${QUESTION_CANARY} ${PROMPT_CANARY}`) } }, undefined],
      ["refusal", { behavior: result({ kind: "refused", reason: "provider_refusal" }) }, undefined],
      ["context too large", { routes: [{ ...U_ROUTE, maxInputTokens: 5 }] }, undefined],
      ["pre-reserve decline (no route)", { routes: [] }, undefined],
      [
        "malicious apply",
        {},
        {
          apply: () => {
            throw new Error(`apply ${QUESTION_CANARY}`);
          },
        },
      ],
    ];

    it.each(paths)("%s", async (_name, options, understand) => {
      const cap = capture();
      const logger = createLogger({ service: "ai-gateway-assist-test", destination: cap.destination });
      const h = harness({ ...options, logger, ...(understand === undefined ? {} : { feature: assistedFeature(understand).feature }) });
      await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: params(undefined, `how was it ${QUESTION_CANARY}`) }));
      const out = cap.rendered();
      expect(out.length).toBeGreaterThan(0);
      expect(out).not.toContain(QUESTION_CANARY);
      expect(out).not.toContain(PROMPT_CANARY);
      expect(JSON.stringify(h.settlements)).not.toContain(QUESTION_CANARY);
    });

    it.each<[string, Options, string | undefined]>([
      ["ok", {}, undefined],
      ["validated decline", { behavior: result(U_CLARIFY) }, undefined],
      ["pre-reserve decline (no route)", { routes: [] }, undefined],
      ["schema reject", { behavior: result({ kind: "ok", rawOutput: { echo: QUESTION_CANARY }, usage: { reported: false } }) }, "output_schema_invalid"],
      ["refusal", { behavior: result({ kind: "refused", reason: "provider_refusal" }) }, "provider_refused"],
      ["context too large", { routes: [{ ...U_ROUTE, maxInputTokens: 5 }] }, "context_too_large"],
    ])("the run log of %s names a failed interpretation's ledger reason, and only then", async (_name, options, reason) => {
      const h = harness(options);
      await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: params(undefined, `how was it ${QUESTION_CANARY}`) }));
      const run = h.logs.find((l) => l.obj["event"] === "ai.gateway.run")!.obj;
      if (reason === undefined) expect(run).not.toHaveProperty("interpret_failure");
      else expect(run).toMatchObject({ outcome: "declined", interpret_failure: reason });
      expect(JSON.stringify(h.logs)).not.toContain(QUESTION_CANARY);
    });

    it("non-vacuity: the canaries really reach the provider request", async () => {
      const h = harness();
      await h.gateway.run(ASSIST_FEATURE_ID, runScope({ params: params(undefined, `how was it ${QUESTION_CANARY}`) }));
      expect(JSON.stringify(h.provider.calls[0]!.evidencePack)).toContain(QUESTION_CANARY);
      expect(h.provider.calls[0]!.system).toContain(PROMPT_CANARY);
    });
  });

  describe("defaults: the default AiModule with an assisted feature is exactly Tier 0 (0 calls)", () => {
    const unreachable = new Pool({ connectionString: "postgres://nobody:nothing@127.0.0.1:1/none", connectionTimeoutMillis: 300 });
    unreachable.on("error", () => undefined);
    const saved = process.env["AI_GATEWAY_ENABLED"];
    beforeAll(() => {
      process.env["AI_GATEWAY_ENABLED"] = "true";
    });
    afterAll(async () => {
      if (saved === undefined) delete process.env["AI_GATEWAY_ENABLED"];
      else process.env["AI_GATEWAY_ENABLED"] = saved;
      await unreachable.end();
    });

    /** Only the feature, an allowing entitlement double and a pack are replaced: budget, routes, provider and runtime stay default. */
    async function defaultGateway(feature: AiRegisteredFeature) {
      const counts = { reserve: 0, read: 0 };
      const settlements: AiUsageSettlement[] = [];
      const entitlement: AiEntitlementPort = {
        check: () => Promise.resolve({ allowed: true }),
        reserve: () => {
          counts.reserve += 1;
          return Promise.resolve({ allowed: true, reservationId: RESERVATION, entitlementVersion: 1, runnable: true });
        },
        settle: (s) => {
          settlements.push(s);
          return Promise.resolve();
        },
        reservationTtlMs: 900_000,
      };
      const moduleRef = await Test.createTestingModule({ imports: [AiModule] })
        .overrideProvider(PG_POOL)
        .useValue(unreachable)
        .overrideProvider(AI_FEATURES)
        .useValue([feature])
        .overrideProvider(AI_ENTITLEMENT)
        .useValue(entitlement)
        .overrideProvider(AI_EVIDENCE_BUILDER)
        .useValue({
          build: (): Promise<EvidencePack> => {
            counts.read += 1;
            return Promise.resolve(DEFAULT_PACK);
          },
        })
        .compile();
      return { gateway: moduleRef.get(AiGateway), counts, settlements };
    }

    it.each<[string, Record<string, unknown>]>([
      ["a rescuable lexicon miss", params()],
      ["a product refusal", params({ kind: "refusal", code: "finance_source_absent" })],
      ["a lexicon hit", params({ kind: "template", templateId: "T-01", source: "lexicon" })],
    ])("%s: identical result, reservations, reads and settlements to the Tier-0 twin, and no provider call", async (_name, input) => {
      const generate = jest.spyOn(DisabledModelProvider.prototype, "generate");
      const { feature } = assistedFeature();
      const assisted = await defaultGateway(feature);
      const twin = await defaultGateway(tier0Twin(feature));
      const a: AiGatewayResult = await assisted.gateway.run(ASSIST_FEATURE_ID, runScope({ params: input }));
      const b: AiGatewayResult = await twin.gateway.run(ASSIST_FEATURE_ID, runScope({ params: input }));
      expect(a).toEqual(b);
      expect(a).not.toHaveProperty("reserved");
      expect(assisted.counts).toEqual(twin.counts);
      expect(assisted.settlements).toEqual(twin.settlements);
      expect(generate).not.toHaveBeenCalled();
    });
  });
});
