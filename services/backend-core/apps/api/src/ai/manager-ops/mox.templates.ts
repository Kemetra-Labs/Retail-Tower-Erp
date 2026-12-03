/**
 * RT-1667 — the template catalogue `mox-templates/1` (OPS-01 .. OPS-06), run over the pack alone.
 *
 * A template SELECTS, ORDERS and FORMATS pack facts into blocks; it never adds, subtracts, counts
 * rows, sums `headlineCount`s or computes an age (`oldestPendingAgeSeconds` is shown as returned).
 * Every cell is a pack fact with its ref; a state cell carries the label of its enum value, or
 * `unknown_state` for a value the enum does not hold; an identifier cell is marked `untrusted` (the
 * client fences it). Column and statement keys are the client's copy keys (O-7: no server copy).
 *
 * "Posted to ERPNext" (`mox.ops03.posted_to_erpnext`) is stated ONLY when `erpPosting.sale` is
 * `posted` AND `saleDocumentRef` is non-null, both cited. No key ever says "not posted".
 */
import type { EvidencePack } from "../ports/model-provider.port";
import type { MoxTemplateId } from "./mox.constants";
import { factOf, stateLabel, type Diagnosis, type PackMeta } from "./mox.pack";
import { SCOPE, refOf, saleSubject, storeSubject, type RefNs } from "./mox.refs";

export interface Cell {
  readonly ref: string;
  readonly value: string | number | null;
  readonly label?: string;
  readonly untrusted?: true;
  readonly currency?: string;
}

export type Block =
  | { readonly type: "statement"; readonly key: string; readonly slots: Readonly<Record<string, { readonly ref: string }>> }
  | { readonly type: "table"; readonly columns: readonly string[]; readonly rows: readonly (readonly Cell[])[] };

interface Reader {
  has(ref: string): boolean;
  cell(ref: string): Cell;
}

function readerOf(pack: EvidencePack): Reader {
  return {
    has: (ref) => factOf(pack, ref) !== undefined,
    cell(ref) {
      const fact = factOf(pack, ref);
      if (fact === undefined) throw new Error(`pack has no fact ${ref}`);
      return {
        ref,
        value: fact.value,
        ...(fact.unit === "state" && fact.enum !== undefined && fact.value !== null ? { label: stateLabel(fact.enum, fact.value) } : {}),
        ...(fact.unit === "id" ? { untrusted: true as const } : {}),
        ...(fact.unit === "money" && typeof fact.currency === "string" && /^[A-Z]{3}$/.test(fact.currency) ? { currency: fact.currency } : {}),
      };
    },
  };
}

const table = (columns: readonly string[], rows: readonly (readonly Cell[])[]): Block => ({ type: "table", columns, rows });
const slotsOf = (named: Readonly<Record<string, Cell | undefined>>): Record<string, { ref: string }> =>
  Object.fromEntries(Object.entries(named).filter((e): e is [string, Cell] => e[1] !== undefined).map(([k, c]) => [k, { ref: c.ref }]));

/** The indices `0..` of a repeated path that the pack holds (a skipped index, the tenant-level row, is skipped). */
function indices(r: Reader, at: (i: number) => string, max = 64): number[] {
  const found: number[] = [];
  for (let i = 0; i < max; i += 1) if (r.has(at(i))) found.push(i);
  return found;
}

const subjectOf = (meta: PackMeta): string => (meta.scopeMode === "store" ? storeSubject(meta.storeIds[0]!) : SCOPE);

/** OPS-01 sync_attention: each domain's status and headline count as returned; never summed. */
function ops01(meta: PackMeta, r: Reader): Block[] {
  const so = (path: string): string => refOf("so", subjectOf(meta), path);
  const domains = indices(r, (i) => so(`domains[${i}].domain`));
  const blocks: Block[] = [
    table(["domain", "status", "headline_count"], domains.map((i) => [r.cell(so(`domains[${i}].domain`)), r.cell(so(`domains[${i}].status`)), r.cell(so(`domains[${i}].headlineCount`))])),
  ];
  const runs = domains.filter((i) => r.has(so(`domains[${i}].latestRun.status`)));
  if (runs.length > 0) {
    blocks.push(table(["domain", "latest_run_status", "latest_run_at"], runs.map((i) => [r.cell(so(`domains[${i}].domain`)), r.cell(so(`domains[${i}].latestRun.status`)), r.cell(so(`domains[${i}].latestRun.at`))])));
  }
  const instances = domains.filter((i) => r.has(so(`domains[${i}].instances.total`)));
  if (instances.length > 0) {
    blocks.push(
      table(
        ["domain", "instances_total", "instances_stale", "instances_never_seen"],
        instances.map((i) => [r.cell(so(`domains[${i}].domain`)), r.cell(so(`domains[${i}].instances.total`)), r.cell(so(`domains[${i}].instances.stale`)), r.cell(so(`domains[${i}].instances.neverSeen`))]),
      ),
    );
  }
  return blocks;
}

/** OPS-02 posting_freshness: facts only, no "current" or "behind" verdict. */
function ops02(meta: PackMeta, r: Reader): Block[] {
  const so = (path: string): Cell => r.cell(refOf("so", subjectOf(meta), `postingFreshness.${path}`));
  return [
    table(
      ["last_posted_state", "last_posted_at", "pending_count", "oldest_pending_at", "oldest_pending_age_seconds"],
      [[so("lastPosted.state"), so("lastPosted.at"), so("pendingCount"), so("oldestPendingAt"), so("oldestPendingAgeSeconds")]],
    ),
  ];
}

function saleRefOf(meta: PackMeta): string {
  if (meta.saleRef === null) throw new Error("a sale template has no saleRef in pack.meta");
  return meta.saleRef;
}

/** OPS-03 sale_not_in_erp: the facts behind the diagnosis, and one statement for the first failing boundary. */
function ops03(meta: PackMeta, r: Reader, diagnosis: Diagnosis | null): Block[] {
  if (diagnosis === null) throw new Error("OPS-03 needs a diagnosis in the pack");
  const subject = saleSubject(saleRefOf(meta));
  const at = (ns: RefNs, path: string): string => refOf(ns, subject, path);
  const maybe = (ns: RefNs, path: string): Cell | undefined => (r.has(at(ns, path)) ? r.cell(at(ns, path)) : undefined);

  const sync = r.cell(at("sss", "syncStatus"));
  const sale = r.cell(at("sg", "erpPosting.sale"));
  const docRef = maybe("sg", "erpPosting.saleDocumentRef");
  const proofRef = docRef !== undefined && docRef.value !== null ? docRef : undefined;
  const reversal = maybe("sg", "erpPosting.reversal");
  const reason = maybe("sss", "deadLetter.reasonCode");
  const rejection = maybe("spb", "items[].rejectionClass");

  const facts: [string, Cell][] = [["sync_status", sync], ["erp_sale_state", sale]];
  if (proofRef !== undefined) facts.push(["erp_sale_document_ref", proofRef]);
  if (reversal !== undefined) facts.push(["erp_reversal_state", reversal]);
  const blocks: Block[] = [];

  const posted = sale.value === "posted" && proofRef !== undefined;
  switch (diagnosis.firstFailingBoundary) {
    case "bc_sale_processing":
      blocks.push({ type: "statement", key: "mox.ops03.bc_sale_processing", slots: slotsOf({ sync_status: sync, reason_code: reason }) });
      break;
    case "erp_sale_posting":
      blocks.push({ type: "statement", key: "mox.ops03.erp_sale_posting", slots: slotsOf({ erp_sale_state: sale, rejection_class: rejection }) });
      break;
    case "erp_reversal_posting":
      blocks.push({ type: "statement", key: "mox.ops03.erp_reversal_posting", slots: slotsOf({ erp_reversal_state: reversal }) });
      break;
    case "none_failed":
      blocks.push(
        posted
          ? { type: "statement", key: "mox.ops03.posted_to_erpnext", slots: slotsOf({ erp_sale_state: sale, erp_sale_document_ref: proofRef }) }
          : { type: "statement", key: "mox.ops03.posting_pending", slots: slotsOf({ erp_sale_state: sale }) },
      );
      break;
    default:
      blocks.push({ type: "statement", key: "mox.ops03.undetermined", slots: slotsOf({ sync_status: sync, erp_sale_state: sale }) });
  }
  blocks.push(table(facts.map((f) => f[0]), [facts.map((f) => f[1])]));
  if (reason !== undefined) {
    blocks.push(table(["reason_code", "retry_count", "quarantined_at"], [[reason, r.cell(at("sss", "deadLetter.retryCount")), r.cell(at("sss", "deadLetter.quarantinedAt"))]]));
  }
  if (rejection !== undefined) {
    blocks.push(table(["rejection_class", "dead_lettered_at"], [[rejection, r.cell(at("spb", "items[].deadLetteredAt"))]]));
  }
  return blocks;
}

/** OPS-04 sale_timeline: the sync status and the timeline entries as read (no ERP events: a gap). */
function ops04(meta: PackMeta, r: Reader): Block[] {
  const subject = saleSubject(saleRefOf(meta));
  const sat = (path: string): string => refOf("sat", subject, path);
  const entries = indices(r, (i) => sat(`entries[${i}].at`), 256);
  return [
    table(["sync_status"], [[r.cell(refOf("sss", subject, "syncStatus"))]]),
    table(["at", "event"], entries.map((i) => [r.cell(sat(`entries[${i}].at`)), r.cell(sat(`entries[${i}].event`))])),
  ];
}

const QUARANTINE_COLUMNS: readonly (readonly [string, string])[] = [
  ["received_at", "receivedAt"],
  ["reason_kind", "reasonKind"],
  ["till_error_code", "tillErrorCode"],
  ["state", "state"],
  ["repair_count", "repairCount"],
  ["occurred_at", "summary.occurredAt"],
  ["pos_total", "summary.posTotal"],
  ["line_count", "summary.lineCount"],
  ["external_id", "externalId"],
];

/** OPS-05 quarantine_open: the first page's rows as returned; never a count of rows. */
function ops05(pack: EvidencePack, r: Reader): Block[] {
  const subjects = [...new Set(pack.items.map((item) => /^sq:(q:[^:]+):/.exec(item.ref)?.[1]).filter((s): s is string => s !== undefined))];
  if (subjects.length === 0) return [{ type: "statement", key: "mox.ops05.none_on_first_page", slots: {} }];
  return [table(QUARANTINE_COLUMNS.map((c) => c[0]), subjects.map((s) => QUARANTINE_COLUMNS.map(([, path]) => r.cell(refOf("sq", s, path)))))];
}

/** OPS-06 why_unknown: each read's completeness and whether it carries its own instant (no read made). */
function ops06(pack: EvidencePack, r: Reader): Block[] {
  const ops = [...new Set(pack.items.map((item) => /^cat:scope:([A-Za-z]+)\.completeness$/.exec(item.ref)?.[1]).filter((s): s is string => s !== undefined))];
  return [table(["completeness", "as_of_kind"], ops.map((op) => [r.cell(refOf("cat", SCOPE, `${op}.completeness`)), r.cell(refOf("cat", SCOPE, `${op}.asOf`))]))];
}

/** The blocks of the template over the pack. A missing fact throws: nothing is ever invented. */
export function renderBlocks(templateId: MoxTemplateId, meta: PackMeta, pack: EvidencePack, diagnosis: Diagnosis | null): Block[] {
  const r = readerOf(pack);
  switch (templateId) {
    case "OPS-01":
      return ops01(meta, r);
    case "OPS-02":
      return ops02(meta, r);
    case "OPS-03":
      return ops03(meta, r, diagnosis);
    case "OPS-04":
      return ops04(meta, r);
    case "OPS-05":
      return ops05(pack, r);
    case "OPS-06":
      return ops06(pack, r);
  }
}
