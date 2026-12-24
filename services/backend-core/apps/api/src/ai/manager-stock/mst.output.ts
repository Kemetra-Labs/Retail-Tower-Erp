/**
 * RTV-64 — the strict output schema `manager_stock.answer/1` the Gateway validates every rendered answer
 * with before it settles the reservation (contract `ManagerStockAnswer`).
 */
import { z } from "zod";

import {
  ANSWER_SOURCE_FIELDS,
  AnswerRef as Ref,
  citedRefsOfAnswer,
  StatementBlockSchema,
  TABLE_CELL_FIELDS,
  tableBlockSchema,
  Tier0Instant as Instant,
  Tier0LedgerSchema,
} from "../tier0/answer";
import { MST_DECLINES, MST_GAPS, MST_NOTICES, MST_OPERATIONS, MST_OUTPUT_SCHEMA_ID, MST_TEMPLATES_VERSION, MST_TEMPLATE_IDS } from "./mst.constants";

/** A cell: a cited value, its label for a state, and `untrusted` for a product name or unit (the client fences it). */
const Cell = z.object(TABLE_CELL_FIELDS).strict();

export const ManagerStockAnswerSchema = z
  .object({
    kind: z.literal("answer"),
    templateId: z.enum(MST_TEMPLATE_IDS),
    templateVersion: z.literal(MST_TEMPLATES_VERSION),
    outputSchemaId: z.literal(MST_OUTPUT_SCHEMA_ID),
    asOf: Instant.nullable(),
    sources: z.array(z.object({ operationId: z.enum(MST_OPERATIONS), ...ANSWER_SOURCE_FIELDS }).strict()),
    blocks: z.array(z.discriminatedUnion("type", [StatementBlockSchema, tableBlockSchema(Cell)])),
    citations: z.array(z.object({ ref: Ref, operationId: z.enum(MST_OPERATIONS), fieldPath: z.string().min(1) }).strict()),
    notices: z.array(z.enum(MST_NOTICES)),
    declined: z.array(z.enum(MST_DECLINES)),
    gaps: z.array(z.enum(MST_GAPS)),
    ledger: Tier0LedgerSchema,
  })
  .strict();

export type ManagerStockAnswer = z.infer<typeof ManagerStockAnswerSchema>;

/** Every ref the answer cites: each cell, each statement slot and each citation. */
export const citedRefsOf = (answer: ManagerStockAnswer): string[] => citedRefsOfAnswer(answer);
