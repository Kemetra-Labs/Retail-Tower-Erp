/**
 * RTV-20 B3 — the manifest's ETag (`pricing/pos-pricing.yaml` "ETag rules"). Pure.
 *
 * `"<storeRevision or 0>.<epoch>.<l|p>.<policyRevisionId or ->.<storeId>"`. Opaque to the till.
 * It changes only with the four values the contract names; the Store id is constant for a Store and
 * keeps a tag another Store issued at the same tenant revision from ever answering `304`.
 */
import { TIME_BASIS_EPOCH } from "./projection";

export type ServedAuthority = "legacy" | "pricing";

export interface TagParts {
  readonly storeId: string;
  readonly storeRevision: number | null;
  readonly authority: ServedAuthority;
  readonly policyRevisionId: string | null;
}

/** The contract's `If-None-Match`: exactly one tag, optionally weak. `*` and a list are refused. */
export const IF_NONE_MATCH = /^(?:W\/)?("[\x21\x23-\x7E]{1,128}")$/;

export function manifestTag(p: TagParts): string {
  return `"${p.storeRevision ?? 0}.${TIME_BASIS_EPOCH}.${p.authority === "pricing" ? "p" : "l"}.${p.policyRevisionId ?? "-"}.${p.storeId}"`;
}

const TAG = /^"([1-9]\d{0,14})\.(\d{1,9})\.[lp]\.[0-9a-f-]{1,36}\.([0-9a-f-]{36})"$/;

/**
 * The revision a tag says is applied, or null when it names no pair of this Store. The caller still
 * checks that the Store had that revision: a tag is a claim by the till.
 */
export function appliedRevisionOf(tag: string | null, storeId: string): number | null {
  const m = tag === null ? null : TAG.exec(tag);
  if (m === null || Number(m[2]) !== TIME_BASIS_EPOCH || m[3] !== storeId) return null;
  return Number(m[1]);
}
