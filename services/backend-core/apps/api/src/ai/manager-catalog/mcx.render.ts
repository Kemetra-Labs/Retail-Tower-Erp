/**
 * RT-1689 — the Tier-0 executor of the Manager Catalog feature: pure and synchronous,
 * `(evidencePack) => manager_catalog.answer/1`. No clock, no I/O, no question text and no model: every
 * value in the answer is a pack fact with its ref, and every link a pack link. The ledger latency is
 * measured by the route (this function has no clock), so it leaves the field at zero.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import { refsOfBlocks } from "../tier0/answer";
import { MCX_MATCH_VERSION, MCX_OUTPUT_SCHEMA_ID, MCX_TASK_CLASS, MCX_TEMPLATES_VERSION } from "./mcx.constants";
import type { ManagerCatalogAnswer } from "./mcx.output";
import { linksOf, parseMeta, parseSource } from "./mcx.pack";
import { fieldPathOfRef, NS_CONTRACT_VERSION, NS_OPERATION, operationOfRef } from "./mcx.refs";
import { renderBlocks } from "./mcx.templates";

export function renderCatalogAnswer(pack: EvidencePack): ManagerCatalogAnswer {
  const meta = parseMeta(pack);
  const blocks = renderBlocks(meta, pack);
  const sources = meta.sources.map((ns) => parseSource(pack, ns));
  const asOfs = sources.map((s) => s.asOf).filter((a): a is string => a !== null).sort();
  return {
    kind: "answer",
    templateId: meta.templateId,
    templateVersion: MCX_TEMPLATES_VERSION,
    outputSchemaId: MCX_OUTPUT_SCHEMA_ID,
    asOf: asOfs[0] ?? null,
    sources: sources.map((s) => ({
      operationId: NS_OPERATION[s.ns],
      contractVersion: NS_CONTRACT_VERSION[s.ns],
      asOf: s.asOf,
      readAt: s.readAt,
      complete: s.complete,
      pagesRead: s.pagesRead,
      rowsReturned: s.rowsReturned,
    })),
    blocks: blocks as ManagerCatalogAnswer["blocks"],
    citations: refsOfBlocks(blocks).map((ref) => ({ ref, operationId: operationOfRef(ref), fieldPath: fieldPathOfRef(ref) })),
    links: linksOf(pack).map((l) => ({ ref: l.ref, route: l.route, labelKey: l.labelKey })),
    notices: [...meta.notices],
    declined: [...meta.declined],
    gaps: [...meta.gaps],
    ledger: {
      routeKey: "deterministic_no_model",
      routing_tier: 0,
      task_class: MCX_TASK_CLASS,
      classifier_version: MCX_MATCH_VERSION,
      catalogue_version: MCX_TEMPLATES_VERSION,
      latency_ms: 0,
    },
  };
}
