/**
 * RT-1667 — the evidence pack `mox-pack/1`: one `pack.meta` header, one `src.<ns>` item per source
 * read, an optional `diagnosis`, and one item per allowlisted fact (its `ref` is the citation). It
 * fits the existing `EvidencePack` port unchanged.
 *
 * Never in a pack: an operator or customer name, a device label, a tender ref, a sale line or its
 * name, `erpPostingFailure.reason`, a write-off note, a summary domain's `detail` text, the question
 * text. `externalId` / `sourceSystem` enter only as untrusted identifiers (unit `id`), bidi-stripped,
 * and are fenced by the client. `tenantRef` is the session's own tenant and is never rendered.
 */
import type { EvidenceFieldValue, EvidenceItem, EvidencePack } from "../ports/model-provider.port";
import {
  MOX_BOUNDARIES,
  MOX_COMPLETENESS,
  MOX_DECLINES,
  MOX_DIAGNOSIS_RULES,
  MOX_ERP_POSTING_STATES,
  MOX_FEATURE_ID,
  MOX_GAPS,
  MOX_MATCH_VERSION,
  MOX_NOTICES,
  MOX_PACK_VERSION,
  MOX_SKILL_ID,
  MOX_SYNC_STATES,
  MOX_TEMPLATES_VERSION,
  MOX_TEMPLATE_IDS,
  type MoxBoundary,
  type MoxCompleteness,
  type MoxDecline,
  type MoxDiagnosisRule,
  type MoxErpPostingState,
  type MoxGap,
  type MoxNotice,
  type MoxSyncState,
  type MoxTemplateId,
} from "./mox.constants";
import { DIAGNOSIS_REF, META_REF, MOX_NAMESPACES, NS_COMPLETENESS, NS_CONTRACT_VERSION, NS_OPERATION, NS_ROUTE, SRC_REF, type MoxNs } from "./mox.refs";

// ---------------------------------------------------------------------------
// Fact units and the closed state enums
// ---------------------------------------------------------------------------

export const FACT_UNITS = ["count", "seconds", "time", "money", "state", "code", "id", "date"] as const;
export type FactUnit = (typeof FACT_UNITS)[number];

/** Each state vocabulary as its source contract declares it. A value outside it renders "unknown state". */
export const STATE_ENUMS = {
  domain: ["posting", "reconciliation", "connector_health", "product_master"],
  domain_status: ["ok", "attention", "not_available"],
  run_status: ["running", "completed", "failed"],
  last_posted_state: ["known", "unknown", "none"],
  sync_status: ["captured", "synced", "failed-retryable", "failed-needs-repair"],
  erp_posting: ["posted", "pending", "failed", "unknown"],
  timeline_event: ["sale.captured", "sync.synced", "sync.needs_repair", "sync.retryable", "repair.resolved"],
  quarantine_state: ["open", "captured", "already-captured", "written-off"],
  quarantine_reason: ["refused", "payload_divergence", "cashier_claim_refused", "held_previous_pairing"],
  rejection_class: [
    "unmapped_item", "unmapped_store", "unmapped_account", "validation", "closed_period", "retry_budget_exhausted",
    "reconciliation_required", "other",
  ],
  completeness: [...MOX_COMPLETENESS],
} as const satisfies Record<string, readonly string[]>;
export type StateEnum = keyof typeof STATE_ENUMS;

export interface Fact {
  readonly value: string | number | null;
  readonly unit: FactUnit;
  /** For `state`: the vocabulary the value comes from. */
  readonly enum?: StateEnum;
  /** For `money`: the currency the read returned with it. */
  readonly currency?: string | null;
}

export function factItem(ref: string, fact: Fact): EvidenceItem {
  return {
    ref,
    fields: {
      value: fact.value,
      unit: fact.unit,
      enum: fact.enum ?? null,
      currency: fact.currency ?? null,
    },
  };
}

/** The fact at `ref`, or undefined. */
export function factOf(pack: EvidencePack, ref: string): Fact | undefined {
  const fields = pack.items.find((item) => item.ref === ref)?.fields;
  if (fields === undefined) return undefined;
  const unit = fields["unit"];
  const value = fields["value"];
  if (typeof unit !== "string" || !(FACT_UNITS as readonly string[]).includes(unit)) return undefined;
  if (value !== null && typeof value !== "string" && typeof value !== "number") return undefined;
  const e = fields["enum"];
  const currency = fields["currency"];
  return {
    value,
    unit: unit as FactUnit,
    ...(typeof e === "string" && e in STATE_ENUMS ? { enum: e as StateEnum } : {}),
    ...(typeof currency === "string" ? { currency } : {}),
  };
}

/** The display label of a state value: `<enum>.<value>`, or `unknown_state` for a value the enum does not hold. */
export function stateLabel(e: StateEnum, value: unknown): string {
  return typeof value === "string" && (STATE_ENUMS[e] as readonly string[]).includes(value) ? `${e}.${value}` : "unknown_state";
}

// ---------------------------------------------------------------------------
// pack.meta
// ---------------------------------------------------------------------------

export interface PackMeta {
  readonly templateId: MoxTemplateId;
  readonly tenantRef: string;
  readonly scopeMode: "store" | "all_in_scope";
  readonly storeIds: readonly string[];
  readonly saleRef: string | null;
  readonly notices: readonly MoxNotice[];
  readonly declined: readonly MoxDecline[];
  readonly gaps: readonly MoxGap[];
  /** The reads behind the answer, in read order. */
  readonly sources: readonly MoxNs[];
  /** OPS-06: the template whose completeness is explained (nothing is read). */
  readonly previousTemplateId: MoxTemplateId | null;
}

const csv = (values: readonly string[]): string => values.join(",");
const unCsv = (text: EvidenceFieldValue | undefined): string[] => (typeof text === "string" && text.length > 0 ? text.split(",") : []);

export function metaItem(meta: PackMeta): EvidenceItem {
  return {
    ref: META_REF,
    fields: {
      packVersion: MOX_PACK_VERSION,
      skillId: MOX_SKILL_ID,
      featureId: MOX_FEATURE_ID,
      templateId: meta.templateId,
      templateVersion: MOX_TEMPLATES_VERSION,
      matchVersion: MOX_MATCH_VERSION,
      tenantRef: meta.tenantRef,
      scopeMode: meta.scopeMode,
      storeIds: csv(meta.storeIds),
      saleRef: meta.saleRef,
      period: "current",
      notices: csv(meta.notices),
      declined: csv(meta.declined),
      gaps: csv(meta.gaps),
      sources: csv(meta.sources),
      previousTemplateId: meta.previousTemplateId,
    },
  };
}

function oneOf<T extends string>(allowed: readonly T[], value: EvidenceFieldValue | undefined, what: string): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`mox pack: invalid ${what}`);
}

const manyOf = <T extends string>(allowed: readonly T[], value: EvidenceFieldValue | undefined, what: string): T[] =>
  unCsv(value).map((v) => oneOf(allowed, v, what));

export function parseMeta(pack: EvidencePack): PackMeta {
  const fields = pack.items.find((item) => item.ref === META_REF)?.fields;
  if (fields === undefined) throw new Error("pack has no pack.meta");
  if (fields["packVersion"] !== MOX_PACK_VERSION || fields["featureId"] !== MOX_FEATURE_ID) throw new Error("pack.meta: not a mox pack");
  const tenantRef = fields["tenantRef"];
  const saleRef = fields["saleRef"];
  const previous = fields["previousTemplateId"];
  return {
    templateId: oneOf(MOX_TEMPLATE_IDS, fields["templateId"], "templateId"),
    tenantRef: typeof tenantRef === "string" ? tenantRef : "",
    scopeMode: oneOf(["store", "all_in_scope"] as const, fields["scopeMode"], "scopeMode"),
    storeIds: unCsv(fields["storeIds"]),
    saleRef: typeof saleRef === "string" ? saleRef : null,
    notices: manyOf(MOX_NOTICES, fields["notices"], "notice"),
    declined: manyOf(MOX_DECLINES, fields["declined"], "decline"),
    gaps: manyOf(MOX_GAPS, fields["gaps"], "gap"),
    sources: manyOf(MOX_NAMESPACES, fields["sources"], "source"),
    previousTemplateId: previous === null || previous === undefined ? null : oneOf(MOX_TEMPLATE_IDS, previous, "previousTemplateId"),
  };
}

// ---------------------------------------------------------------------------
// src.<ns>
// ---------------------------------------------------------------------------

export interface SourceRead {
  readonly ns: MoxNs;
  /** The read's own instant; null when the read has none (then `readAt` is shown, with a notice). */
  readonly asOf: string | null;
  readonly readAt: string;
  readonly httpStatus: number;
  /** A paged read: the cursor after the last page read (non-null means more rows exist). */
  readonly nextCursor?: string | null;
}

export function sourceItem(read: SourceRead): EvidenceItem {
  return {
    ref: SRC_REF(read.ns),
    fields: {
      route: NS_ROUTE[read.ns],
      operationId: NS_OPERATION[read.ns],
      contractVersion: NS_CONTRACT_VERSION[read.ns],
      asOf: read.asOf,
      readAt: read.readAt,
      completeness: NS_COMPLETENESS[read.ns],
      httpStatus: read.httpStatus,
      ...(read.nextCursor === undefined ? {} : { nextCursor: read.nextCursor }),
    },
  };
}

export interface ParsedSource {
  readonly operationId: (typeof NS_OPERATION)[MoxNs];
  readonly contractVersion: string;
  readonly asOf: string | null;
  readonly readAt: string;
  readonly completeness: MoxCompleteness;
}

export function parseSource(pack: EvidencePack, ns: MoxNs): ParsedSource {
  const fields = pack.items.find((item) => item.ref === SRC_REF(ns))?.fields;
  if (fields === undefined) throw new Error(`pack has no ${SRC_REF(ns)}`);
  const asOf = fields["asOf"];
  return {
    operationId: NS_OPERATION[ns],
    contractVersion: String(fields["contractVersion"]),
    asOf: typeof asOf === "string" ? asOf : null,
    readAt: String(fields["readAt"]),
    completeness: oneOf(MOX_COMPLETENESS, fields["completeness"], "completeness"),
  };
}

// ---------------------------------------------------------------------------
// diagnosis
// ---------------------------------------------------------------------------

export interface Diagnosis {
  readonly syncState: MoxSyncState;
  readonly erpPostingState: MoxErpPostingState;
  readonly firstFailingBoundary: MoxBoundary;
  readonly rule: MoxDiagnosisRule;
}

export function diagnosisItem(d: Diagnosis): EvidenceItem {
  return { ref: DIAGNOSIS_REF, fields: { ...d } };
}

export function parseDiagnosis(pack: EvidencePack): Diagnosis | null {
  const fields = pack.items.find((item) => item.ref === DIAGNOSIS_REF)?.fields;
  if (fields === undefined) return null;
  return {
    syncState: oneOf(MOX_SYNC_STATES, fields["syncState"], "syncState"),
    erpPostingState: oneOf(MOX_ERP_POSTING_STATES, fields["erpPostingState"], "erpPostingState"),
    firstFailingBoundary: oneOf(MOX_BOUNDARIES, fields["firstFailingBoundary"], "firstFailingBoundary"),
    rule: oneOf(MOX_DIAGNOSIS_RULES, fields["rule"], "rule"),
  };
}
