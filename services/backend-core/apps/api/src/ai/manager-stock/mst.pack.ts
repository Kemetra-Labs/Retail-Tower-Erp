/**
 * RTV-64 — the evidence pack `mst-pack/1`: one `pack.meta` header, one `src.<ns>` item per source read and
 * one item per allowlisted fact (its `ref` is the citation). It fits the `EvidencePack` port unchanged.
 *
 * A fact is copied as the read returned it; neither the builder nor a template computes. A quantity stays
 * the read's decimal text. A product name and a stocking unit are untrusted text (unit `text`): bidi controls
 * stripped, rendered as an `untrusted` cell the client fences and isolates. Never in a pack: a store name,
 * the question text. `tenantRef` is the session's own tenant and is never rendered.
 */
import type { EvidenceItem, EvidencePack } from "../ports/model-provider.port";
import {
  ALL_IN_SCOPE,
  csv,
  META_REF,
  metaFieldsOf,
  metaListFields,
  oneOf,
  parseMetaLists,
  parseSourceRead,
  sourceReadFields,
  tier0Facts,
  type Tier0Fact,
  type Tier0MetaLists,
  type Tier0SourceRead,
} from "../tier0/pack";
import {
  MST_DECLINES,
  MST_FEATURE_ID,
  MST_GAPS,
  MST_MATCH_VERSION,
  MST_NOTICES,
  MST_PACK_VERSION,
  MST_SKILL_ID,
  MST_TEMPLATES_VERSION,
  MST_TEMPLATE_IDS,
  type MstDecline,
  type MstGap,
  type MstNotice,
  type MstTemplateId,
} from "./mst.constants";
import { MST_NAMESPACES, NS_CONTRACT_VERSION, NS_OPERATION, SRC_REF, type MstNs } from "./mst.refs";

const FACT_UNITS = ["quantity", "count", "time", "date", "state", "text", "ref"] as const;

/** Each state vocabulary as its source contract declares it. A value outside it renders "unknown_state". */
const STATE_ENUMS = {
  trust_state: ["trusted", "not_trusted"],
  trust_reason: [
    "tracked_product",
    "last_count_not_applied",
    "count_waiting_for_approval",
    "never_counted",
    "sales_do_not_lower_stock",
    "sales_not_in_stock",
    "sale_held_back",
    "sales_waiting_on_till",
    "erp_movement_not_in_stock",
    "count_unclear",
    "stock_below_zero",
  ],
  cover_state: ["ok", "no_recent_sales", "unknown"],
  cause: ["selling_faster", "transferred_out", "returned_to_supplier", "corrected_down", "sold_more_than_received", "no_delivery"],
  movement_kind: ["sold", "customer_returns", "delivered", "returned_to_supplier", "transferred_in", "transferred_out", "count_corrections", "other"],
  delivery_source: ["supplier", "transfer"],
  band: ["critical", "low"],
} as const satisfies Record<string, readonly string[]>;
export type StateEnum = keyof typeof STATE_ENUMS;

export type Fact = Tier0Fact<(typeof FACT_UNITS)[number], StateEnum>;

const FACTS = tier0Facts(FACT_UNITS, STATE_ENUMS);
export const factItem = FACTS.itemOf;
export const factIndexOf = FACTS.indexOf;
export const stateLabel = FACTS.labelOf;

export interface PackMeta extends Tier0MetaLists<MstNotice, MstDecline, MstGap, MstNs> {
  readonly templateId: MstTemplateId;
}

/** `tenantRef`, the scope and the product say whose run it was; a renderer needs only the template and the lists. */
export function metaItem(meta: PackMeta, run: { readonly tenantRef: string; readonly storeRefs: readonly string[]; readonly productRef: string | null }): EvidenceItem {
  return {
    ref: META_REF,
    fields: {
      packVersion: MST_PACK_VERSION,
      featureId: MST_FEATURE_ID,
      skillId: MST_SKILL_ID,
      templateId: meta.templateId,
      templateVersion: MST_TEMPLATES_VERSION,
      matchVersion: MST_MATCH_VERSION,
      tenantRef: run.tenantRef,
      scopeMode: run.storeRefs.length === 0 ? ALL_IN_SCOPE : "stores",
      storeRefs: csv(run.storeRefs),
      productRef: run.productRef,
      quantityUnit: "decimal text, as the read returned it",
      countUnit: "integer",
      ...metaListFields(meta),
    },
  };
}

export function parseMeta(pack: EvidencePack): PackMeta {
  const fields = metaFieldsOf(pack, MST_PACK_VERSION, MST_FEATURE_ID);
  return {
    templateId: oneOf(MST_TEMPLATE_IDS, fields["templateId"], "templateId"),
    ...parseMetaLists(fields, { notices: MST_NOTICES, declines: MST_DECLINES, gaps: MST_GAPS, sources: MST_NAMESPACES }),
  };
}

/** The operation and contract version of a read's namespace. */
const originOf = (ns: MstNs) => ({ operationId: NS_OPERATION[ns], contractVersion: NS_CONTRACT_VERSION[ns] });

/** One read behind the answer; its asOf is the read's own (the start of its one-snapshot transaction). */
export type SourceRead = Tier0SourceRead<MstNs>;

export const sourceItem = (read: SourceRead): EvidenceItem => ({ ref: SRC_REF(read.ns), fields: { ...originOf(read.ns), ...sourceReadFields(read) } });
export const parseSource = (pack: EvidencePack, ns: MstNs): SourceRead => parseSourceRead(pack, ns, SRC_REF(ns));
