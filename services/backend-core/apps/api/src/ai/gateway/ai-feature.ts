/**
 * AiFeatureDefinition — RT-655. One registered AI feature: repo-owned,
 * versioned, and provider-neutral (RT-643 §8 anti-lock-in: prompts and schemas
 * never depend on a vendor feature). Registered in code; there is no
 * tenant-supplied feature, prompt, route or model.
 */
import { z } from "zod";

import type { EvidencePack, ModelCapability } from "../ports/model-provider.port";

/**
 * The reserved route key of Tier 0 (RT-1542, RT-1527 D-1R section 2): a
 * deterministic run with no model, no provider and no provider cost. It is NOT
 * a `ModelRouteDescriptor`: no allowlist entry can use it and no model feature
 * can name it. The ledger records it verbatim as `route_key`.
 */
export const DETERMINISTIC_ROUTE_KEY = "deterministic_no_model";

/**
 * A MODEL feature (Tier 1 and above): resolved to an allowlisted provider route
 * and answered by a provider call. Unchanged by RT-1542. `tier` is absent or
 * "model"; the deterministic variant below is the only other tier.
 */
export interface AiFeatureDefinition<T = unknown> {
  readonly tier?: "model";
  /** e.g. "sync_doctor.explain_sale" (the D0 E1 route). */
  readonly featureId: string;
  /** Key into the static route allowlist. */
  readonly routeKey: string;
  readonly promptTemplateId: string;
  readonly promptTemplateVersion: string;
  /** Renders the system prompt from the repo-owned template. Never tenant text. */
  readonly renderSystemPrompt: () => string;
  /** Zod schema id + version, sent to the adapter for traceability. */
  readonly outputSchemaId: string;
  /** MUST be a strict object schema: extra fields are rejected, not stripped. */
  readonly outputSchema: z.ZodType<T>;
  /** The evidence refs the validated output cites; each must be in the pack sent. */
  readonly extractEvidenceRefs: (output: T) => readonly string[];
  /** Capabilities the route must declare (conformance-verified, never assumed). */
  readonly requiredCapabilities: readonly ModelCapability[];
}

/**
 * A product decline of a Tier-0 feature (RT-1539): the deterministic match
 * step refused the request (for example a finance or forecast question). It is
 * a successful outcome of the feature, NOT a gateway fallback: the `code`
 * belongs to the feature's own closed set and is never a gateway reason or a
 * metric label.
 */
export interface AiDeterministicDecline {
  readonly code: string;
}

/**
 * A Tier-0 feature (RT-1542): a pure, synchronous executor replaces the
 * provider call. It runs after authorize, kill switch, entitlement, budget
 * pre-check, the quota reservation and the evidence build, and its output is
 * validated by the same strict schema and evidence-ref check as model output.
 * There is no prompt, route descriptor, capability or provider.
 */
export interface AiDeterministicFeatureDefinition<T = unknown> {
  readonly tier: "deterministic_no_model";
  readonly featureId: string;
  readonly routeKey: typeof DETERMINISTIC_ROUTE_KEY;
  /** Ledger metadata: the repo-owned template id and version of the deterministic answer. */
  readonly promptTemplateId: string;
  readonly promptTemplateVersion: string;
  readonly outputSchemaId: string;
  /** MUST be a strict object schema, exactly as for a model feature. */
  readonly outputSchema: z.ZodType<T>;
  readonly extractEvidenceRefs: (output: T) => readonly string[];
  /**
   * Pure and synchronous: `(evidencePack, input) => output`. `input` is the
   * caller's raw `AiRunScope.params`: the Gateway does not validate it, so the
   * executor must treat it as untrusted. `evidencePack` is a frozen copy, so the
   * executor cannot widen the set of known refs. A throw, or an output that
   * fails validation, ends in a fallback and releases the reservation.
   */
  readonly execute: (pack: EvidencePack, input: Readonly<Record<string, unknown>>) => unknown;
  /**
   * RT-1539, optional. A pure, synchronous product check on the caller's raw
   * `AiRunScope.params` (an untrusted input, like `execute`'s). The Gateway
   * calls it AFTER the kill switch and the entitlement check and BEFORE the
   * budget pre-check and the quota reservation, so a decline reads no evidence,
   * reserves nothing and charges nothing. `null` continues; a decline ends the
   * run with `{ kind: "declined" }`. It gets a frozen copy of the params. A
   * throw, a returned promise or a malformed result is `internal_error` with
   * nothing reserved. Model features have no preflight.
   */
  readonly preflight?: (input: Readonly<Record<string, unknown>>) => AiDeterministicDecline | null;
  /**
   * RT-1640 L-2 (RT-1818), optional. One model-assisted Understand step, run by the Gateway inside
   * the same run when the `preflight` declines with a code in `understand.rescues`. There is no
   * second member (no Phrase), so the type cannot express a second model step, and the Gateway
   * refuses any other key at boot: one run never makes more than one provider attempt (C1).
   */
  readonly assist?: { readonly understand: AiUnderstandStep };
}

/**
 * The only `params` key an Understand step's `apply` may set or change (C5). Every other key of
 * the gateway-owned params copy must be deep-equal after `apply`, so the model can never widen
 * stores, period, tenant or any other input the caller's controls fixed.
 */
export const UNDERSTAND_PARAMS_KEY = "intent";

/**
 * A model-assisted Understand step (RT-1640 design v2 §3). It classifies a question the
 * deterministic floor declined into the feature's own typed intent. It never answers: the answer
 * is still the feature's deterministic `execute` over evidence read with the controls' params.
 *
 * It runs only after authorize, the kill switch, the entitlement check, the preflight, a budget
 * pre-check for `routeKey` (metered: no zero-cost marker) and the quota reservation.
 */
export interface AiUnderstandStep {
  /** An allowlisted MODEL route key; never `deterministic_no_model`. */
  readonly routeKey: string;
  readonly promptTemplateId: string;
  readonly promptTemplateVersion: string;
  /** Repo-owned text only; never tenant or question text. */
  readonly renderSystemPrompt: () => string;
  readonly outputSchemaId: string;
  /** MUST be a strict object schema (boot-checked), exactly as for a feature's output. */
  readonly outputSchema: z.ZodType<unknown>;
  /**
   * The evidence refs the validated output cites; each must be in the Understand pack. Not in the
   * design §3 sketch: the shared `validateOutput` needs it, as for every feature output.
   */
  readonly extractEvidenceRefs: (output: unknown) => readonly string[];
  readonly requiredCapabilities: readonly ModelCapability[];
  /** The preflight decline codes this step may rescue. Non-empty (boot-checked). */
  readonly rescues: readonly string[];
  /**
   * Pure and synchronous: an explicit typed projection of the params into the Understand pack.
   * Never forward a whole object. Gets a frozen copy of the gateway-owned params.
   */
  readonly pack: (params: Readonly<Record<string, unknown>>) => EvidencePack;
  /**
   * Pure and synchronous: merges the validated output into the params (only
   * `UNDERSTAND_PARAMS_KEY` may change), or declines. Gets frozen copies. A throw, a promise, a
   * malformed result or any other params change is a programmer error (`internal_error`).
   */
  readonly apply: (
    params: Readonly<Record<string, unknown>>,
    output: unknown,
  ) => { readonly params: Readonly<Record<string, unknown>> } | { readonly decline: AiDeterministicDecline };
}

/** Any feature the gateway can register. */
export type AiRegisteredFeature = AiFeatureDefinition | AiDeterministicFeatureDefinition;

export function isDeterministicFeature(
  feature: AiRegisteredFeature,
): feature is AiDeterministicFeatureDefinition {
  return feature.tier === "deterministic_no_model";
}

/**
 * Boot-time guard: a non-strict schema would silently accept (or strip) fields
 * a model invented, which defeats "Backend-Core validation is authoritative".
 * A programmer error, so it throws at construction, not at request time.
 */
export function assertStrictOutputSchema(
  feature: Pick<AiRegisteredFeature, "featureId" | "outputSchema">,
): void {
  const schema = feature.outputSchema;
  if (!(schema instanceof z.ZodObject) || schema._def.unknownKeys !== "strict") {
    throw new Error(
      `AI feature "${feature.featureId}": outputSchema must be a strict object schema ` +
        `(z.object({...}).strict()) so unknown fields are rejected.`,
    );
  }
}

/**
 * Boot-time guard for `assist` (RT-1640 L-2): only a Tier-0 feature may carry one, it has only
 * `understand`, whose output schema is strict, whose route is a model route, whose `rescues` is a
 * non-empty list of codes, and whose feature has a `preflight` (nothing else can decline to rescue).
 * A programmer error, so it throws at construction.
 */
export function assertFeatureAssist(feature: AiRegisteredFeature): void {
  const assist = (feature as { readonly assist?: unknown }).assist;
  if (assist === undefined) return;
  const fail: (why: string) => never = (why) => {
    throw new Error(`AI feature "${feature.featureId}": assist ${why}`);
  };
  if (!isDeterministicFeature(feature)) fail("is allowed only on a deterministic_no_model feature");
  if (feature.preflight === undefined) fail("requires a preflight");
  if (!isObject(assist) || Object.keys(assist).join(",") !== "understand") fail("must have exactly one member, understand");
  const step = (assist as { readonly understand?: unknown }).understand;
  if (!isObject(step)) fail("understand must be an object");
  assertUnderstandShape(step as Partial<AiUnderstandStep>, fail);
  assertStrictOutputSchema({
    featureId: `${feature.featureId} (assist.understand)`,
    outputSchema: (step as AiUnderstandStep).outputSchema,
  });
}

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

function assertUnderstandShape(step: Partial<AiUnderstandStep>, fail: (why: string) => never): void {
  if (!isNonEmptyString(step.routeKey)) fail("understand.routeKey must be a non-empty string");
  if (step.routeKey === DETERMINISTIC_ROUTE_KEY) fail(`understand.routeKey cannot be "${DETERMINISTIC_ROUTE_KEY}"`);
  for (const name of ["promptTemplateId", "promptTemplateVersion", "outputSchemaId"] as const) {
    if (!isNonEmptyString(step[name])) fail(`understand.${name} must be a non-empty string`);
  }
  for (const name of ["renderSystemPrompt", "extractEvidenceRefs", "pack", "apply"] as const) {
    if (typeof step[name] !== "function") fail(`understand.${name} must be a function`);
  }
  if (!Array.isArray(step.requiredCapabilities)) fail("understand.requiredCapabilities must be an array");
  const rescues: unknown = step.rescues;
  if (!Array.isArray(rescues) || rescues.length === 0 || !rescues.every(isNonEmptyString)) {
    fail("understand.rescues must be a non-empty list of decline codes");
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
