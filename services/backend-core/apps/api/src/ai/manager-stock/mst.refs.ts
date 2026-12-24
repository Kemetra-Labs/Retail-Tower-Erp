/**
 * RTV-64 — the ref grammar of `mst-pack/1` and the source-read vocabulary shared by the evidence builder
 * and the renderer.
 *
 *   ref      = <ns>:<scopeRef>:<fieldPath>        (fieldPath may hold further `:` keys)
 *   ns       = rex (one product's explanation) | rsl (reorder suggestions) | lsl (low stock)
 *   scopeRef = tenant | <storeRef>                 (never a colon)
 *
 *   rex:<store>:<product>:daysOfCover       rex:<store>:<product>:causes:0:code
 *   rsl:<store>:<product>:suggestedQuantity rsl:tenant:targetCoverDays
 *   lsl:<store>:<product>:reorderLevel      lsl:tenant:belowReorderCount
 *
 * A cited ref is always a pack item, so the citation's operation and field path come from the ref alone.
 */
import type { MstOperationId } from "./mst.constants";

export const MST_NAMESPACES = ["rex", "rsl", "lsl"] as const;
export type MstNs = (typeof MST_NAMESPACES)[number];

export const NS_OPERATION: Readonly<Record<MstNs, MstOperationId>> = {
  rex: "consoleGetReorderExplanation",
  rsl: "consoleListReorderSuggestions",
  lsl: "consoleListLowStock",
};

/** The `info.version` of each read's contract at the time of `mst-pack/1`. */
export const NS_CONTRACT_VERSION: Readonly<Record<MstNs, string>> = {
  rex: "1.3.0-draft",
  rsl: "1.3.0-draft",
  lsl: "1.1.0-draft",
};

/** The scope of a list's own figures (its counts, its asOf), whatever stores it covers. */
export const TENANT = "tenant";
export const SRC_REF = (ns: MstNs): string => `src.${ns}`;

export function refOf(ns: MstNs, scopeRef: string, fieldPath: string): string {
  return `${ns}:${scopeRef}:${fieldPath}`;
}

function partsOf(ref: string): { readonly ns: MstNs; readonly fieldPath: string } {
  const [ns, scopeRef, ...rest] = ref.split(":");
  if (ns === undefined || !(MST_NAMESPACES as readonly string[]).includes(ns) || scopeRef === undefined || scopeRef.length === 0 || rest.length === 0) {
    throw new Error("a cited ref is not in the mst ref grammar");
  }
  return { ns: ns as MstNs, fieldPath: rest.join(":") };
}

/** The operation a cited fact ref comes from. */
export const operationOfRef = (ref: string): MstOperationId => NS_OPERATION[partsOf(ref).ns];

/** The path of a cited field in its operation's response. */
export const fieldPathOfRef = (ref: string): string => partsOf(ref).fieldPath;
