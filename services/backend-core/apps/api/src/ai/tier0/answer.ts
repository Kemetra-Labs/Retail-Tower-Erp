/**
 * RT-1667 — the parts of a Tier-0 "explain" answer that Manager Sales (`msx`) and Manager Ops
 * (`mox`) share: the block schemas (statement / table), the tier-0 ledger schema, the block type the
 * templates build, the refs an answer cites, the request rule both contracts state and the mapping
 * of a Gateway result to the contract's 200 body, the non-disclosing 404 or a fault. Each feature
 * keeps its own strict answer schema; only these pieces are common. Pure.
 */
import { z } from "zod";

import { DETERMINISTIC_ROUTE_KEY } from "../gateway/ai-feature";
import type { AiGatewayResult } from "../gateway/ai-gateway.types";
import { readFollowUp, type FollowUp } from "../language/follow-up";

export const AnswerRef = z.string().min(1).max(256);

export const Tier0Instant = z.string().datetime({ offset: true });

/** The fields every feature's (strict) table cell has: a cited value, a state label, the untrusted mark. */
export const TABLE_CELL_FIELDS = {
  ref: AnswerRef,
  value: z.union([z.string(), z.number().int(), z.null()]),
  label: z.string().min(1).optional(),
  untrusted: z.literal(true).optional(),
};

/**
 * The common part of a rendered fact cell: the value as the pack holds it, the label of a non-null
 * state value, and `untrusted` for the feature's untrusted unit (the client fences that cell).
 */
export function cellOfFact<E extends string>(
  ref: string,
  fact: { readonly value: string | number | null; readonly unit: string; readonly enum?: E },
  labelOf: (e: E, value: string | number) => string,
  untrustedUnit: string,
): { readonly ref: string; readonly value: string | number | null; readonly label?: string; readonly untrusted?: true } {
  return {
    ref,
    value: fact.value,
    ...(fact.unit === "state" && fact.enum !== undefined && fact.value !== null ? { label: labelOf(fact.enum, fact.value) } : {}),
    ...(fact.unit === untrustedUnit ? { untrusted: true as const } : {}),
  };
}

export const StatementBlockSchema = z
  .object({ type: z.literal("statement"), key: z.string().min(1), slots: z.record(z.string(), z.object({ ref: AnswerRef }).strict()) })
  .strict();

/** A strict table block over the feature's own (strict) cell schema. */
export function tableBlockSchema<C extends z.ZodTypeAny>(cell: C) {
  return z.object({ type: z.literal("table"), columns: z.array(z.string().min(1)).min(1), rows: z.array(z.array(cell).min(1)) }).strict();
}

/** The ledger metadata of a deterministic, model-free answer (routing tier 0). */
export const Tier0LedgerSchema = z
  .object({
    routeKey: z.literal("deterministic_no_model"),
    routing_tier: z.literal(0),
    task_class: z.string().min(1),
    classifier_version: z.string().min(1),
    catalogue_version: z.string().min(1),
    latency_ms: z.number().int().min(0),
  })
  .strict();

/** The fields of a source an answer lists, common to every feature (each adds its own `operationId`). */
export const ANSWER_SOURCE_FIELDS = {
  contractVersion: z.string().min(1),
  asOf: Tier0Instant.nullable(),
  readAt: Tier0Instant,
  complete: z.boolean(),
  pagesRead: z.number().int().min(0),
  rowsReturned: z.number().int().min(0).nullable(),
};

/** The ledger of a deterministic answer; the route sets the latency it measured (the renderer has no clock). */
export function tier0Ledger(taskClass: string, matchVersion: string, templatesVersion: string): z.infer<typeof Tier0LedgerSchema> {
  return { routeKey: "deterministic_no_model", routing_tier: 0, task_class: taskClass, classifier_version: matchVersion, catalogue_version: templatesVersion, latency_ms: 0 };
}

/** The earliest asOf of the sources (each source keeps its own; two are never merged), or null. */
export const earliestAsOf = (sources: readonly { readonly asOf: string | null }[]): string | null =>
  sources.map((s) => s.asOf).filter((a): a is string => a !== null).sort()[0] ?? null;

/** A rendered block: a keyed statement whose slots cite refs, or a table of cited cells. */
export type Tier0Block<C extends { readonly ref: string }> =
  | { readonly type: "statement"; readonly key: string; readonly slots: Readonly<Record<string, { readonly ref: string }>> }
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly C[])[] };

/** Every ref the blocks cite (each table cell and each statement slot), in first-seen order. */
export function refsOfBlocks(blocks: readonly Tier0Block<{ readonly ref: string }>[]): string[] {
  const refs = new Set<string>();
  for (const block of blocks) {
    if (block.type === "table") for (const row of block.rows) for (const cell of row) refs.add(cell.ref);
    else for (const slot of Object.values(block.slots)) refs.add(slot.ref);
  }
  return [...refs];
}

/** Every ref an answer cites: its citations, then each cell and each statement slot. */
export function citedRefsOfAnswer(answer: {
  readonly citations: readonly { readonly ref: string }[];
  readonly blocks: readonly Tier0Block<{ readonly ref: string }>[];
}): string[] {
  return [...new Set([...answer.citations.map((c) => c.ref), ...refsOfBlocks(answer.blocks)])];
}

export type Tier0Body<A, R extends string, U extends string> =
  | A
  | { readonly kind: "refusal"; readonly family: "answer"; readonly code: R; readonly followUp?: FollowUp }
  | { readonly kind: "unavailable"; readonly family: "gateway"; readonly code: U };

export type Tier0Mapped<A, R extends string, U extends string> =
  | { readonly kind: "body"; readonly body: Tier0Body<A, R, U> }
  | { readonly kind: "not_found" }
  | { readonly kind: "fault"; readonly reason: string };

/**
 * RT-1819 (RT-1640 design v2 §2 C3): the fault reason of a model-assisted result. The contracts'
 * ledger is a const `deterministic_no_model` tier-0 ledger and their refusal says nothing is
 * charged, so an assisted answer or a committed assisted decline cannot be stated truthfully yet:
 * it is never a 200 until a gated OpenAPI decision (G-1) exposes it.
 */
export const MODEL_ASSISTED_NOT_EXPOSED = "model_assisted_not_exposed";

/**
 *   ok from a model-assisted run (route ≠ deterministic_no_model) -> a server fault (C3 guard)
 *   declined after a reservation (`reserved`)                     -> a server fault (C3 guard)
 *   ok                                   -> the validated answer
 *   declined (a known preflight refusal) -> `refusal`, family `answer`
 *   evidence_unavailable + a refusal the evidence build recorded -> that `refusal`
 *   fallback not_authorized / store_out_of_scope -> the non-disclosing 404 (never a 200 body)
 *   fallback in the contract's unavailable set -> `unavailable`, family `gateway`
 *   anything else                        -> a server fault (500)
 */
export function mapTier0Result<A, R extends string, U extends string>(
  result: AiGatewayResult<A>,
  codes: { readonly refusals: readonly R[]; readonly unavailable: readonly U[] },
  recordedRefusal: R | null = null,
): Tier0Mapped<A, R, U> {
  switch (result.kind) {
    case "ok":
      if (result.routeKey !== DETERMINISTIC_ROUTE_KEY) return { kind: "fault", reason: MODEL_ASSISTED_NOT_EXPOSED };
      return { kind: "body", body: result.output };
    case "declined":
      if (result.reserved === true) return { kind: "fault", reason: MODEL_ASSISTED_NOT_EXPOSED };
      return (codes.refusals as readonly string[]).includes(result.decline.code)
        ? { kind: "body", body: { kind: "refusal", family: "answer", code: result.decline.code as R } }
        : { kind: "fault", reason: "unknown_decline" };
    case "fallback":
      if (result.reason === "not_authorized" || result.reason === "store_out_of_scope") return { kind: "not_found" };
      if (result.reason === "evidence_unavailable" && recordedRefusal !== null) {
        return { kind: "body", body: { kind: "refusal", family: "answer", code: recordedRefusal } };
      }
      return (codes.unavailable as readonly string[]).includes(result.reason)
        ? { kind: "body", body: { kind: "unavailable", family: "gateway", code: result.reason as U } }
        : { kind: "fault", reason: result.reason };
  }
}

/**
 * RTV-114: an `unsupported_question` refusal of a bare follow-up ("and yesterday?") says which period
 * was named, so the caller can ask its earlier question again with its own controls moved there. Every
 * other body is returned unchanged. Only a contract that states `followUp` may use it.
 */
export function withFollowUp<A, R extends string, U extends string>(mapped: Tier0Mapped<A, R, U>, question: string | undefined): Tier0Mapped<A, R, U> {
  if (mapped.kind !== "body") return mapped;
  const body = mapped.body as { readonly kind?: unknown; readonly code?: unknown };
  if (body.kind !== "refusal" || body.code !== "unsupported_question") return mapped;
  const followUp = readFollowUp(question);
  return followUp === null ? mapped : { kind: "body", body: { ...(mapped.body as Extract<Tier0Body<A, R, U>, { kind: "refusal" }>), followUp } };
}

/** Both contracts: a request names a template (a chip) or asks a question. */
export function requireTemplateOrQuestion(request: { readonly templateId?: unknown; readonly question?: unknown }, ctx: z.RefinementCtx): void {
  if (request.templateId === undefined && request.question === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["templateId"], message: "templateId or question is required" });
  }
}
