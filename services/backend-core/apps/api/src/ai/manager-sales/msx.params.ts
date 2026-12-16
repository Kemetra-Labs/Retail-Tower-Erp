/**
 * RT-1816 (W8 L-1) — the server-only run params of Manager Sales: the validated request plus the
 * intent the route resolved ONCE (`msx-match/2`). The preflight and the evidence build read the
 * carried intent and never match the question again.
 *
 * `intent` is not a request field: `ManagerSalesExplainRequestSchema` stays strict, so a client that
 * sends one gets a 400 before anything runs. A run whose params lack a valid intent is a programming
 * error of the route: the reader returns `null` and its caller throws (`internal_error`).
 */
import { z } from "zod";

import type { ResolvedIntent } from "../language/intent";
import {
  MSX_DECLINES,
  MSX_MATCH_VERSION,
  MSX_REFUSAL_CODES,
  MSX_TEMPLATE_IDS,
  type MsxDecline,
  type MsxRefusalCode,
  type MsxTemplateId,
} from "./msx.constants";
import { matchRequest } from "./msx.matcher";
import { ManagerSalesExplainRequestSchema, type ManagerSalesExplainRequest } from "./msx.request";

export type MsxIntent = ResolvedIntent<MsxTemplateId, MsxRefusalCode, MsxDecline>;

const MsxIntentSchema: z.ZodType<MsxIntent, z.ZodTypeDef, unknown> = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("template"),
      templateId: z.enum(MSX_TEMPLATE_IDS),
      declined: z.array(z.enum(MSX_DECLINES)),
      parametersFromControlsOnly: z.boolean(),
      source: z.enum(["chip", "lexicon", "model"]),
      interpreterVersion: z.string().min(1),
    })
    .strict(),
  z.object({ kind: z.literal("refusal"), code: z.enum(MSX_REFUSAL_CODES), source: z.enum(["lexicon", "model"]) }).strict(),
]);

/** The one resolution of a validated request: `matchRequest` is called exactly once. */
function resolveIntent(request: ManagerSalesExplainRequest): MsxIntent {
  const outcome = matchRequest({
    ...(request.templateId === undefined ? {} : { templateId: request.templateId }),
    ...(request.question === undefined ? {} : { question: request.question }),
    storeCount: request.storeIds.length,
    from: request.from,
    to: request.to,
  });
  if (outcome.kind === "refusal") return { ...outcome, source: "lexicon" };
  return { ...outcome, source: request.templateId === undefined ? "lexicon" : "chip", interpreterVersion: MSX_MATCH_VERSION };
}

/** What the route hands the Gateway: the request and its intent, resolved once here. */
export function salesRunParams(request: ManagerSalesExplainRequest): ManagerSalesExplainRequest & { readonly intent: MsxIntent } {
  return { ...request, intent: resolveIntent(request) };
}

/** A Gateway step's view of the run params; `null` when the request or the carried intent is invalid or missing. */
export function readSalesRunParams(params: unknown): { readonly request: ManagerSalesExplainRequest; readonly intent: MsxIntent } | null {
  if (typeof params !== "object" || params === null) return null;
  const { intent, ...fields } = params as Record<string, unknown>;
  const request = ManagerSalesExplainRequestSchema.safeParse(fields);
  const resolved = MsxIntentSchema.safeParse(intent);
  return request.success && resolved.success ? { request: request.data, intent: resolved.data } : null;
}
