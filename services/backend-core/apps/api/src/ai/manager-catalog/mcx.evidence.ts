/**
 * RT-1689 — the evidence builder of Manager Catalog Quality (`AiEvidencePackBuilder`).
 *
 * It calls the read-only catalog reads IN PROCESS for the session's tenant (never a body field) and
 * the caller's store scope, and copies an ALLOWLIST of their fields into `mcx-pack/1`. The only
 * numbers it makes are N-2 record counts over a completely walked read (`derived`); the templates
 * never compute.
 *
 *   C-01  consoleGetCatalogImport
 *   C-02  consoleGetCatalogImport -> consoleListCatalogImportRows (error, then needs_review)
 *   C-03  tenantAdminListUnknownItems (pending, oldest first)
 *   C-04  tenantAdminListUnknownItems (pending) -> tenantAdminListUnknownItems (dismissed)
 *   C-05  tenantAdminListUnknownItems (pending, newest first)
 *   C-06  listProductReconciliationBacklog (walk)
 *   C-07  listProductReconciliationRuns (walk) -> getProductReconciliationRunResults (walk, completed run only)
 *   C-08  the context's sources (a batch, a run, else the pending queue): their asOf and completeness only
 *   C-09  no read: the cleanup-candidate links of the context the caller's role can open
 *
 * Read-only: the services are narrowed to their GET-equivalent methods, so no link, dismiss,
 * resolve, publish, mapping or run-trigger method is reachable from here. A batch or run absent in
 * the tenant, or a batch that is not current, is recorded (`ManagerCatalogOutcomes`) and ends the
 * build; any other failed read throws, and the Gateway answers `evidence_unavailable` and releases
 * the reservation. Nothing here logs a question, a name, an identifier or a figure.
 */
import { Inject, Injectable, Optional } from "@nestjs/common";

import { CatalogImportService, ErpnextProductReconciliationService, UnknownItemsService } from "../../catalog/catalog-quality-reads.module";
import type { AiEvidenceBuildInput, AiEvidencePackBuilder } from "../gateway/ai-gateway.types";
import type { EvidencePack } from "../ports/model-provider.port";
import { ALL_IN_SCOPE } from "../tier0/pack";
import { contextSources, linkFor } from "./mcx.access";
import { putLink, type Built, type ReadCtx } from "./mcx.built";
import { MCX_FEATURE_ID, type McxNotice, type McxTemplateId } from "./mcx.constants";
import { matchCatalogRequest } from "./mcx.matcher";
import { ManagerCatalogOutcomes, McxRecordedStop } from "./mcx.outcomes";
import { factItem, linkItem, metaItem, sourceItem } from "./mcx.pack";
import { readImportBatch, readImportIssues, type ImportReads } from "./mcx.read-imports";
import { readReconBacklog, readReconFreshness, readReconRun, type ReconReads } from "./mcx.read-recon";
import { readUnknownFreshness, readUnknownNew, readUnknownOverview, readUnknownRecurring, type UnknownReads } from "./mcx.read-unknown";
import { McxRunParamsSchema, type McxRunParams } from "./mcx.request";

/** The clock of `readAt` and of the unknown-items asOf (a token so the evaluation can pin it). */
const MCX_CLOCK = Symbol.for("ai.managerCatalog.clock");
type McxClock = () => Date;

const uniq = <T>(values: readonly T[]): T[] => [...new Set(values)];

@Injectable()
export class ManagerCatalogEvidenceBuilder implements AiEvidencePackBuilder {
  private readonly clock: McxClock;

  constructor(
    @Inject(CatalogImportService) private readonly imports: ImportReads,
    @Inject(UnknownItemsService) private readonly unknown: UnknownReads,
    @Inject(ErpnextProductReconciliationService) private readonly recon: ReconReads,
    @Inject(ManagerCatalogOutcomes) private readonly outcomes: ManagerCatalogOutcomes,
    @Optional() @Inject(MCX_CLOCK) clock?: McxClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async build(input: AiEvidenceBuildInput): Promise<EvidencePack> {
    // The builder branches on the feature; any other feature gets the empty pack, which ends the run.
    if (input.featureId !== MCX_FEATURE_ID) return { items: [] };
    const parsed = McxRunParamsSchema.safeParse(input.params);
    const tenantId = input.ctx.tenantId;
    if (!parsed.success || tenantId === null) throw new Error("the Manager Catalog evidence needs the validated request of a tenant session");
    const request = parsed.data;
    const outcome = matchCatalogRequest(request);
    if (outcome.kind !== "template") throw new Error("a refusal never reaches the evidence build");

    const built: Built = { sources: [], facts: new Map(), links: [], notices: [], declined: [...outcome.declined], gaps: [] };
    if (outcome.parametersFromControlsOnly) built.notices.push("parameters_from_controls_only");
    const rc: ReadCtx = {
      tenantId,
      context: input.ctx,
      request,
      built,
      now: () => this.clock().toISOString(),
      stop: (recorded) => {
        this.outcomes.record(input.correlationId, recorded);
        throw new McxRecordedStop(recorded);
      },
    };
    await this.readFor(outcome.templateId, rc);
    return assemble(outcome.templateId, request, tenantId, built);
  }

  private async readFor(templateId: McxTemplateId, rc: ReadCtx): Promise<void> {
    switch (templateId) {
      case "C-01":
        return readImportBatch(this.imports, rc, true);
      case "C-02":
        return readImportIssues(this.imports, rc);
      case "C-03":
        return readUnknownOverview(this.unknown, rc);
      case "C-04":
        return readUnknownRecurring(this.unknown, rc);
      case "C-05":
        return readUnknownNew(this.unknown, rc);
      case "C-06":
        return readReconBacklog(this.recon, rc);
      case "C-07":
        return readReconRun(this.recon, rc);
      case "C-08":
        return this.readFreshness(rc);
      case "C-09":
        return whereToFix(rc);
    }
  }

  private async readFreshness(rc: ReadCtx): Promise<void> {
    for (const source of contextSources(rc.request)) {
      if (source === "imports") await readImportBatch(this.imports, rc, false);
      else if (source === "reconciliation") await readReconFreshness(this.recon, rc);
      else await readUnknownFreshness(this.unknown, rc);
    }
  }
}

/** C-09: the screens of the context, as the caller's role may open them. Nothing is read. */
function whereToFix(rc: ReadCtx): void {
  const { callerRole: role, batchId, runId } = rc.request;
  const ids = { batchId: batchId ?? null, runId: runId === "latest" ? null : (runId ?? null) };
  for (const screen of ["import_errors", "import_review", "unknown_items", "recon_backlog", "recon_run"] as const) putLink(rc.built, linkFor(role, screen, ids));
}

function assemble(templateId: McxTemplateId, request: McxRunParams, tenantId: string, built: Built): EvidencePack {
  const notices: McxNotice[] = [...built.notices];
  const meta = metaItem({
    templateId,
    tenantRef: tenantId,
    callerRole: request.callerRole,
    scopeMode: request.storeIds.length === 0 ? ALL_IN_SCOPE : "stores",
    storeRefs: request.storeIds,
    batchRef: request.batchId ?? null,
    runRef: request.runId ?? null,
    periodFrom: request.from ?? null,
    periodTo: request.to ?? null,
    notices: uniq(notices),
    declined: uniq(built.declined),
    gaps: uniq(built.gaps),
    sources: built.sources.map((s) => s.ns),
  });
  return {
    items: [
      meta,
      ...built.sources.map(sourceItem),
      ...[...built.facts.entries()].map(([ref, fact]) => factItem(ref, fact)),
      ...built.links.map(linkItem),
    ],
  };
}
