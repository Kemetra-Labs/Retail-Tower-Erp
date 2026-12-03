/**
 * RT-1667 — the strict output schema `manager_ops.answer/1`: exactly the contract's
 * `ManagerOpsAnswer`. The Gateway validates every Tier-0 output against it (a non-strict schema is
 * refused at boot) and checks that every cited ref is in the evidence pack.
 */
import { z } from "zod";

import {
  MOX_BOUNDARIES,
  MOX_COMPLETENESS,
  MOX_DECLINES,
  MOX_DIAGNOSIS_RULES,
  MOX_ERP_POSTING_STATES,
  MOX_GAPS,
  MOX_NOTICES,
  MOX_OPERATIONS,
  MOX_OUTPUT_SCHEMA_ID,
  MOX_SYNC_STATES,
  MOX_TEMPLATES_VERSION,
  MOX_TEMPLATE_IDS,
} from "./mox.constants";
import { AnswerRef as Ref, citedRefsOfAnswer, StatementBlockSchema, tableBlockSchema, Tier0LedgerSchema } from "../tier0/answer";

const Instant = z.string().datetime({ offset: true });

const Cell = z
  .object({
    ref: Ref,
    value: z.union([z.string(), z.number().int(), z.null()]),
    label: z.string().min(1).optional(),
    untrusted: z.literal(true).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  })
  .strict();

const Table = tableBlockSchema(Cell);

export const ManagerOpsAnswerSchema = z
  .object({
    kind: z.literal("answer"),
    templateId: z.enum(MOX_TEMPLATE_IDS),
    templateVersion: z.literal(MOX_TEMPLATES_VERSION),
    outputSchemaId: z.literal(MOX_OUTPUT_SCHEMA_ID),
    sources: z.array(
      z
        .object({
          operationId: z.enum(MOX_OPERATIONS),
          contractVersion: z.string().min(1),
          asOf: Instant.nullable(),
          readAt: Instant,
          completeness: z.enum(MOX_COMPLETENESS),
        })
        .strict(),
    ),
    diagnosis: z
      .object({
        syncState: z.enum(MOX_SYNC_STATES),
        erpPostingState: z.enum(MOX_ERP_POSTING_STATES),
        firstFailingBoundary: z.enum(MOX_BOUNDARIES),
        rule: z.enum(MOX_DIAGNOSIS_RULES),
      })
      .strict()
      .optional(),
    blocks: z.array(z.discriminatedUnion("type", [StatementBlockSchema, Table])),
    citations: z.array(z.object({ ref: Ref, operationId: z.enum(MOX_OPERATIONS), fieldPath: z.string().min(1) }).strict()),
    notices: z.array(z.enum(MOX_NOTICES)),
    declined: z.array(z.enum(MOX_DECLINES)),
    gaps: z.array(z.enum(MOX_GAPS)),
    ledger: Tier0LedgerSchema,
  })
  .strict();

export type ManagerOpsAnswer = z.infer<typeof ManagerOpsAnswerSchema>;

/** Every ref the answer cites: each cell, each statement slot and each citation. */
export function citedRefsOf(answer: ManagerOpsAnswer): string[] {
  return citedRefsOfAnswer(answer);
}
