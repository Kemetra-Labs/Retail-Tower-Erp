/**
 * RT-1696 — the Tier-0 executor of the Manager Shift feature: pure and synchronous,
 * `(evidencePack) => manager_shift.answer/1`. No clock, no I/O, no question text and no model: every
 * value in the answer is a pack fact with its ref. The ledger latency is measured by the route (this
 * function has no clock), so it leaves the field at zero.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import { earliestAsOf, refsOfBlocks, tier0Ledger } from "../tier0/answer";
import { MSH_MATCH_VERSION, MSH_OUTPUT_SCHEMA_ID, MSH_TASK_CLASS, MSH_TEMPLATES_VERSION } from "./msh.constants";
import type { ManagerShiftAnswer } from "./msh.output";
import { parseMeta, parseSource, type SourceRead } from "./msh.pack";
import { fieldPathOfRef, NS_COMPLETENESS, NS_CONTRACT_VERSION, NS_OPERATION, operationOfRef } from "./msh.refs";
import { renderBlocks } from "./msh.templates";

/** A source as the answer lists it: its operation, contract and completeness, and the read's own facts. */
const answerSourceOf = (s: SourceRead): ManagerShiftAnswer["sources"][number] => ({
  operationId: NS_OPERATION[s.ns],
  contractVersion: NS_CONTRACT_VERSION[s.ns],
  completeness: NS_COMPLETENESS[s.ns],
  asOf: s.asOf,
  readAt: s.readAt,
  complete: s.complete,
  pagesRead: s.pagesRead,
  rowsReturned: s.rowsReturned,
});

export function renderShiftAnswer(pack: EvidencePack): ManagerShiftAnswer {
  const meta = parseMeta(pack);
  const sources = meta.sources.map((ns) => parseSource(pack, ns));
  const blocks = renderBlocks(meta, pack) as ManagerShiftAnswer["blocks"];
  const citations = refsOfBlocks(blocks).map((ref) => ({ ref, operationId: operationOfRef(ref), fieldPath: fieldPathOfRef(ref) }));
  return {
    kind: "answer",
    templateId: meta.templateId,
    templateVersion: MSH_TEMPLATES_VERSION,
    outputSchemaId: MSH_OUTPUT_SCHEMA_ID,
    asOf: earliestAsOf(sources),
    sources: sources.map(answerSourceOf),
    blocks,
    citations,
    notices: [...meta.notices],
    declined: [...meta.declined],
    gaps: [...meta.gaps],
    ledger: tier0Ledger(MSH_TASK_CLASS, MSH_MATCH_VERSION, MSH_TEMPLATES_VERSION),
  };
}
