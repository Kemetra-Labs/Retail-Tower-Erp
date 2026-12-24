/**
 * RTV-64 — the evidence builder of Manager Stock (`AiEvidencePackBuilder`). It calls the read-only stock
 * reads IN PROCESS (`mst.reads.ts`) for the session's tenant (never a body field) and the caller's own
 * context, and copies an ALLOWLIST of their fields into `mst-pack/1`.
 *
 *   ST-01  consoleGetReorderExplanation     ST-03  consoleListLowStock
 *   ST-02  consoleListReorderSuggestions    ST-04  consoleListReorderSuggestions
 *   ST-05  no read: the freshness and completeness rules of the sources
 *
 * Read-only: each service is narrowed to its one read. A store or product that is not the caller's to read is
 * recorded (`ManagerStockOutcomes`) and ends the build; any other failed read throws, and the Gateway answers
 * `evidence_unavailable` and releases the reservation. Nothing here logs a question, a name or a figure.
 */
import { Inject, Injectable, Optional } from "@nestjs/common";

import { ConsoleLowStockService, ConsoleReorderSuggestionsService, ReorderExplanationService } from "../../inventory/stock-answer-reads.module";
import type { AiEvidenceBuildInput, AiEvidencePackBuilder } from "../gateway/ai-gateway.types";
import type { EvidencePack } from "../ports/model-provider.port";
import { tier0ReadCtx } from "../tier0/evidence";
import { builtLists, packItems } from "../tier0/pack";
import { MST_FEATURE_ID, type MstTemplateId } from "./mst.constants";
import { matchStockRequest } from "./mst.matcher";
import { ManagerStockOutcomes, MstRecordedStop, type MstRecordedOutcome } from "./mst.outcomes";
import { factItem, metaItem, sourceItem } from "./mst.pack";
import { readLowStock, readProduct, readToReorder, readUntrusted, type Built, type ExplanationRead, type LowStockRead, type ReadCtx, type ReorderRead } from "./mst.reads";
import { ManagerStockExplainRequestSchema } from "./mst.request";

/** The clock of `readAt` (a token so the evaluation can pin it). */
const MST_CLOCK = Symbol.for("ai.managerStock.clock");
type MstClock = () => Date;

@Injectable()
export class ManagerStockEvidenceBuilder implements AiEvidencePackBuilder {
  private readonly clock: MstClock;

  constructor(
    @Inject(ReorderExplanationService) private readonly explanation: ExplanationRead,
    @Inject(ConsoleReorderSuggestionsService) private readonly reorder: ReorderRead,
    @Inject(ConsoleLowStockService) private readonly lowStock: LowStockRead,
    @Inject(ManagerStockOutcomes) private readonly outcomes: ManagerStockOutcomes,
    @Optional() @Inject(MST_CLOCK) clock?: MstClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async build(input: AiEvidenceBuildInput): Promise<EvidencePack> {
    // The builder branches on the feature; any other feature gets the empty pack, which ends the run.
    if (input.featureId !== MST_FEATURE_ID) return { items: [] };
    const parsed = ManagerStockExplainRequestSchema.safeParse(input.params);
    const tenantId = input.ctx.tenantId;
    if (!parsed.success || tenantId === null) throw new Error("the Manager Stock evidence needs the validated request of a tenant session");
    const request = parsed.data;
    const outcome = matchStockRequest(request);
    if (outcome.kind !== "template") throw new Error("a refusal never reaches the evidence build");

    const built: Built = { sources: [], facts: new Map(), notices: [], declined: [...outcome.declined], gaps: [] };
    if (outcome.parametersFromControlsOnly) built.notices.push("parameters_from_controls_only");
    const stopWith = (recorded: MstRecordedOutcome): Error => new MstRecordedStop(recorded);
    await this.readFor(outcome.templateId, tier0ReadCtx(input, { tenantId, request, built }, this.clock, this.outcomes, stopWith));
    const meta = metaItem(
      { templateId: outcome.templateId, ...builtLists(built) },
      { tenantRef: tenantId, storeRefs: request.storeIds, productRef: request.productId ?? null },
    );
    return { items: packItems(meta, built.sources.map(sourceItem), built.facts, factItem) };
  }

  private async readFor(templateId: MstTemplateId, rc: ReadCtx): Promise<void> {
    switch (templateId) {
      case "ST-01":
        return readProduct(this.explanation, rc);
      case "ST-02":
        return readToReorder(this.reorder, rc);
      case "ST-03":
        return readLowStock(this.lowStock, rc);
      case "ST-04":
        return readUntrusted(this.reorder, rc);
      case "ST-05":
        rc.built.notices.push("received_only");
        rc.built.gaps.push("terminals_may_hold_unsent_sales");
        return;
    }
  }
}
