/**
 * RT-1667 — the `pack.meta` codec helpers that the Manager Sales (`msx-pack/1`) and Manager Ops
 * (`mox-pack/1`) packs share: a list is one comma-joined field (the `EvidencePack` port holds scalars
 * only), and every enum value read back is checked against its closed vocabulary. Pure.
 */
import type { EvidenceFieldValue, EvidencePack } from "../ports/model-provider.port";

export const META_REF = "pack.meta";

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
