/**
 * RT-1696 — the evidence builder of Manager Shift & Cash (`AiEvidencePackBuilder`).
 *
 * It calls the read-only shift reads IN PROCESS for the session's tenant (never a body field) and the
 * caller's own context, and copies an ALLOWLIST of their fields into `msh-pack/1`. It makes no number:
 * the one value it adds is a variance's direction, READ from the sign of the recorded string.
 *
 *   T-S1  consoleGetShiftClose (the shift of the page)
 *   T-S2  per selected store: the store-local day, then consoleListShiftCloses (that day)
 *   T-S3  the same, filtered `approval_required=yes`
 *   T-S4  the same, filtered `close_kind=forced`
 *   T-S5  consoleGetOpenShiftsSummary
 *   T-S6  consoleListOpenShifts (the one selected store)
 *   T-S7  never built: disabled until D-W6-2 (the match refuses it)
 *   T-S8  no read: the freshness and completeness rules of the sources
 *
 * Read-only: the services are narrowed to their GET-equivalent methods, so no force close, preview,
 * reopen, adjustment or policy write is reachable from here. A shift or store absent from the caller's
 * scope is recorded (`ManagerShiftOutcomes`) and ends the build; any other failed read throws, and the
 * Gateway answers `evidence_unavailable` and releases the reservation. Nothing here logs a question, a
 * name, an identifier or a figure.
 */
import { Inject, Injectable, Optional } from "@nestjs/common";

import { ConsoleForceActionsService } from "../../console-force-actions/console-force-actions.module";
import { ShiftClosesReadService } from "../../shift-closes/shift-closes.module";
import type { AiEvidenceBuildInput, AiEvidencePackBuilder } from "../gateway/ai-gateway.types";
import type { EvidencePack } from "../ports/model-provider.port";
import { tier0ReadCtx } from "../tier0/evidence";
import { builtLists, packItems } from "../tier0/pack";
import type { Built, ReadCtx } from "./msh.built";
import { MSH_FEATURE_ID, type MshTemplateId } from "./msh.constants";
import { MshStoreDays, type StoreDays } from "./msh.days";
import { matchShiftRequest } from "./msh.matcher";
import { ManagerShiftOutcomes, MshRecordedStop, type MshRecordedOutcome } from "./msh.outcomes";
import { factItem, metaItem, sourceItem } from "./msh.pack";
import { readClose, readCloses, type ClosesReads } from "./msh.read-closes";
import { readOpenStore, readOpenSummary, type OpenShiftReads } from "./msh.read-open";
import { MshRunParamsSchema, type DateRef, type MshRunParams } from "./msh.request";

/** The clock of `readAt` and of `readStartedAt` (a token so the evaluation can pin it). */
const MSH_CLOCK = Symbol.for("ai.managerShift.clock");
type MshClock = () => Date;

/** The day as pack.meta states it: `today`, `yesterday` or the date. */
const dateRefText = (dateRef: DateRef | undefined): string | null => (dateRef === undefined ? null : typeof dateRef === "string" ? dateRef : dateRef.date);

@Injectable()
export class ManagerShiftEvidenceBuilder implements AiEvidencePackBuilder {
  private readonly clock: MshClock;

  constructor(
    @Inject(ShiftClosesReadService) private readonly closes: ClosesReads,
    @Inject(ConsoleForceActionsService) private readonly open: OpenShiftReads,
    @Inject(MshStoreDays) private readonly days: StoreDays,
    @Inject(ManagerShiftOutcomes) private readonly outcomes: ManagerShiftOutcomes,
    @Optional() @Inject(MSH_CLOCK) clock?: MshClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async build(input: AiEvidenceBuildInput): Promise<EvidencePack> {
    // The builder branches on the feature; any other feature gets the empty pack, which ends the run.
    if (input.featureId !== MSH_FEATURE_ID) return { items: [] };
    const parsed = MshRunParamsSchema.safeParse(input.params);
    const tenantId = input.ctx.tenantId;
    if (!parsed.success || tenantId === null) throw new Error("the Manager Shift evidence needs the validated request of a tenant session");
    const request = parsed.data;
    const outcome = matchShiftRequest(request);
    if (outcome.kind !== "template") throw new Error("a refusal never reaches the evidence build");

    const built: Built = { sources: [], facts: new Map(), notices: [], declined: [...outcome.declined], gaps: [] };
    if (outcome.parametersFromControlsOnly) built.notices.push("parameters_from_controls_only");
    const stopWith = (recorded: MshRecordedOutcome): Error => new MshRecordedStop(recorded);
    const rc: ReadCtx = tier0ReadCtx(input, { tenantId, request, built }, this.clock, this.outcomes, stopWith);
    await this.readFor(outcome.templateId, rc);
    return assemble(outcome.templateId, request, tenantId, built);
  }

  private async readFor(templateId: MshTemplateId, rc: ReadCtx): Promise<void> {
    switch (templateId) {
      case "T-S1":
        return readClose(this.closes, rc);
      case "T-S2":
      case "T-S3":
      case "T-S4":
        return readCloses(this.closes, this.days, rc, templateId);
      case "T-S5":
        return readOpenSummary(this.open, rc);
      case "T-S6":
        return readOpenStore(this.open, rc);
      case "T-S7":
        throw new Error("T-S7 is disabled until D-W6-2");
      case "T-S8":
        rc.built.notices.push("received_only", "close_may_be_pending", "pos_clock", "open_shift_server_view");
        rc.built.gaps.push("SG-1", "SG-7");
        return;
    }
  }
}

function assemble(templateId: MshTemplateId, request: MshRunParams, tenantId: string, built: Built): EvidencePack {
  const meta = metaItem({
    templateId,
    tenantRef: tenantId,
    callerRole: request.callerRole,
    storeRefs: request.storeIds,
    shiftRef: request.shiftId ?? null,
    dateRef: dateRefText(request.dateRef),
    ...builtLists(built),
  });
  return { items: packItems(meta, built.sources.map(sourceItem), built.facts, factItem) };
}
