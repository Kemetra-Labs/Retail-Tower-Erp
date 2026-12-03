/**
 * RT-1667 — the ref grammar of `mox-pack/1` and the source-read vocabulary shared by the evidence
 * builder and the renderer.
 *
 *   ref     = <ns>:<subject>:<fieldPath>
 *   ns      = so (sync-ops summary) | sss (sale sync status) | sat (sale audit timeline)
 *           | sq (quarantined sales) | sg (console sale) | spb (posting backlog)
 *           | cat (the read catalogue, OPS-06 only: what a read's completeness is, no read made)
 *   subject = scope | store:<storeRef> | sale:<saleRef> | q:<quarantineRef>
 *
 * A cited ref is always a pack item, so the citation's operation and field path come from the ref
 * alone (the drawer, X-4).
 */
import type { MoxCompleteness, MoxOperationId } from "./mox.constants";

export const MOX_NAMESPACES = ["so", "sss", "sat", "sq", "sg", "spb"] as const;
export type MoxNs = (typeof MOX_NAMESPACES)[number];

export const NS_OPERATION: Readonly<Record<MoxNs, MoxOperationId>> = {
  so: "consoleGetSyncOpsSummary",
  sss: "consoleGetSaleSyncStatus",
  sat: "consoleGetSaleAuditTimeline",
  sq: "consoleListQuarantinedSales",
  sg: "consoleGetSale",
  spb: "consoleListPostingBacklog",
};

export const NS_ROUTE: Readonly<Record<MoxNs, string>> = {
  so: "GET /api/v1/catalog/erpnext-sync-ops/summary",
  sss: "GET /api/v1/catalog/sale-sync-ops/sales/{saleRef}/status",
  sat: "GET /api/v1/catalog/sale-sync-ops/sales/{saleRef}/audit-timeline",
  sq: "GET /api/v1/catalog/sale-sync-ops/quarantined-sales",
  sg: "GET /api/v1/sales/{saleRef}",
  spb: "GET /api/v1/catalog/erpnext-sync-ops/posting-backlog",
};

/** The `info.version` of each read's contract at the time of `mox-pack/1`. */
export const NS_CONTRACT_VERSION: Readonly<Record<MoxNs, string>> = {
  so: "1.3.0-draft",
  sss: "1.3.0-draft",
  sat: "1.3.0-draft",
  sq: "1.3.0-draft",
  sg: "1.4.0-draft",
  spb: "1.3.0-draft",
};

/** Only the summary has its own `asOf`; a page read is complete only for its page. */
export const NS_COMPLETENESS: Readonly<Record<MoxNs, MoxCompleteness>> = {
  so: "snapshot_at_asof",
  sss: "read_time_only",
  sat: "read_time_only",
  sq: "page_only",
  sg: "read_time_only",
  spb: "page_only",
};

export const SRC_REF = (ns: MoxNs): string => `src.${ns}`;
export const META_REF = "pack.meta";
export const DIAGNOSIS_REF = "diagnosis";

export const SCOPE = "scope";
export const storeSubject = (storeRef: string): string => `store:${storeRef}`;
export const saleSubject = (saleRef: string): string => `sale:${saleRef}`;
export const quarantineSubject = (quarantineRef: string): string => `q:${quarantineRef}`;

export type RefNs = MoxNs | "cat";

export function refOf(ns: RefNs, subject: string, fieldPath: string): string {
  return `${ns}:${subject}:${fieldPath}`;
}

export interface ParsedRef {
  readonly ns: RefNs;
  readonly subject: string;
  readonly fieldPath: string;
}

export function parseRef(ref: string): ParsedRef | null {
  const parts = ref.split(":");
  const ns = parts[0] as RefNs | undefined;
  if (ns === undefined || !(ns === "cat" || (MOX_NAMESPACES as readonly string[]).includes(ns))) return null;
  const scoped = parts[1] === SCOPE;
  const subject = scoped ? SCOPE : `${parts[1] ?? ""}:${parts[2] ?? ""}`;
  const fieldPath = parts.slice(scoped ? 2 : 3).join(":");
  if (fieldPath.length === 0 || (!scoped && (parts[1] === undefined || parts[2] === undefined))) return null;
  return { ns, subject, fieldPath };
}

/** The operation a cited ref comes from: its namespace's, or, for `cat`, the operation it describes. */
export function operationOfRef(ref: string): MoxOperationId {
  const parsed = parseRef(ref);
  if (parsed === null) throw new Error("a cited ref is not in the mox ref grammar");
  if (parsed.ns !== "cat") return NS_OPERATION[parsed.ns];
  const op = parsed.fieldPath.split(".")[0] as MoxOperationId;
  return op;
}

/** The path of a cited field in its operation's response (`cat` refs: the catalogue entry). */
export function fieldPathOfRef(ref: string): string {
  const parsed = parseRef(ref);
  if (parsed === null) throw new Error("a cited ref is not in the mox ref grammar");
  return parsed.fieldPath;
}
