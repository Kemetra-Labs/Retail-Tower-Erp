/**
 * RT-1696 — the ref grammar of `msh-pack/1` (amendment §5) and the source-read vocabulary shared
 * by the evidence builder and the renderer.
 *
 *   ref      = <ns>:<scopeRef>:<fieldPath>        (fieldPath may hold further `:` keys)
 *   ns       = shc (closes list) | shd (one close) | oss (open-shifts summary) | osl (one store's open shifts)
 *   scopeRef = tenant | <storeRef>                 (never a colon)
 *
 *   shc:<store>:<shift>:variance           shc:<store>:window:localDate
 *   shd:<store>:<shift>:movement:0:amount  oss:tenant:openShiftCount
 *   oss:<store>:staleShiftCount            osl:<store>:<shift>:ageMinutes
 *
 * A cited ref is always a pack item, so the citation's operation and field path come from the ref alone.
 */
import type { MshCompleteness, MshOperationId } from "./msh.constants";

export const MSH_NAMESPACES = ["shc", "shd", "oss", "osl"] as const;
export type MshNs = (typeof MSH_NAMESPACES)[number];

export const NS_OPERATION: Readonly<Record<MshNs, MshOperationId>> = {
  shc: "consoleListShiftCloses",
  shd: "consoleGetShiftClose",
  oss: "consoleGetOpenShiftsSummary",
  osl: "consoleListOpenShifts",
};

/** The `info.version` of each read's contract at the time of `msh-pack/1`. */
export const NS_CONTRACT_VERSION: Readonly<Record<MshNs, string>> = {
  shc: "1.3.0-draft",
  shd: "1.3.0-draft",
  oss: "1.3.0-draft",
  osl: "1.3.0-draft",
};

/** Closes are only those the server received; open shifts are the server's view of the tills. */
export const NS_COMPLETENESS: Readonly<Record<MshNs, MshCompleteness>> = {
  shc: "received_only",
  shd: "received_only",
  oss: "server_view",
  osl: "server_view",
};

export const TENANT = "tenant";
export const SRC_REF = (ns: MshNs): string => `src.${ns}`;

export function refOf(ns: MshNs, scopeRef: string, fieldPath: string): string {
  return `${ns}:${scopeRef}:${fieldPath}`;
}

function partsOf(ref: string): { readonly ns: MshNs; readonly fieldPath: string } {
  const [ns, scopeRef, ...rest] = ref.split(":");
  if (ns === undefined || !(MSH_NAMESPACES as readonly string[]).includes(ns) || scopeRef === undefined || scopeRef.length === 0 || rest.length === 0) {
    throw new Error("a cited ref is not in the msh ref grammar");
  }
  return { ns: ns as MshNs, fieldPath: rest.join(":") };
}

/** The operation a cited fact ref comes from. */
export const operationOfRef = (ref: string): MshOperationId => NS_OPERATION[partsOf(ref).ns];

/** The path of a cited field in its operation's response. */
export const fieldPathOfRef = (ref: string): string => partsOf(ref).fieldPath;
