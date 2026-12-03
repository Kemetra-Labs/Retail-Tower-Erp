/**
 * RT-1689 — the evidence pack `mcx-pack/1` (amendment §3.2): one `pack.meta` header, one `src.<ns>`
 * item per source read, one item per allowlisted fact (its `ref` is the citation) and one `link:` item
 * per cleanup-candidate Console link the caller's role may open. It fits the `EvidencePack` port
 * unchanged.
 *
 * A fact is copied as the read returned it, or (N-2, `derived: true`) counted by THIS builder over a
 * completely walked read; a template never computes. Untrusted text (`identifier_value`, an import
 * name cell) has unit `text`: bidi controls stripped, rendered as an `untrusted` cell the client fences
 * and isolates. Never in a pack: raw import cells other than the product-name cell, candidate names,
 * a run result's `detail`, a store name, the question text. `tenantRef` is the session's own tenant
 * and is never rendered.
 */
import type { EvidenceItem, EvidencePack } from "../ports/model-provider.port";
import { ALL_IN_SCOPE, csv, firstFieldsByRef, manyOf, META_REF, metaFieldsOf, oneOf, readFact, stateLabelIn, unCsv } from "../tier0/pack";
import {
  MCX_DECLINES,
  MCX_FEATURE_ID,
  MCX_GAPS,
  MCX_LINK_SCREENS,
  MCX_MATCH_VERSION,
  MCX_NOTICES,
  MCX_PACK_VERSION,
  MCX_ROLES,
  MCX_SKILL_ID,
  MCX_TEMPLATES_VERSION,
  MCX_TEMPLATE_IDS,
  type McxDecline,
  type McxGap,
  type McxLinkScreen,
  type McxNotice,
  type McxRole,
  type McxTemplateId,
} from "./mcx.constants";
import { MCX_NAMESPACES, NS_CONTRACT_VERSION, NS_OPERATION, SRC_REF, type McxNs } from "./mcx.refs";

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

const FACT_UNITS = ["count", "time", "state", "code", "text", "ref"] as const;
type FactUnit = (typeof FACT_UNITS)[number];

/** Each state vocabulary as its source contract declares it. A value outside it renders "unknown_state". */
export const STATE_ENUMS = {
  import_state: ["draft", "validated", "pending_approval", "approved", "published", "cancelled", "expired"],
  import_mode: ["create", "update", "upsert"],
  flag: ["true", "false"],
  row_status: ["ready_create", "ready_update", "unchanged", "needs_review", "error", "excluded"],
  review_reason: ["ambiguous", "no_identifier", "sku_mismatch", "store_scoped_conflict", "possible_duplicate"],
  identifier_type: ["barcode", "sku", "plu", "supplier_code", "external_pos_id"],
  mismatch_class: ["match", "unmapped_dp2_product", "suggestion_unconfirmed", "unmapped_erpnext_item", "attribute_drift", "sellable_state_divergence"],
  run_status: ["running", "completed", "failed"],
  view_status: ["available", "unavailable", "partial"],
} as const satisfies Record<string, readonly string[]>;
export type StateEnum = keyof typeof STATE_ENUMS;

export interface Fact {
  readonly value: string | number | null;
  readonly unit: FactUnit;
  /** For `state`: the vocabulary the value comes from. */
  readonly enum?: StateEnum;
  /** N-2: counted by the pack builder over a completely walked read (`derivation: count_of_records`). */
  readonly derived?: true;
}

export function factItem(ref: string, fact: Fact): EvidenceItem {
  return { ref, fields: { value: fact.value, unit: fact.unit, enum: fact.enum ?? null, derived: fact.derived === true } };
}

/** A lookup of the pack's facts by ref, indexed once; the FIRST item of a ref wins. */
export function factIndexOf(pack: EvidencePack): (ref: string) => Fact | undefined {
  const fieldsAt = firstFieldsByRef(pack);
  return (ref) => {
    const fields = fieldsAt(ref);
    const fact = readFact(fields, FACT_UNITS, STATE_ENUMS);
    return fact === undefined ? undefined : { ...fact, ...(fields!["derived"] === true ? { derived: true as const } : {}) };
  };
}

/** `<enum>.<value>`, or `unknown_state` for a value the enum does not hold. */
export const stateLabel = (e: StateEnum, value: unknown): string => stateLabelIn(STATE_ENUMS, e, value);

// ---------------------------------------------------------------------------
// pack.meta
// ---------------------------------------------------------------------------

export interface PackMeta {
  readonly templateId: McxTemplateId;
  readonly tenantRef: string;
  readonly callerRole: McxRole;
  readonly scopeMode: typeof ALL_IN_SCOPE | "stores";
  readonly storeRefs: readonly string[];
  readonly batchRef: string | null;
  readonly runRef: string | null;
  readonly periodFrom: string | null;
  readonly periodTo: string | null;
  readonly notices: readonly McxNotice[];
  readonly declined: readonly McxDecline[];
  readonly gaps: readonly McxGap[];
  /** The reads behind the answer, in read order. */
  readonly sources: readonly McxNs[];
}

export function metaItem(meta: PackMeta): EvidenceItem {
  return {
    ref: META_REF,
    fields: {
      packVersion: MCX_PACK_VERSION,
      featureId: MCX_FEATURE_ID,
      skillId: MCX_SKILL_ID,
      templateId: meta.templateId,
      templateVersion: MCX_TEMPLATES_VERSION,
      matchVersion: MCX_MATCH_VERSION,
      tenantRef: meta.tenantRef,
      callerRole: meta.callerRole,
      scopeMode: meta.scopeMode,
      storeRefs: csv(meta.storeRefs),
      batchRef: meta.batchRef,
      runRef: meta.runRef,
      periodFrom: meta.periodFrom,
      periodTo: meta.periodTo,
      countUnit: "integer",
      notices: csv(meta.notices),
      declined: csv(meta.declined),
      gaps: csv(meta.gaps),
      sources: csv(meta.sources),
    },
  };
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function parseMeta(pack: EvidencePack): PackMeta {
  const fields = metaFieldsOf(pack, MCX_PACK_VERSION, MCX_FEATURE_ID);
  return {
    templateId: oneOf(MCX_TEMPLATE_IDS, fields["templateId"], "templateId"),
    tenantRef: textOrNull(fields["tenantRef"]) ?? "",
    callerRole: oneOf(MCX_ROLES, fields["callerRole"], "callerRole"),
    scopeMode: oneOf([ALL_IN_SCOPE, "stores"] as const, fields["scopeMode"], "scopeMode"),
    storeRefs: unCsv(fields["storeRefs"]),
    batchRef: textOrNull(fields["batchRef"]),
    runRef: textOrNull(fields["runRef"]),
    periodFrom: textOrNull(fields["periodFrom"]),
    periodTo: textOrNull(fields["periodTo"]),
    notices: manyOf(MCX_NOTICES, fields["notices"], "notice"),
    declined: manyOf(MCX_DECLINES, fields["declined"], "decline"),
    gaps: manyOf(MCX_GAPS, fields["gaps"], "gap"),
    sources: manyOf(MCX_NAMESPACES, fields["sources"], "source"),
  };
}

// ---------------------------------------------------------------------------
// src.<ns>
// ---------------------------------------------------------------------------

export interface SourceRead {
  readonly ns: McxNs;
  /** The source's own asOf rule (§3.1); null when it has none (a run that has not finished). */
  readonly asOf: string | null;
  readonly readAt: string;
  /** Every row of the read was seen (no truncation, no capped walk). */
  readonly complete: boolean;
  readonly pagesRead: number;
  /** The rows the read(s) returned; null for a single-object read. */
  readonly rowsReturned: number | null;
}

export function sourceItem(read: SourceRead): EvidenceItem {
  return {
    ref: SRC_REF(read.ns),
    fields: {
      operationId: NS_OPERATION[read.ns],
      contractVersion: NS_CONTRACT_VERSION[read.ns],
      asOf: read.asOf,
      readAt: read.readAt,
      complete: read.complete,
      pagesRead: read.pagesRead,
      rowsReturned: read.rowsReturned,
    },
  };
}

export function parseSource(pack: EvidencePack, ns: McxNs): SourceRead {
  const fields = pack.items.find((item) => item.ref === SRC_REF(ns))?.fields;
  if (fields === undefined) throw new Error(`pack has no ${SRC_REF(ns)}`);
  const pages = fields["pagesRead"];
  const rows = fields["rowsReturned"];
  return {
    ns,
    asOf: textOrNull(fields["asOf"]),
    readAt: String(fields["readAt"]),
    complete: fields["complete"] === true,
    pagesRead: typeof pages === "number" ? pages : 0,
    rowsReturned: typeof rows === "number" ? rows : null,
  };
}

// ---------------------------------------------------------------------------
// link:<screen>:<param>
// ---------------------------------------------------------------------------

export interface PackLink {
  readonly ref: string;
  readonly screen: McxLinkScreen;
  readonly route: string;
  readonly labelKey: string;
}

export const linkItem = (link: PackLink): EvidenceItem => ({ ref: link.ref, fields: { screen: link.screen, route: link.route, labelKey: link.labelKey } });

/** Every link item of the pack, in pack order. */
export function linksOf(pack: EvidencePack): PackLink[] {
  return pack.items
    .filter((item) => item.ref.startsWith("link:"))
    .map((item) => ({
      ref: item.ref,
      screen: oneOf(MCX_LINK_SCREENS, item.fields["screen"], "link screen"),
      route: String(item.fields["route"]),
      labelKey: String(item.fields["labelKey"]),
    }));
}
