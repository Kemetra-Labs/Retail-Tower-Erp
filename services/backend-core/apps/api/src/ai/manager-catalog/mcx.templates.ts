/**
 * RT-1689 — the template catalogue `mcx-templates/1` (C-01 .. C-09), run over the pack alone.
 *
 * A template SELECTS, ORDERS and FORMATS pack facts into blocks; it never adds, subtracts or counts:
 * every number is a pack fact (a returned count, or an N-2 count the pack builder made, rendered with
 * `derivation: count_of_records`). A state cell carries the label of its enum value, or
 * `unknown_state`; an untrusted text cell (an identifier value, an import name cell) is marked
 * `untrusted`, so the client fences and `<bdi>`-isolates it. Column and statement keys are the client's
 * copy keys (no server copy). A keyed table has one column per key it counts by
 * (`<metric>.<key>`, e.g. `issues.duplicate_in_file`) and one row of counts.
 */
import type { EvidencePack } from "../ports/model-provider.port";
import { cellOfFact, type Tier0Block } from "../tier0/answer";
import type { McxTemplateId } from "./mcx.constants";
import { factIndexOf, stateLabel, type PackMeta } from "./mcx.pack";
import { refOf, TENANT, type McxNs } from "./mcx.refs";

interface Cell {
  readonly ref: string;
  readonly value: string | number | null;
  readonly label?: string;
  readonly untrusted?: true;
  readonly derivation?: "count_of_records";
}

type Block = Tier0Block<Cell>;

class Facts {
  private readonly factAt;

  constructor(private readonly pack: EvidencePack) {
    this.factAt = factIndexOf(pack);
  }

  has(ref: string): boolean {
    return this.factAt(ref) !== undefined;
  }

  cell(ref: string): Cell {
    const fact = this.factAt(ref);
    if (fact === undefined) throw new Error(`pack has no fact ${ref}`);
    return {
      ...cellOfFact(ref, fact, stateLabel, "text"),
      ...(fact.derived === true ? { derivation: "count_of_records" as const } : {}),
    };
  }

  /** The distinct captures of `pattern` (group 1) over the pack's refs, in pack order. */
  keys(pattern: RegExp): string[] {
    return [...new Set(this.pack.items.map((item) => pattern.exec(item.ref)?.[1]).filter((k): k is string => k !== undefined))];
  }
}

const esc = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const table = (columns: readonly string[], rows: readonly (readonly Cell[])[]): Block => ({ type: "table", columns, rows });
const statement = (key: string, slots: Readonly<Record<string, Cell>> = {}): Block => ({
  type: "statement",
  key,
  slots: Object.fromEntries(Object.entries(slots).map(([name, c]) => [name, { ref: c.ref }])),
});

/** A one-row table with a column per key of `<ns>:<scope>:<metric><sep><key>` facts; null when none. */
function keyedTable(f: Facts, ns: McxNs, scope: string, metric: string, column: string, sep = ":"): Block | null {
  const prefix = `${ns}:${scope}:${metric}${sep}`;
  const keys = f.keys(new RegExp(`^${esc(prefix)}([^:]+)$`));
  return keys.length === 0 ? null : table(keys.map((k) => `${column}.${k}`), [keys.map((k) => f.cell(`${prefix}${k}`))]);
}

const present = (blocks: readonly (Block | null)[]): Block[] => blocks.filter((b): b is Block => b !== null);

/** "At least N rows shown": the rows a partial read returned (never a total). */
const rowsShown = (f: Facts, ns: McxNs, scope: string): Block => statement("mcx.rows_shown", { rows_returned: f.cell(refOf(ns, scope, "rowsReturned")) });

function batchOf(meta: PackMeta): string {
  if (meta.batchRef === null) throw new Error("an import template has no batchRef in pack.meta");
  return meta.batchRef;
}

/** C-01 import_status: the batch as returned, and its counts by row status. */
function c01(meta: PackMeta, f: Facts): Block[] {
  const at = (path: string): Cell => f.cell(refOf("imp", batchOf(meta), path));
  return present([
    statement(at("publishable").value === "true" ? "mcx.c01.publishable" : "mcx.c01.not_publishable", { publishable: at("publishable") }),
    table(
      ["state", "mode", "version", "data_row_count", "updated_at", "expires_at", "published_at"],
      [[at("state"), at("mode"), at("version"), at("file.dataRowCount"), at("updatedAt"), at("expiresAt"), at("publishedAt")]],
    ),
    keyedTable(f, "imp", batchOf(meta), "counts", "counts", "."),
  ]);
}

const ROW_COLUMNS = [
  ["row_number", "rowNumber"],
  ["status", "status"],
  ["issue_code", "issue"],
  ["review_reason", "reviewReason"],
  ["product_name", "name"],
] as const;

/** C-02 import_issue_breakdown: issue codes and review reasons (N-2), the batch counts, the first rows. */
function c02(meta: PackMeta, f: Facts): Block[] {
  const batch = batchOf(meta);
  const byCode = keyedTable(f, "imr", batch, "issues.byCode", "issues");
  const rows = f.keys(new RegExp(`^imr:${esc(batch)}:row:(\\d+):rowNumber$`));
  return present([
    byCode ?? rowsShown(f, "imr", batch),
    keyedTable(f, "imr", batch, "reviewReason", "review_reason"),
    keyedTable(f, "imp", batch, "counts", "counts", "."),
    rows.length === 0 ? null : table(ROW_COLUMNS.map((c) => c[0]), rows.map((n) => ROW_COLUMNS.map(([, path]) => f.cell(refOf("imr", batch, `row:${n}:${path}`))))),
  ]);
}

/** The listed unknown items (`ui:<store>:item:<id>:...`), in pack order. */
function itemsTable(f: Facts): Block | null {
  const items = f.keys(/^ui:([^:]+:item:[^:]+):identifier_value$/);
  if (items.length === 0) return null;
  const at = (item: string, path: string): Cell => f.cell(`ui:${item}:${path}`);
  return table(
    ["store", "identifier_type", "identifier_value", "encountered_at"],
    items.map((item) => [at(item, "store_id"), at(item, "identifier_type"), at(item, "identifier_value"), at(item, "encountered_at")]),
  );
}

const truncated = (meta: PackMeta): boolean => meta.notices.includes("queue_truncated");

/** Per store, a count (N-2), or the rows shown when the page was truncated. */
function storeCounts(meta: PackMeta, f: Facts, metric: string, column: string): Block {
  if (truncated(meta)) return rowsShown(f, "ui", "scope");
  const stores = f.keys(new RegExp(`^ui:([^:]+):${esc(metric)}$`));
  return table(["store", column], stores.map((s) => [f.cell(refOf("ui", s, "store_id")), f.cell(refOf("ui", s, metric))]));
}

/** C-03 unknown_pending_overview / C-05 unknown_new_in_period. */
const c03 = (meta: PackMeta, f: Facts): Block[] => present([storeCounts(meta, f, "pending.rows", "pending_rows"), itemsTable(f)]);
const c05 = (meta: PackMeta, f: Facts): Block[] => present([storeCounts(meta, f, "pending.newInPeriod", "new_in_period"), itemsTable(f)]);

/** C-04 unknown_recurring: pending at several stores (store count N-2) and captured again after a dismissal. */
function c04(meta: PackMeta, f: Facts): Block[] {
  const multi = f.keys(new RegExp(`^ui:${TENANT}:identifier:([^:]+):storeCount$`));
  const at = (id: string, path: string): Cell => f.cell(refOf("ui", TENANT, `identifier:${id}:${path}`));
  const again = f.keys(/^ui:([^:]+:item:[^:]+):dismissed_item$/);
  const item = (key: string, path: string): Cell => f.cell(`ui:${key}:${path}`);
  const dismissedAt = (key: string): Cell => {
    const store = key.split(":")[0]!;
    return f.cell(refOf("uid", store, `item:${String(item(key, "dismissed_item").value)}:resolved_at`));
  };
  return present([
    multi.length === 0 ? null : table(["identifier_type", "identifier_value", "store_count"], multi.map((id) => [at(id, "identifier_type"), at(id, "identifier_value"), at(id, "storeCount")])),
    again.length === 0
      ? null
      : table(
          ["store", "identifier_type", "identifier_value", "dismissed_at", "encountered_at"],
          again.map((k) => [item(k, "store_id"), item(k, "identifier_type"), item(k, "identifier_value"), dismissedAt(k), item(k, "encountered_at")]),
        ),
    truncated(meta) ? rowsShown(f, "ui", "scope") : null,
    multi.length === 0 && again.length === 0 && !truncated(meta) ? statement("mcx.c04.none_found") : null,
  ]);
}

/** C-06 recon_backlog: the backlog by class (N-2), or the rows shown. */
const c06 = (f: Facts): Block[] => [keyedTable(f, "rb", TENANT, "class", "class") ?? rowsShown(f, "rb", TENANT)];

/** C-07 recon_run_findings: the run, its returned summary by class and its open results by class (N-2). */
function c07(f: Facts): Block[] {
  const run = f.keys(/^rrn:([^:]+):status$/)[0];
  if (run === undefined) return [statement("mcx.c07.no_run")];
  const at = (path: string): Cell => f.cell(refOf("rrn", run, path));
  return present([
    table(["status", "erpnext_view_status", "started_at", "finished_at"], [[at("status"), at("erpnextViewStatus"), at("startedAt"), at("finishedAt")]]),
    keyedTable(f, "rrn", run, "summary", "summary"),
    keyedTable(f, "rr", run, "open", "open"),
  ]);
}

/** C-08 freshness: what each source says about itself (the answer's `sources` carry asOf and completeness). */
function c08(meta: PackMeta, f: Facts): Block[] {
  const run = f.keys(/^rrn:([^:]+):status$/)[0];
  return present([
    meta.batchRef !== null && f.has(refOf("imp", meta.batchRef, "state"))
      ? table(["state", "updated_at"], [[f.cell(refOf("imp", meta.batchRef, "state")), f.cell(refOf("imp", meta.batchRef, "updatedAt"))]])
      : null,
    run === undefined ? null : table(["status", "finished_at"], [[f.cell(refOf("rrn", run, "status")), f.cell(refOf("rrn", run, "finishedAt"))]]),
    f.has(refOf("ui", "scope", "rowsReturned")) ? rowsShown(f, "ui", "scope") : null,
  ]);
}

/** The blocks of the template over the pack. A missing fact throws: nothing is ever invented. */
export function renderBlocks(meta: PackMeta, pack: EvidencePack): Block[] {
  const f = new Facts(pack);
  const byTemplate: Readonly<Record<McxTemplateId, () => Block[]>> = {
    "C-01": () => c01(meta, f),
    "C-02": () => c02(meta, f),
    "C-03": () => c03(meta, f),
    "C-04": () => c04(meta, f),
    "C-05": () => c05(meta, f),
    "C-06": () => c06(f),
    "C-07": () => c07(f),
    "C-08": () => c08(meta, f),
    "C-09": () => [statement("mcx.c09.where_to_fix")],
  };
  return byTemplate[meta.templateId]();
}
