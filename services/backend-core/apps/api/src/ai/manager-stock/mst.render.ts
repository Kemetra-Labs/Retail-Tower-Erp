/**
 * RTV-64 — the Tier-0 executor of the Manager Stock feature: pure and synchronous,
 * `(evidencePack) => manager_stock.answer/1`. No clock, no I/O, no question text and no model: every value in
 * the answer is a pack fact with its ref. The ledger latency is measured by the route (this function has no
 * clock), so it leaves the field at zero.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import { earliestAsOf, refsOfBlocks, tier0Ledger } from "../tier0/answer";
import { MST_MATCH_VERSION, MST_OUTPUT_SCHEMA_ID, MST_TASK_CLASS, MST_TEMPLATES_VERSION } from "./mst.constants";
import type { ManagerStockAnswer } from "./mst.output";
import { parseMeta, parseSource } from "./mst.pack";
import { fieldPathOfRef, NS_CONTRACT_VERSION, NS_OPERATION, operationOfRef } from "./mst.refs";
import { renderBlocks } from "./mst.templates";

export function renderStockAnswer(pack: EvidencePack): ManagerStockAnswer {
  const { templateId, notices, declined, gaps, sources: read } = parseMeta(pack);
  const sources = read.map((ns) => parseSource(pack, ns));
  const blocks = renderBlocks(templateId, pack) as ManagerStockAnswer["blocks"];
  return {
    kind: "answer",
    templateId,
    templateVersion: MST_TEMPLATES_VERSION,
    outputSchemaId: MST_OUTPUT_SCHEMA_ID,
    asOf: earliestAsOf(sources),
    sources: sources.map(({ ns, ...facts }) => ({ operationId: NS_OPERATION[ns], contractVersion: NS_CONTRACT_VERSION[ns], ...facts })),
    blocks,
    citations: refsOfBlocks(blocks).map((ref) => ({ ref, operationId: operationOfRef(ref), fieldPath: fieldPathOfRef(ref) })),
    notices: [...notices],
    declined: [...declined],
    gaps: [...gaps],
    ledger: tier0Ledger(MST_TASK_CLASS, MST_MATCH_VERSION, MST_TEMPLATES_VERSION),
  };
}
