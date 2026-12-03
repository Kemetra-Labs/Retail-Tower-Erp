/**
 * RT-1696 — the strict output schema `manager_shift.answer/1`: exactly the contract's
 * `ManagerShiftAnswer`. The Gateway validates every Tier-0 output against it (a non-strict schema is
 * refused at boot) and checks that every cited ref is in the evidence pack.
 */
import { z } from "zod";

import { ANSWER_SOURCE_FIELDS, AnswerRef as Ref, citedRefsOfAnswer, StatementBlockSchema, tableBlockSchema, Tier0Instant as Instant, Tier0LedgerSchema } from "../tier0/answer";
import {
  MSH_COMPLETENESS,
  MSH_DECLINES,
  MSH_GAPS,
  MSH_NOTICES,
  MSH_OPERATIONS,
  MSH_OUTPUT_SCHEMA_ID,
  MSH_TEMPLATES_VERSION,
  MSH_TEMPLATE_IDS,
} from "./msh.constants";

/** A cell: a cited value and, for a state, its label. No pack fact is untrusted text. */
const Cell = z
  .object({ ref: Ref, value: z.union([z.string(), z.number().int(), z.null()]), label: z.string().min(1).optional() })
  .strict();

export const ManagerShiftAnswerSchema = z
  .object({
    kind: z.literal("answer"),
    templateId: z.enum(MSH_TEMPLATE_IDS),
    templateVersion: z.literal(MSH_TEMPLATES_VERSION),
    outputSchemaId: z.literal(MSH_OUTPUT_SCHEMA_ID),
    /** The earliest asOf of the sources (each source keeps its own; two are never merged). */
    asOf: Instant.nullable(),
    sources: z.array(z.object({ operationId: z.enum(MSH_OPERATIONS), completeness: z.enum(MSH_COMPLETENESS), ...ANSWER_SOURCE_FIELDS }).strict()),
    blocks: z.array(z.discriminatedUnion("type", [StatementBlockSchema, tableBlockSchema(Cell)])),
    citations: z.array(z.object({ ref: Ref, operationId: z.enum(MSH_OPERATIONS), fieldPath: z.string().min(1) }).strict()),
    notices: z.array(z.enum(MSH_NOTICES)),
    declined: z.array(z.enum(MSH_DECLINES)),
    gaps: z.array(z.enum(MSH_GAPS)),
    ledger: Tier0LedgerSchema,
  })
  .strict();

export type ManagerShiftAnswer = z.infer<typeof ManagerShiftAnswerSchema>;

/** Every ref the answer cites: each cell, each statement slot and each citation. */
export const citedRefsOf = (answer: ManagerShiftAnswer): string[] => citedRefsOfAnswer(answer);
