/**
 * RT-1689 — the strict output schema `manager_catalog.answer/1`: exactly the contract's
 * `ManagerCatalogAnswer`. The Gateway validates every Tier-0 output against it (a non-strict schema
 * is refused at boot) and checks that every cited ref, links included, is in the evidence pack.
 */
import { z } from "zod";

import {
  AnswerRef as Ref,
  citedRefsOfAnswer,
  StatementBlockSchema,
  TABLE_CELL_FIELDS,
  tableBlockSchema,
  Tier0Instant as Instant,
  Tier0LedgerSchema,
} from "../tier0/answer";
import {
  MCX_DECLINES,
  MCX_DERIVATIONS,
  MCX_GAPS,
  MCX_NOTICES,
  MCX_OPERATIONS,
  MCX_OUTPUT_SCHEMA_ID,
  MCX_TEMPLATES_VERSION,
  MCX_TEMPLATE_IDS,
} from "./mcx.constants";

/** A cell: the common fields, and how an N-2 count was made. */
const Cell = z.object({ ...TABLE_CELL_FIELDS, derivation: z.enum(MCX_DERIVATIONS).optional() }).strict();

/** A cleanup-candidate link: a Console route a human opens (never an API action). */
const LinkSchema = z
  .object({ route: z.string().regex(/^\/[A-Za-z0-9/_?=&:.-]*$/), labelKey: z.string().min(1) })
  .strict();

export const ManagerCatalogAnswerSchema = z
  .object({
    kind: z.literal("answer"),
    templateId: z.enum(MCX_TEMPLATE_IDS),
    templateVersion: z.literal(MCX_TEMPLATES_VERSION),
    outputSchemaId: z.literal(MCX_OUTPUT_SCHEMA_ID),
    /** The earliest asOf of the sources (each source keeps its own; two are never merged). */
    asOf: Instant.nullable(),
    sources: z.array(
      z
        .object({
          operationId: z.enum(MCX_OPERATIONS),
          contractVersion: z.string().min(1),
          asOf: Instant.nullable(),
          readAt: Instant,
          complete: z.boolean(),
          pagesRead: z.number().int().min(0),
          rowsReturned: z.number().int().min(0).nullable(),
        })
        .strict(),
    ),
    blocks: z.array(z.discriminatedUnion("type", [StatementBlockSchema, tableBlockSchema(Cell)])),
    citations: z.array(z.object({ ref: Ref, operationId: z.enum(MCX_OPERATIONS), fieldPath: z.string().min(1) }).strict()),
    links: z.array(LinkSchema.extend({ ref: Ref }).strict()),
    notices: z.array(z.enum(MCX_NOTICES)),
    declined: z.array(z.enum(MCX_DECLINES)),
    gaps: z.array(z.enum(MCX_GAPS)),
    ledger: Tier0LedgerSchema,
  })
  .strict();

export type ManagerCatalogAnswer = z.infer<typeof ManagerCatalogAnswerSchema>;

/** Every ref the answer cites: each cell, each statement slot, each citation and each link. */
export function citedRefsOf(answer: ManagerCatalogAnswer): string[] {
  return [...new Set([...citedRefsOfAnswer(answer), ...answer.links.map((l) => l.ref)])];
}
