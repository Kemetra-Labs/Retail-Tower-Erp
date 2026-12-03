/**
 * RT-1689 — the ref grammar of `mcx-pack/1` (amendment §3.2) and the source-read vocabulary shared
 * by the evidence builder and the renderer.
 *
 *   ref      = <ns>:<scopeRef>:<fieldPath>        (fieldPath may hold further `:` keys)
 *   ns       = imp (import batch) | imr (import rows) | ui (pending unknown items)
 *            | uid (dismissed unknown items, C-04) | rb (reconciliation backlog)
 *            | rrn (reconciliation runs list) | rr (one run's results)
 *   scopeRef = tenant | <storeRef> | <batchRef> | <runRef>       (never a colon)
 *   link     = link:<screen>:<param>                (a Console screen, never an API action)
 *
 *   imp:<batchRef>:counts.error           imr:<batchRef>:issues.byCode:duplicate_in_file
 *   ui:<storeRef>:pending.rows            ui:tenant:identifier:<itemRef>:storeCount
 *   ui:<storeRef>:item:<itemRef>:encountered_at   rb:tenant:class:unmapped_dp2_product
 *   rr:<runRef>:summary:attribute_drift
 *
 * A cited ref is always a pack item, so the citation's operation and field path come from the ref alone.
 */
import type { McxLinkScreen, McxOperationId } from "./mcx.constants";

export const MCX_NAMESPACES = ["imp", "imr", "ui", "uid", "rb", "rrn", "rr"] as const;
export type McxNs = (typeof MCX_NAMESPACES)[number];

export const NS_OPERATION: Readonly<Record<McxNs, McxOperationId>> = {
  imp: "consoleGetCatalogImport",
  imr: "consoleListCatalogImportRows",
  ui: "tenantAdminListUnknownItems",
  uid: "tenantAdminListUnknownItems",
  rb: "listProductReconciliationBacklog",
  rrn: "listProductReconciliationRuns",
  rr: "getProductReconciliationRunResults",
};

/** The `info.version` of each read's contract at the time of `mcx-pack/1`. */
export const NS_CONTRACT_VERSION: Readonly<Record<McxNs, string>> = {
  imp: "1.0.7-draft",
  imr: "1.0.7-draft",
  ui: "1.3.0-draft",
  uid: "1.3.0-draft",
  rb: "1.2.0-draft",
  rrn: "1.2.0-draft",
  rr: "1.2.0-draft",
};

export const TENANT = "tenant";
export const SRC_REF = (ns: McxNs): string => `src.${ns}`;

export function refOf(ns: McxNs, scopeRef: string, fieldPath: string): string {
  return `${ns}:${scopeRef}:${fieldPath}`;
}

export const linkRef = (screen: McxLinkScreen, param: string): string => `link:${screen}:${param}`;

function partsOf(ref: string): { readonly ns: McxNs; readonly fieldPath: string } {
  const [ns, scopeRef, ...rest] = ref.split(":");
  if (ns === undefined || !(MCX_NAMESPACES as readonly string[]).includes(ns) || scopeRef === undefined || scopeRef.length === 0 || rest.length === 0) {
    throw new Error("a cited ref is not in the mcx ref grammar");
  }
  return { ns: ns as McxNs, fieldPath: rest.join(":") };
}

/** The operation a cited fact ref comes from. */
export const operationOfRef = (ref: string): McxOperationId => NS_OPERATION[partsOf(ref).ns];

/** The path of a cited field in its operation's response (or its derived metric). */
export const fieldPathOfRef = (ref: string): string => partsOf(ref).fieldPath;
