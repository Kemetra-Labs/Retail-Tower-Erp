/**
 * RT-1667 — the evidence builder of the Manager Ops sync doctor (`AiEvidencePackBuilder`).
 *
 * It calls the read-only sync-ops reads IN PROCESS with the caller's own `ResolvedContext`, so each
 * read's store-scope check runs again, and copies an ALLOWLIST of their fields into `mox-pack/1`. It
 * computes no number: every count, time and money value is a field as the read returned it.
 *
 *   OPS-01 / OPS-02  consoleGetSyncOpsSummary (the one read with its own `asOf`)
 *   OPS-03           E1 order: consoleGetSaleSyncStatus -> consoleGetSale (its `erpPosting` view only)
 *                    -> consoleGetSaleAuditTimeline -> the posting backlog walk, only when
 *                    `erpPosting.sale = failed` (at most 10 pages of 200, matched on kind `sale_post`,
 *                    sourceSystem and externalId)
 *   OPS-04           consoleGetSaleSyncStatus -> consoleGetSaleAuditTimeline (the first
 *                    `MOX_TIMELINE_MAX_ENTRIES` entries; more is the `page_truncated` notice)
 *   OPS-05           consoleListQuarantinedSales: state `open` (v1), the first page of at most 200
 *   OPS-06           no read: the completeness of the previous answer's reads, from the read catalogue
 *
 * Never called: any repair, write-off or POST (the console sale-sync repair operation, the
 * quarantine repair and write-off). A sale the status read cannot find in scope (absent, another
 * store, another tenant) records `sale_not_found` (`ManagerOpsOutcomes`) and ends the build; any
 * other failed read throws, and the Gateway answers `evidence_unavailable` and releases the
 * reservation. Nothing here logs a question, a name or a figure.
 */
import { Inject, Injectable, Optional } from "@nestjs/common";

import {
  SaleQuarantineOpsService,
  SaleSyncNotFoundError,
  SaleSyncOpsReadModelService,
  type QuarantinedSaleBody,
  type SaleAuditTimelineBody,
  type SaleSyncStatusBody,
} from "../../sales/sale-sync-ops-reads.module";
import {
  ErpnextSyncOpsReadModelService,
  type PostingBacklogItem,
  type SyncOpsSummaryBody,
} from "../../erp-sync/erpnext-sync-ops-reads.module";
import { ConsoleSaleNotFoundError, ConsoleSalesReadService, type ConsoleSaleDetail } from "../../console-sales";
import type { ResolvedContext } from "../../context";
import type { AiEvidenceBuildInput, AiEvidencePackBuilder } from "../gateway/ai-gateway.types";
import type { EvidenceItem, EvidencePack } from "../ports/model-provider.port";
import { stripBidi } from "../manager-sales/msx.text";
import {
  MOX_BACKLOG_PAGE_SIZE,
  MOX_BACKLOG_WALK_CAP,
  MOX_FEATURE_ID,
  MOX_QUARANTINE_PAGE_SIZE,
  MOX_TIMELINE_MAX_ENTRIES,
  type MoxDecline,
  type MoxGap,
  type MoxNotice,
  type MoxOperationId,
  type MoxTemplateId,
} from "./mox.constants";
import { diagnose, type DiagnosisInput } from "./mox.diagnosis";
import { matchOfRequest } from "./mox.matcher";
import { ManagerOpsOutcomes, MoxSaleNotFound } from "./mox.outcomes";
import { diagnosisItem, factItem, metaItem, sourceItem, STATE_ENUMS, type Fact, type SourceRead } from "./mox.pack";
import { NS_COMPLETENESS, NS_OPERATION, SCOPE, quarantineSubject, refOf, saleSubject, storeSubject, type MoxNs } from "./mox.refs";
import { ManagerOpsExplainRequestSchema, type ManagerOpsExplainRequest } from "./mox.request";

/** The clock of `readAt` (a token so the evaluation can pin it). */
const MOX_CLOCK = Symbol.for("ai.managerOps.clock");
type MoxClock = () => Date;

/** The reads each template makes, in read order (OPS-03's backlog walk is conditional). */
const TEMPLATE_READS: Readonly<Record<MoxTemplateId, readonly MoxNs[]>> = {
  "OPS-01": ["so"],
  "OPS-02": ["so"],
  "OPS-03": ["sss", "sg", "sat", "spb"],
  "OPS-04": ["sss", "sat"],
  "OPS-05": ["sq"],
  "OPS-06": [],
};

/** The gaps a template states by design, whatever the reads return. */
function staticGapsOf(templateId: MoxTemplateId, storeId: string | null): MoxGap[] {
  if (templateId === "OPS-01" && storeId !== null) return ["tenant_level_fact"];
  if (templateId === "OPS-04") return ["timeline_no_erp_events"];
  if (templateId === "OPS-05") return ["quarantine_open_only"];
  return [];
}

type Scoped = { readonly tenantId: string; readonly context: ResolvedContext };

interface Built {
  readonly sources: SourceRead[];
  readonly facts: Map<string, Fact>;
  readonly notices: MoxNotice[];
  readonly declined: MoxDecline[];
  readonly gaps: MoxGap[];
  diagnosis: EvidenceItem | null;
}

const uniq = <T>(values: readonly T[]): T[] => [...new Set(values)];

@Injectable()
export class ManagerOpsEvidenceBuilder implements AiEvidencePackBuilder {
  private readonly clock: MoxClock;

  constructor(
    @Inject(ErpnextSyncOpsReadModelService) private readonly syncOps: Pick<ErpnextSyncOpsReadModelService, "getSummary" | "listPostingBacklog">,
    @Inject(SaleSyncOpsReadModelService) private readonly saleSync: Pick<SaleSyncOpsReadModelService, "getSaleSyncStatus" | "getSaleAuditTimeline">,
    @Inject(SaleQuarantineOpsService) private readonly quarantine: Pick<SaleQuarantineOpsService, "list">,
    @Inject(ConsoleSalesReadService) private readonly sales: Pick<ConsoleSalesReadService, "get">,
    @Inject(ManagerOpsOutcomes) private readonly outcomes: ManagerOpsOutcomes,
    @Optional() @Inject(MOX_CLOCK) clock?: MoxClock,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async build(input: AiEvidenceBuildInput): Promise<EvidencePack> {
    // The builder branches on the feature; any other feature gets the empty pack, which ends the run.
    if (input.featureId !== MOX_FEATURE_ID) return { items: [] };
    const parsed = ManagerOpsExplainRequestSchema.safeParse(input.params);
    const tenantId = input.ctx.tenantId;
    if (!parsed.success || tenantId === null) throw new Error("the Manager Ops evidence needs the validated request of a tenant session");
    const request = parsed.data;
    const outcome = matchOfRequest(request);
    if (outcome.kind !== "template") throw new Error("a refusal never reaches the evidence build");

    const built: Built = { sources: [], facts: new Map(), notices: [], declined: [...outcome.declined], gaps: [], diagnosis: null };
    if (outcome.parametersFromControlsOnly) built.notices.push("parameters_from_controls_only");
    const scoped: Scoped = { tenantId, context: input.ctx };
    try {
      await this.readFor(outcome.templateId, request, scoped, built);
    } catch (err) {
      if (err instanceof SaleSyncNotFoundError || err instanceof ConsoleSaleNotFoundError) {
        this.outcomes.record(input.correlationId);
        throw new MoxSaleNotFound();
      }
      throw err;
    }
    return assemble(outcome.templateId, request, tenantId, built);
  }

  private now(): string {
    return this.clock().toISOString();
  }

  private async readFor(templateId: MoxTemplateId, request: ManagerOpsExplainRequest, scoped: Scoped, built: Built): Promise<void> {
    switch (templateId) {
      case "OPS-01":
      case "OPS-02":
        return this.readSummary(templateId, request.storeId, scoped, built);
      case "OPS-03":
        return this.readSale(request, scoped, built, true);
      case "OPS-04":
        return this.readSale(request, scoped, built, false);
      case "OPS-05":
        return this.readQuarantine(request.storeId, scoped, built);
      case "OPS-06":
        return readCatalogue(request, built);
    }
  }

  // -------------------------------------------------------------------------
  // OPS-01 / OPS-02: the sync-ops summary
  // -------------------------------------------------------------------------

  private async readSummary(templateId: MoxTemplateId, storeId: string | null, scoped: Scoped, built: Built): Promise<void> {
    const body: SyncOpsSummaryBody = await this.syncOps.getSummary({ ...scoped, ...(storeId === null ? {} : { storeId }) });
    built.sources.push({ ns: "so", asOf: body.asOf, readAt: this.now(), httpStatus: 200 });
    const subject = storeId === null ? SCOPE : storeSubject(storeId);
    const put = (path: string, fact: Fact): void => void built.facts.set(refOf("so", subject, path), fact);
    if (templateId === "OPS-02") {
      const f = body.postingFreshness;
      put("postingFreshness.lastPosted.state", { value: f.lastPosted.state, unit: "state", enum: "last_posted_state" });
      put("postingFreshness.lastPosted.at", { value: f.lastPosted.at, unit: "time" });
      put("postingFreshness.pendingCount", { value: f.pendingCount, unit: "count" });
      put("postingFreshness.oldestPendingAt", { value: f.oldestPendingAt, unit: "time" });
      put("postingFreshness.oldestPendingAgeSeconds", { value: f.oldestPendingAgeSeconds, unit: "seconds" });
      return;
    }
    body.domains.forEach((domain, i) => {
      // connector_health is a TENANT-level fact: never shown as a store's (RT-1642).
      if (domain.domain === "connector_health") {
        if (storeId !== null) {
          built.gaps.push("tenant_level_fact");
          return;
        }
        built.notices.push("tenant_level_fact");
      }
      if (domain.status === "not_available") built.notices.push("domain_not_available");
      const at = `domains[${i}]`;
      put(`${at}.domain`, { value: domain.domain, unit: "state", enum: "domain" });
      put(`${at}.status`, { value: domain.status, unit: "state", enum: "domain_status" });
      put(`${at}.headlineCount`, { value: domain.headlineCount, unit: "count" });
      // `detail` (diagnostic English text) is never copied.
      if (domain.latestRun !== undefined && domain.latestRun !== null) {
        put(`${at}.latestRun.status`, { value: domain.latestRun.status, unit: "state", enum: "run_status" });
        put(`${at}.latestRun.at`, { value: domain.latestRun.at, unit: "time" });
      }
      if (domain.instances !== undefined) {
        put(`${at}.instances.total`, { value: domain.instances.total, unit: "count" });
        put(`${at}.instances.stale`, { value: domain.instances.stale, unit: "count" });
        put(`${at}.instances.neverSeen`, { value: domain.instances.neverSeen, unit: "count" });
      }
    });
  }

  // -------------------------------------------------------------------------
  // OPS-03 / OPS-04: one sale, in the E1 order
  // -------------------------------------------------------------------------

  private async readSale(request: ManagerOpsExplainRequest, scoped: Scoped, built: Built, posting: boolean): Promise<void> {
    const saleRef = request.saleRef;
    if (saleRef === undefined) throw new Error("a sale template reached the evidence build without a sale");
    const subject = saleSubject(saleRef);
    const put = (ns: MoxNs, path: string, fact: Fact): void => void built.facts.set(refOf(ns, subject, path), fact);

    const status: SaleSyncStatusBody = await this.saleSync.getSaleSyncStatus(scoped, saleRef);
    built.sources.push({ ns: "sss", asOf: null, readAt: this.now(), httpStatus: 200 });
    // A sale of another store than the one the controls chose is the same refusal as an absent one.
    if (request.storeId !== null && status.storeId !== request.storeId) throw new SaleSyncNotFoundError();
    put("sss", "syncStatus", { value: status.syncStatus, unit: "state", enum: "sync_status" });
    put("sss", "processedAt", { value: status.processedAt, unit: "time" });
    if (status.deadLetter !== null) {
      put("sss", "deadLetter.reasonCode", { value: status.deadLetter.reasonCode, unit: "code" });
      put("sss", "deadLetter.retryCount", { value: status.deadLetter.retryCount, unit: "count" });
      put("sss", "deadLetter.quarantinedAt", { value: status.deadLetter.quarantinedAt, unit: "time" });
    }

    let erp: DiagnosisInput["erpPosting"] = null;
    if (posting) {
      const sale: ConsoleSaleDetail = await this.sales.get(scoped, saleRef);
      built.sources.push({ ns: "sg", asOf: null, readAt: this.now(), httpStatus: 200 });
      // The `erpPosting` view only: lines, names, operator, device, tenders and the failure reason never enter.
      const view = sale.erpPosting;
      erp = { sale: view.sale, saleDocumentRef: view.saleDocumentRef, reversal: view.reversal };
      put("sg", "erpPosting.sale", { value: view.sale, unit: "state", enum: "erp_posting" });
      put("sg", "erpPosting.saleDocumentRef", { value: view.saleDocumentRef === null ? null : stripBidi(view.saleDocumentRef), unit: "id" });
      if (view.reversal !== null) {
        put("sg", "erpPosting.reversal", { value: view.reversal, unit: "state", enum: "erp_posting" });
        put("sg", "erpPosting.reversalDocumentRef", { value: view.reversalDocumentRef === null ? null : stripBidi(view.reversalDocumentRef), unit: "id" });
      }
    }

    const timeline: SaleAuditTimelineBody = await this.saleSync.getSaleAuditTimeline(scoped, saleRef);
    built.sources.push({ ns: "sat", asOf: null, readAt: this.now(), httpStatus: 200 });
    // Bounded: only the first entries enter the pack (OPS-04 shows them all; OPS-03 shows none).
    timeline.entries.slice(0, MOX_TIMELINE_MAX_ENTRIES).forEach((entry, i) => {
      put("sat", `entries[${i}].at`, { value: entry.at, unit: "time" });
      put("sat", `entries[${i}].event`, { value: entry.event, unit: "state", enum: "timeline_event" });
    });

    if (!posting) {
      built.gaps.push("timeline_no_erp_events");
      if (timeline.entries.length > MOX_TIMELINE_MAX_ENTRIES) built.notices.push("page_truncated");
      return;
    }
    const backlog = erp?.sale === "failed" ? await this.walkBacklog(status, scoped, built, subject) : "not_walked";
    const d = diagnose({ syncStatus: status.syncStatus, erpPosting: erp, backlog });
    built.notices.push(...d.notices);
    built.declined.push(...d.declined);
    built.diagnosis = diagnosisItem({ syncState: d.syncState, erpPostingState: d.erpPostingState, firstFailingBoundary: d.firstFailingBoundary, rule: d.rule });
  }

  /** The bounded backlog walk (E1 OD-3) for the dead-letter row of one sale post. */
  private async walkBacklog(status: SaleSyncStatusBody, scoped: Scoped, built: Built, subject: string): Promise<DiagnosisInput["backlog"]> {
    let cursor: string | null = null;
    for (let page = 1; page <= MOX_BACKLOG_WALK_CAP; page += 1) {
      const body = await this.syncOps.listPostingBacklog({
        ...scoped,
        storeId: status.storeId,
        cursor: cursor === null ? null : BigInt(cursor),
        limit: MOX_BACKLOG_PAGE_SIZE,
      });
      const hit = body.items.find(
        (item: PostingBacklogItem) => item.kind === "sale_post" && item.sourceSystem === status.sourceSystem && item.externalId === status.externalId,
      );
      const last = page === MOX_BACKLOG_WALK_CAP || hit !== undefined || body.nextCursor === null;
      if (last) built.sources.push({ ns: "spb", asOf: null, readAt: this.now(), httpStatus: 200, nextCursor: body.nextCursor });
      if (hit !== undefined) {
        const known = hit.rejectionClass !== null && (STATE_ENUMS.rejection_class as readonly string[]).includes(hit.rejectionClass);
        built.facts.set(refOf("spb", subject, "items[].rejectionClass"), { value: hit.rejectionClass, unit: "state", enum: "rejection_class" });
        built.facts.set(refOf("spb", subject, "items[].deadLetteredAt"), { value: hit.deadLetteredAt, unit: "time" });
        return known ? "matched" : "matched_unrecognised";
      }
      if (body.nextCursor === null) {
        built.gaps.push("backlog_no_match");
        return "no_match";
      }
      cursor = body.nextCursor;
    }
    built.gaps.push("backlog_walk_capped");
    return "walk_capped";
  }

  // -------------------------------------------------------------------------
  // OPS-05: the open quarantine, first page
  // -------------------------------------------------------------------------

  private async readQuarantine(storeId: string | null, scoped: Scoped, built: Built): Promise<void> {
    const page = await this.quarantine.list({
      ...scoped,
      ...(storeId === null ? {} : { storeId }),
      state: "open",
      cursor: null,
      limit: MOX_QUARANTINE_PAGE_SIZE,
    });
    built.sources.push({ ns: "sq", asOf: null, readAt: this.now(), httpStatus: 200, nextCursor: page.nextCursor });
    built.gaps.push("quarantine_open_only");
    if (page.nextCursor !== null) built.notices.push("page_truncated");
    for (const item of page.items) putQuarantineRow(built, item);
  }
}

/** One quarantine row: the allowlisted fields only (never the write-off note, the device or a name). */
function putQuarantineRow(built: Built, item: QuarantinedSaleBody): void {
  const subject = quarantineSubject(item.quarantineRef);
  const put = (path: string, fact: Fact): void => void built.facts.set(refOf("sq", subject, path), fact);
  put("receivedAt", { value: item.receivedAt, unit: "time" });
  put("reasonKind", { value: item.reasonKind, unit: "state", enum: "quarantine_reason" });
  put("tillErrorCode", { value: item.tillErrorCode, unit: "code" });
  put("state", { value: item.state, unit: "state", enum: "quarantine_state" });
  put("repairCount", { value: item.repairCount, unit: "count" });
  put("summary.occurredAt", { value: item.summary.occurredAt, unit: "time" });
  put("summary.posTotal", { value: item.summary.posTotal, unit: "money", currency: item.summary.currencyCode });
  put("summary.lineCount", { value: item.summary.lineCount, unit: "count" });
  // An untrusted identifier: bidi controls stripped; the client fences it.
  put("externalId", { value: stripBidi(item.externalId), unit: "id" });
}

/** OPS-06: no read. The completeness of each read the previous answer made, from the read catalogue. */
function readCatalogue(request: ManagerOpsExplainRequest, built: Built): void {
  const previous = request.previousIntent;
  const reads = previous === undefined ? (["so", "sss", "sat", "sq", "sg", "spb"] as const) : TEMPLATE_READS[previous.templateId];
  for (const ns of reads) {
    const op: MoxOperationId = NS_OPERATION[ns];
    built.facts.set(refOf("cat", SCOPE, `${op}.completeness`), { value: NS_COMPLETENESS[ns], unit: "state", enum: "completeness" });
    built.facts.set(refOf("cat", SCOPE, `${op}.asOf`), { value: ns === "so" ? "source" : "read_time", unit: "code" });
    if (ns !== "so") built.notices.push("read_time_not_source_asof");
  }
  if (previous !== undefined) {
    built.notices.push("current_state_only");
    built.gaps.push(...staticGapsOf(previous.templateId, previous.storeId));
    if (previous.templateId === "OPS-01" && previous.storeId === null) built.notices.push("tenant_level_fact");
  }
}

function assemble(templateId: MoxTemplateId, request: ManagerOpsExplainRequest, tenantId: string, built: Built): EvidencePack {
  const notices: MoxNotice[] = [...built.notices];
  if (built.sources.length > 0) notices.unshift("current_state_only");
  if (built.sources.some((s) => s.asOf === null)) notices.push("read_time_not_source_asof");
  const meta = metaItem({
    templateId,
    tenantRef: tenantId,
    scopeMode: request.storeId === null ? "all_in_scope" : "store",
    storeIds: request.storeId === null ? [] : [request.storeId],
    saleRef: request.saleRef ?? null,
    notices: uniq(notices),
    declined: uniq(built.declined),
    gaps: uniq(built.gaps),
    sources: built.sources.map((s) => s.ns),
    previousTemplateId: templateId === "OPS-06" ? (request.previousIntent?.templateId ?? null) : null,
  });
  return {
    items: [
      meta,
      ...built.sources.map(sourceItem),
      ...(built.diagnosis === null ? [] : [built.diagnosis]),
      ...[...built.facts.entries()].map(([ref, fact]) => factItem(ref, fact)),
    ],
  };
}
