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

/** The display label of a state value: `<enum>.<value>`, or `unknown_state` for a value the enum does not hold. */
export function stateLabelIn<E extends string>(enums: Readonly<Record<E, readonly string[]>>, e: E, value: unknown): string {
  return typeof value === "string" && enums[e].includes(value) ? `${e}.${value}` : "unknown_state";
}
