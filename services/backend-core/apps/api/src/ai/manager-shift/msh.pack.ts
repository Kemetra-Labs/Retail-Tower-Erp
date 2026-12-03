/**
 * RT-1696 — the evidence pack `msh-pack/1` (amendment §5): one `pack.meta` header, one `src.<ns>`
 * item per source read and one item per allowlisted fact (its `ref` is the citation). It fits the
 * `EvidencePack` port unchanged.
 *
 * A fact is copied as the read returned it; a template never computes (§6). The one value the
 * builder adds is the variance direction, READ from the sign of the recorded string (the Console's
 * own label rule), never computed from the amounts.
 *
 * Never in a pack (AI-10, G-S7): a user id (`openingUserId`, `closingUserId`, `recordedByUserId`,
 * `varianceApprovedByUserId`), a cashier's display name, the free text `forcedReason` and a
 * movement `note` (reduced to `forcedReasonRecorded`), the terminal id and label, a store name, the
 * question text. `tenantRef` is the session's own tenant and is never rendered.
 */
import type { EvidenceItem, EvidencePack } from "../ports/model-provider.port";
import {
  csv,
  firstFieldsByRef,
  META_REF,
  metaFieldsOf,
  metaListFields,
  oneOf,
  parseMetaLists,
  parseSourceRead,
  readFact,
  sourceReadFields,
  stateLabelIn,
  textOrNull,
  unCsv,
  type Tier0MetaLists,
  type Tier0SourceRead,
} from "../tier0/pack";
import {
  MSH_DECLINES,
  MSH_FEATURE_ID,
  MSH_GAPS,
  MSH_MATCH_VERSION,
  MSH_NOTICES,
  MSH_PACK_VERSION,
  MSH_ROLES,
  MSH_SKILL_ID,
  MSH_TEMPLATES_VERSION,
  MSH_TEMPLATE_IDS,
  type MshDecline,
  type MshGap,
  type MshNotice,
  type MshRole,
  type MshTemplateId,
} from "./msh.constants";
import { MSH_NAMESPACES, NS_COMPLETENESS, NS_CONTRACT_VERSION, NS_OPERATION, SRC_REF, type MshNs } from "./msh.refs";

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

const FACT_UNITS = ["money", "count", "time", "date", "state", "code", "ref"] as const;
type FactUnit = (typeof FACT_UNITS)[number];

/** Each state vocabulary as its source contract declares it. A value outside it renders "unknown_state". */
const STATE_ENUMS = {
  close_kind: ["normal", "forced"],
  tri_state: ["yes", "no", "unknown"],
  approver_check: ["not_applicable", "verified", "unverified"],
  policy_mode: ["none", "limit"],
  variance_direction: ["shortage", "overage", "no_difference"],
  flag: ["true", "false"],
  movement_kind: ["pay_in", "pay_out"],
  reason_code: ["bank_drop", "float_top_up", "petty_expense", "other"],
  shift_source: ["cash_up", "legacy"],
} as const satisfies Record<string, readonly string[]>;
export type StateEnum = keyof typeof STATE_ENUMS;

export interface Fact {
  readonly value: string | number | null;
  readonly unit: FactUnit;
  /** For `state`: the vocabulary the value comes from. */
  readonly enum?: StateEnum;
}

export function factItem(ref: string, fact: Fact): EvidenceItem {
  return { ref, fields: { value: fact.value, unit: fact.unit, enum: fact.enum ?? null } };
}

/** A lookup of the pack's facts by ref, indexed once; the FIRST item of a ref wins. */
export function factIndexOf(pack: EvidencePack): (ref: string) => Fact | undefined {
  const fieldsAt = firstFieldsByRef(pack);
  return (ref) => readFact(fieldsAt(ref), FACT_UNITS, STATE_ENUMS);
}

/** `<enum>.<value>`, or `unknown_state` for a value the enum does not hold. */
export const stateLabel = (e: StateEnum, value: unknown): string => stateLabelIn(STATE_ENUMS, e, value);

/**
 * The direction label of a recorded variance, READ from the sign of its exact-decimal string (the
 * Console's `shiftCloseLogic` rule): a leading `-` is a shortage, all zeros no difference, else an
 * overage. Never a subtraction, an absolute value or a comparison with a limit.
 */
export function varianceDirectionOf(variance: string): "shortage" | "overage" | "no_difference" {
  if (/^-/.test(variance)) return "shortage";
  return /^[+]?0*(\.0*)?$/.test(variance) ? "no_difference" : "overage";
}

// ---------------------------------------------------------------------------
// pack.meta
// ---------------------------------------------------------------------------

export interface PackMeta extends Tier0MetaLists<MshNotice, MshDecline, MshGap, MshNs> {
  readonly templateId: MshTemplateId;
  readonly tenantRef: string;
  readonly callerRole: MshRole;
  readonly storeRefs: readonly string[];
  readonly shiftRef: string | null;
  /** `today`, `yesterday` or the requested date; null when the template takes no day. */
  readonly dateRef: string | null;
}

export function metaItem(meta: PackMeta): EvidenceItem {
  return {
    ref: META_REF,
    fields: {
      packVersion: MSH_PACK_VERSION,
      featureId: MSH_FEATURE_ID,
      skillId: MSH_SKILL_ID,
      templateId: meta.templateId,
      templateVersion: MSH_TEMPLATES_VERSION,
      matchVersion: MSH_MATCH_VERSION,
      tenantRef: meta.tenantRef,
      callerRole: meta.callerRole,
      storeRefs: csv(meta.storeRefs),
      shiftRef: meta.shiftRef,
      dateRef: meta.dateRef,
      moneyUnit: "decimal4-text (1-4 dp, as recorded)",
      countUnit: "integer",
      ...metaListFields(meta),
    },
  };
}

export function parseMeta(pack: EvidencePack): PackMeta {
  const fields = metaFieldsOf(pack, MSH_PACK_VERSION, MSH_FEATURE_ID);
  return {
    templateId: oneOf(MSH_TEMPLATE_IDS, fields["templateId"], "templateId"),
    tenantRef: textOrNull(fields["tenantRef"]) ?? "",
    callerRole: oneOf(MSH_ROLES, fields["callerRole"], "callerRole"),
    storeRefs: unCsv(fields["storeRefs"]),
    shiftRef: textOrNull(fields["shiftRef"]),
    dateRef: textOrNull(fields["dateRef"]),
    ...parseMetaLists(fields, { notices: MSH_NOTICES, declines: MSH_DECLINES, gaps: MSH_GAPS, sources: MSH_NAMESPACES }),
  };
}

// ---------------------------------------------------------------------------
// src.<ns>
// ---------------------------------------------------------------------------

/**
 * One read behind the answer, with the source's asOf rule (§3): one close is its `receivedAt`; the
 * closes list the server instant read BEFORE the first page (`readStartedAt`, the interim rule O-S1, a
 * lower bound); open shifts the read's own `evaluatedAt`.
 */
export type SourceRead = Tier0SourceRead<MshNs>;

export function sourceItem(read: SourceRead): EvidenceItem {
  const ns = read.ns;
  return { ref: SRC_REF(ns), fields: { operationId: NS_OPERATION[ns], contractVersion: NS_CONTRACT_VERSION[ns], completeness: NS_COMPLETENESS[ns], ...sourceReadFields(read) } };
}

export const parseSource = (pack: EvidencePack, ns: MshNs): SourceRead => parseSourceRead(pack, ns, SRC_REF(ns));
