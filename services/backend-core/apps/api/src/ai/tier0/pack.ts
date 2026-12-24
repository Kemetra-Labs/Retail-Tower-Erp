/**
 * RT-1667 — the `pack.meta` codec helpers that the Manager Sales (`msx-pack/1`) and Manager Ops
 * (`mox-pack/1`) packs share: a list is one comma-joined field (the `EvidencePack` port holds scalars
 * only), and every enum value read back is checked against its closed vocabulary. Pure.
 */
import type { EvidenceFieldValue, EvidenceItem, EvidencePack } from "../ports/model-provider.port";

export const META_REF = "pack.meta";

/** The scope mode of a request over every store of the caller's scope (pack.meta and audit metadata). */
export const ALL_IN_SCOPE = "all_in_scope" as const;

export const csv = (values: readonly string[]): string => values.join(",");
export const unCsv = (text: EvidenceFieldValue | undefined): string[] => (typeof text === "string" && text.length > 0 ? text.split(",") : []);

export function oneOf<T extends string>(allowed: readonly T[], value: EvidenceFieldValue | undefined, what: string): T {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  throw new Error(`pack.meta: invalid ${what}`);
}

export const manyOf = <T extends string>(allowed: readonly T[], value: EvidenceFieldValue | undefined, what: string): T[] =>
  unCsv(value).map((v) => oneOf(allowed, v, what));

/** The `pack.meta` fields of a pack of this version and feature (anything else is a defect). */
export function metaFieldsOf(pack: EvidencePack, packVersion: string, featureId: string): Readonly<Record<string, EvidenceFieldValue>> {
  const fields = pack.items.find((item) => item.ref === META_REF)?.fields;
  if (fields === undefined) throw new Error("pack has no pack.meta");
  if (fields["packVersion"] !== packVersion || fields["featureId"] !== featureId) throw new Error(`pack.meta: not a ${packVersion} pack`);
  return fields;
}

/** The fields of the FIRST item of each ref, indexed once (a renderer reads many cells). */
export function firstFieldsByRef(pack: EvidencePack): (ref: string) => EvidenceItem["fields"] | undefined {
  const byRef = new Map<string, EvidenceItem["fields"]>();
  for (const item of pack.items) if (!byRef.has(item.ref)) byRef.set(item.ref, item.fields);
  return (ref) => byRef.get(ref);
}

export interface Tier0Fact<U extends string, E extends string> {
  readonly value: string | number | null;
  readonly unit: U;
  /** For a state: the vocabulary the value comes from. */
  readonly enum?: E;
}

/** A fact item's value, unit and state vocabulary, checked against the feature's closed sets; undefined when malformed. */
export function readFact<U extends string, E extends string>(
  fields: EvidenceItem["fields"] | undefined,
  units: readonly U[],
  enums: Readonly<Record<E, readonly string[]>>,
): Tier0Fact<U, E> | undefined {
  if (fields === undefined) return undefined;
  const unit = fields["unit"];
  const value = fields["value"];
  if (typeof unit !== "string" || !(units as readonly string[]).includes(unit)) return undefined;
  if (value !== null && typeof value !== "string" && typeof value !== "number") return undefined;
  const e = fields["enum"];
  return { value, unit: unit as U, ...(typeof e === "string" && e in enums ? { enum: e as E } : {}) };
}

/** The three uses of a pack's facts, for its units and state vocabularies: as an item, looked up by ref (the FIRST item of a ref wins), as a label. */
export function tier0Facts<U extends string, E extends string>(units: readonly U[], enums: Readonly<Record<E, readonly string[]>>) {
  return {
    itemOf: (ref: string, { value, unit, enum: vocabulary }: Tier0Fact<U, E>): EvidenceItem => ({ ref, fields: { value, unit, enum: vocabulary ?? null } }),
    indexOf(pack: EvidencePack): (ref: string) => Tier0Fact<U, E> | undefined {
      const fieldsAt = firstFieldsByRef(pack);
      return (ref) => readFact(fieldsAt(ref), units, enums);
    },
    labelOf: (e: E, value: unknown): string => stateLabelIn(enums, e, value),
  };
}

/** The display label of a state value: `<enum>.<value>`, or `unknown_state` for a value the enum does not hold. */
export function stateLabelIn<E extends string>(enums: Readonly<Record<E, readonly string[]>>, e: E, value: unknown): string {
  return typeof value === "string" && enums[e].includes(value) ? `${e}.${value}` : "unknown_state";
}

// ---------------------------------------------------------------------------
// RT-1696: the pack parts that Manager Catalog (`mcx-pack/1`) and Manager Shift (`msh-pack/1`) share.
// ---------------------------------------------------------------------------

export const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The closed lists every pack.meta states: notices, declines, gaps and the reads behind the answer. */
export interface Tier0MetaLists<N extends string, D extends string, G extends string, S extends string> {
  readonly notices: readonly N[];
  readonly declined: readonly D[];
  readonly gaps: readonly G[];
  /** The reads behind the answer, in read order. */
  readonly sources: readonly S[];
}

/** The lists as pack.meta fields (one comma-joined field each). */
export function metaListFields(lists: Tier0MetaLists<string, string, string, string>): Record<string, string> {
  return { notices: csv(lists.notices), declined: csv(lists.declined), gaps: csv(lists.gaps), sources: csv(lists.sources) };
}

/** The lists read back from pack.meta, each value checked against its closed vocabulary. */
export function parseMetaLists<N extends string, D extends string, G extends string, S extends string>(
  fields: Readonly<Record<string, EvidenceFieldValue>>,
  vocab: { readonly notices: readonly N[]; readonly declines: readonly D[]; readonly gaps: readonly G[]; readonly sources: readonly S[] },
): Tier0MetaLists<N, D, G, S> {
  return {
    notices: manyOf(vocab.notices, fields["notices"], "notice"),
    declined: manyOf(vocab.declines, fields["declined"], "decline"),
    gaps: manyOf(vocab.gaps, fields["gaps"], "gap"),
    sources: manyOf(vocab.sources, fields["sources"], "source"),
  };
}

/** One read behind an answer (`src.<ns>`): its own asOf, when it was read and how complete it was. */
export interface Tier0SourceRead<N extends string> {
  readonly ns: N;
  /** The source's own asOf rule; null when it has none. */
  readonly asOf: string | null;
  readonly readAt: string;
  /** Every row of the read was seen (nothing truncated, no capped walk). */
  readonly complete: boolean;
  readonly pagesRead: number;
  /** The rows the read(s) returned; null for a single-object read. */
  readonly rowsReturned: number | null;
}

/** The read's fields of a `src.<ns>` item (the feature adds its operation and contract version). */
export function sourceReadFields(read: Tier0SourceRead<string>): Record<string, EvidenceFieldValue> {
  return { asOf: read.asOf, readAt: read.readAt, complete: read.complete, pagesRead: read.pagesRead, rowsReturned: read.rowsReturned };
}

/** The `src.<ns>` item `ref` of the pack, read back. */
export function parseSourceRead<N extends string>(pack: EvidencePack, ns: N, ref: string): Tier0SourceRead<N> {
  const fields = pack.items.find((item) => item.ref === ref)?.fields;
  if (fields === undefined) throw new Error(`pack has no ${ref}`);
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

/** A pack's items in order: pack.meta, the source reads, then the facts. */
export function packItems<F>(meta: EvidenceItem, sources: readonly EvidenceItem[], facts: ReadonlyMap<string, F>, itemOf: (ref: string, fact: F) => EvidenceItem): EvidenceItem[] {
  return [meta, ...sources, ...[...facts.entries()].map(([ref, fact]) => itemOf(ref, fact))];
}

/** The lists of an evidence build as pack.meta states them: each value once, the sources in read order. */
export function builtLists<N extends string, D extends string, G extends string, S extends string>(built: {
  readonly notices: readonly N[];
  readonly declined: readonly D[];
  readonly gaps: readonly G[];
  readonly sources: readonly { readonly ns: S }[];
}): Tier0MetaLists<N, D, G, S> {
  return { notices: [...new Set(built.notices)], declined: [...new Set(built.declined)], gaps: [...new Set(built.gaps)], sources: built.sources.map((s) => s.ns) };
}
