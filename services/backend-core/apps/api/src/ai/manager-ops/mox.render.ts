/**
 * RT-1667 — the Tier-0 executor of the Manager Ops feature: pure and synchronous,
 * `(evidencePack) => manager_ops.answer/1`. No clock, no I/O, no question text and no model: every
 * value in the answer is a pack fact copied as the read returned it, with its ref. The ledger latency
 * is measured by the route (this function has no clock), so it leaves the field at zero.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import { MOX_MATCH_VERSION, MOX_OUTPUT_SCHEMA_ID, MOX_TASK_CLASS, MOX_TEMPLATES_VERSION } from "./mox.constants";
import type { ManagerOpsAnswer } from "./mox.output";
import { parseDiagnosis, parseMeta, parseSource } from "./mox.pack";
import { fieldPathOfRef, operationOfRef } from "./mox.refs";
import { renderBlocks, type Block } from "./mox.templates";

function refsOf(blocks: readonly Block[]): string[] {
  const refs = new Set<string>();
  for (const block of blocks) {
    if (block.type === "table") for (const row of block.rows) for (const cell of row) refs.add(cell.ref);
    else for (const slot of Object.values(block.slots)) refs.add(slot.ref);
  }
  return [...refs];
}

export function renderOpsAnswer(pack: EvidencePack): ManagerOpsAnswer {
  const meta = parseMeta(pack);
  const diagnosis = parseDiagnosis(pack);
  const blocks = renderBlocks(meta.templateId, meta, pack, diagnosis);
  return {
    kind: "answer",
    templateId: meta.templateId,
    templateVersion: MOX_TEMPLATES_VERSION,
    outputSchemaId: MOX_OUTPUT_SCHEMA_ID,
    sources: meta.sources.map((ns) => ({ ...parseSource(pack, ns) })),
    ...(diagnosis === null ? {} : { diagnosis: { ...diagnosis } }),
    blocks: blocks as ManagerOpsAnswer["blocks"],
    citations: refsOf(blocks).map((ref) => ({ ref, operationId: operationOfRef(ref), fieldPath: fieldPathOfRef(ref) })),
    notices: [...meta.notices],
    declined: [...meta.declined],
    gaps: [...meta.gaps],
    ledger: {
      routeKey: "deterministic_no_model",
      routing_tier: 0,
      task_class: MOX_TASK_CLASS,
      classifier_version: MOX_MATCH_VERSION,
      catalogue_version: MOX_TEMPLATES_VERSION,
      latency_ms: 0,
    },
  };
}
