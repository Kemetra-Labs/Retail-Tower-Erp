/**
 * RT-1817 — the shared provider-bound evidence guard (extracted from the RT-848 S8 characterization).
 *
 * Each provider-bound feature states the field paths its evidence may carry as an explicit
 * allowlist, and asserts the paths of the `EvidencePack` (or of the captured `ModelRequest`) against
 * it, with forbidden-field canaries planted upstream. Nothing here builds a pack or calls a
 * provider: it only (a) normalizes refs into stable path classes, (b) lists the paths outside an
 * allowlist and the allowlist entries never observed (the allowlist must stay tight), and (c) plants
 * and finds canaries. A `.ts` (not `.spec.ts`) file, so Jest does not collect it.
 */
import type { EvidencePack, ModelRequest } from "../../../src/ai/ports/model-provider.port";

/** Maps one item ref to its path class (ids, dates and array indices become placeholders). */
export type RefNormalizer = (ref: string) => string;

const POINTER_REF = /^ev:([A-Za-z]+)(?:\/[^#]*)?#(\/.*)$/;

/**
 * The RT-848 normalizer of `ev:<source>[/<id>]#<json-pointer>` refs:
 * `ev:consoleGetSale/<saleRef>#/returns/0/returnRef` → `consoleGetSale:/returns/*\/returnRef`.
 * Array indices become `*`, so one path stands for every row. An unparseable ref is returned
 * verbatim with a `?` prefix so it can never match an allowlist.
 */
export function normalizePointerRef(ref: string): string {
  const match = POINTER_REF.exec(ref);
  if (match === null) return `?${ref}`;
  const [, source, pointer] = match as unknown as [string, string, string];
  return `${source}:${pointer.replace(/\/\d+(?=\/|$)/g, "/*")}`;
}

export interface PathOptions {
  /** Default: the ref as it is. */
  readonly normalizeRef?: RefNormalizer;
  /** Also emit `<ref>.<field>` for every field of every item (field-level allowlists). */
  readonly withFields?: boolean;
}

/** Every normalized path a pack carries: `<ref>` per item, and `<ref>.<field>` per field when asked. */
export function evidencePaths(pack: EvidencePack, options: PathOptions = {}): Set<string> {
  const normalize = options.normalizeRef ?? ((ref: string): string => ref);
  const paths = new Set<string>();
  for (const item of pack.items) {
    const ref = normalize(item.ref);
    paths.add(ref);
    if (options.withFields === true) for (const field of Object.keys(item.fields)) paths.add(`${ref}.${field}`);
  }
  return paths;
}

/** The paths outside the allowlist, sorted (an empty list is a pass). */
export function unapprovedPaths(paths: Iterable<string>, allowlist: ReadonlySet<string>): string[] {
  return [...new Set(paths)].filter((path) => !allowlist.has(path)).sort();
}

/** The allowlist entries no observation carried, sorted: a non-empty list means the allowlist is loose. */
export function unobservedPaths(observed: Iterable<string>, allowlist: ReadonlySet<string>): string[] {
  const seen = new Set(observed);
  return [...allowlist].filter((path) => !seen.has(path)).sort();
}

/** The top-level keys a `ModelRequest` may carry (RT-655 `buildRequest`), sorted. */
export const MODEL_REQUEST_KEYS: readonly string[] = [
  "correlationId", "evidencePack", "outputSchemaId", "promptTemplateId", "promptTemplateVersion", "route", "system",
];

/** A JSON rendering that also shows a `Set` (a route's capabilities) and a `Map`, so no field hides a canary. */
export function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v instanceof Set ? [...v] : v instanceof Map ? Object.fromEntries(v) : v));
}

/** The canaries that occur anywhere in `value`'s serialization. */
export function leakedCanaries(value: unknown, canaries: readonly string[]): string[] {
  const text = serialize(value);
  return canaries.filter((canary) => text.includes(canary));
}

/**
 * What a canary check scans: the request without its opaque `correlationId` trace field (pinned
 * separately) and without the evidence items in `excludedRefs` (the untrusted question, which may
 * legitimately carry user text).
 */
export function requestOutside(request: ModelRequest, excludedRefs: readonly string[]): Omit<ModelRequest, "correlationId"> {
  const { correlationId: _opaqueTrace, ...rest } = request;
  return { ...rest, evidencePack: { items: request.evidencePack.items.filter((item) => !excludedRefs.includes(item.ref)) } };
}

/**
 * A deep copy of `value` with `key: canary` added to EVERY plain object in it (arrays are walked):
 * a contract-invalid field under every object a read returns, so any whole-object forwarding
 * downstream carries it. Synthetic only; the input is not changed.
 */
export function withCanaryEverywhere<T>(value: T, key: string, canary: string): T {
  if (Array.isArray(value)) return value.map((item: unknown) => withCanaryEverywhere(item, key, canary)) as T;
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) copy[k] = withCanaryEverywhere(v, key, canary);
  copy[key] = canary;
  return copy as T;
}
