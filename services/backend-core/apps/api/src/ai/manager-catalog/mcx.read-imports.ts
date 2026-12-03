/**
 * RT-1689 — the catalog-import source of `mcx-pack/1` (C-01, C-02, C-08): `consoleGetCatalogImport`
 * and the `consoleListCatalogImportRows` walk, read in process for the session's tenant.
 *
 *   asOf (§3.1)  the batch's `updatedAt` (counts are written in the same UPDATE); the rows share it
 *                only while every rows page's `version` equals the batch's: a mismatch re-reads the
 *                batch and the walk once, then the build fails (`evidence_unavailable`).
 *   current      `validated` or `published`; any other state, or purged rows (the rows read's 409), is
 *                `import_not_current`; an absent batch is the non-disclosing 404.
 *   N-2          issue-code and review-reason counts only over a COMPLETE walk of the `error` and
 *                `needs_review` rows (at most 25 pages of 200 = the 5000-row batch limit).
 *
 * Never copied: a raw cell other than the product-name cell of a listed row, a candidate name, an
 * issue message, a file name, column headers or samples.
 */
import { CatalogImportService, ImportBatchNotFoundError, ImportBatchRefusedError, type CatalogImportBatchBody, type CatalogImportRowBody } from "../../catalog/catalog-quality-reads.module";
import { stripBidi } from "../manager-sales/msx.text";
import { linkFor } from "./mcx.access";
import { countBy, markPartial, putDerivedCount, putFact, putLink, type Built, type ReadCtx } from "./mcx.built";
import { MCX_IMPORT_ROWS_PAGE_SIZE, MCX_IMPORT_ROWS_WALK_CAP, MCX_LIST_ROWS } from "./mcx.constants";
import { refOf } from "./mcx.refs";

export type ImportReads = Pick<CatalogImportService, "get" | "listRows">;

const CURRENT_STATES: ReadonlySet<string> = new Set(["validated", "published"]);
const COUNT_STATUSES = ["ready_create", "ready_update", "unchanged", "needs_review", "error", "excluded"] as const;
const WALKED_STATUSES = ["error", "needs_review"] as const;
/** The issue severities a row of the walk is listed for (warnings and notices are not issues to fix). */
const FIX_SEVERITIES: ReadonlySet<string> = new Set(["error", "review"]);

/** A read error of the import source, as the outcome it decides (or rethrown). */
function importStop(rc: ReadCtx, err: unknown): never {
  if (err instanceof ImportBatchNotFoundError) rc.stop("not_found");
  if (err instanceof ImportBatchRefusedError && err.code === "import_batch_not_validated") rc.stop("import_not_current");
  throw err;
}

async function fetchBatch(reads: ImportReads, rc: ReadCtx, batchId: string): Promise<CatalogImportBatchBody> {
  try {
    return await reads.get(rc.tenantId, batchId);
  } catch (err) {
    return importStop(rc, err);
  }
}

/** The batch facts: state, version, mode, publishable, the returned counts and the instants. */
function recordBatch(built: Built, body: CatalogImportBatchBody, readAt: string): void {
  built.sources.push({ ns: "imp", asOf: body.updatedAt, readAt, complete: true, pagesRead: 1, rowsReturned: null });
  const at = (path: string): string => refOf("imp", body.batchId, path);
  putFact(built, at("state"), { value: body.state, unit: "state", enum: "import_state" });
  putFact(built, at("version"), { value: body.version, unit: "code" });
  putFact(built, at("mode"), { value: body.mode, unit: "state", enum: "import_mode" });
  putFact(built, at("publishable"), { value: String(body.publishable), unit: "state", enum: "flag" });
  putFact(built, at("file.dataRowCount"), { value: body.file.dataRowCount, unit: "count" });
  if (body.counts !== null) for (const status of COUNT_STATUSES) putFact(built, at(`counts.${status}`), { value: body.counts[status], unit: "count" });
  putFact(built, at("updatedAt"), { value: body.updatedAt, unit: "time" });
  putFact(built, at("expiresAt"), { value: body.expiresAt, unit: "time" });
  putFact(built, at("publishedAt"), { value: body.publishedAt, unit: "time" });
}

/** The fix links of a batch: its errors and its rows awaiting a decision, by the returned counts. */
function batchLinks(rc: ReadCtx, body: CatalogImportBatchBody): void {
  const ids = { batchId: body.batchId };
  if ((body.counts?.error ?? 0) > 0) putLink(rc.built, linkFor(rc.request.callerRole, "import_errors", ids));
  if ((body.counts?.needs_review ?? 0) > 0) putLink(rc.built, linkFor(rc.request.callerRole, "import_review", ids));
}

/** C-01 (current batches only) and C-08 (any state: the freshness of what the batch says). */
export async function readImportBatch(reads: ImportReads, rc: ReadCtx, requireCurrent: boolean): Promise<void> {
  const body = await fetchBatch(reads, rc, rc.request.batchId!);
  const readAt = rc.now();
  if (requireCurrent && !CURRENT_STATES.has(body.state)) rc.stop("import_not_current");
  recordBatch(rc.built, body, readAt);
  if (requireCurrent) batchLinks(rc, body);
}

interface Walk {
  readonly rows: CatalogImportRowBody[];
  readonly pages: number;
  readonly complete: boolean;
}

/** The `error` then `needs_review` rows, or null when a page's version is not the batch's. */
async function walkRows(reads: ImportReads, rc: ReadCtx, batch: CatalogImportBatchBody): Promise<Walk | null> {
  const rows: CatalogImportRowBody[] = [];
  let pages = 0;
  let complete = true;
  for (const status of WALKED_STATUSES) {
    let cursor: string | null = null;
    for (let page = 1; ; page += 1) {
      let body;
      try {
        body = await reads.listRows(rc.tenantId, batch.batchId, { status, limit: MCX_IMPORT_ROWS_PAGE_SIZE, ...(cursor === null ? {} : { cursor }) });
      } catch (err) {
        return importStop(rc, err);
      }
      pages += 1;
      if (body.version !== batch.version) return null;
      rows.push(...body.items);
      cursor = body.nextCursor;
      if (cursor === null) break;
      if (page === MCX_IMPORT_ROWS_WALK_CAP) {
        complete = false;
        break;
      }
    }
  }
  return { rows, pages, complete };
}

const fixIssues = (row: CatalogImportRowBody) => row.issues.filter((issue) => FIX_SEVERITIES.has(issue.severity));

/** C-02: the batch, then the walk (re-read once on a version move), the N-2 counts and the listed rows. */
export async function readImportIssues(reads: ImportReads, rc: ReadCtx): Promise<void> {
  const batchId = rc.request.batchId!;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const batch = await fetchBatch(reads, rc, batchId);
    const readAt = rc.now();
    if (!CURRENT_STATES.has(batch.state)) rc.stop("import_not_current");
    const walk = await walkRows(reads, rc, batch);
    if (walk === null) continue;
    recordBatch(rc.built, batch, readAt);
    batchLinks(rc, batch);
    recordWalk(rc.built, batch, walk, rc.now());
    return;
  }
  throw new Error("the import batch version moved twice during the rows walk");
}

function recordWalk(built: Built, batch: CatalogImportBatchBody, walk: Walk, readAt: string): void {
  built.sources.push({ ns: "imr", asOf: batch.updatedAt, readAt, complete: walk.complete, pagesRead: walk.pages, rowsReturned: walk.rows.length });
  built.gaps.push("CG-5");
  const at = (path: string): string => refOf("imr", batch.batchId, path);
  putFact(built, at("rowsReturned"), { value: walk.rows.length, unit: "count" });
  if (walk.complete) {
    const issues = walk.rows.flatMap(fixIssues);
    for (const [code, count] of countBy(issues, (issue) => issue.code)) putDerivedCount(built, at(`issues.byCode:${code}`), count);
    for (const [reason, count] of countBy(walk.rows, (row) => row.reviewReason)) putDerivedCount(built, at(`reviewReason:${reason}`), count);
  } else {
    markPartial(built);
  }
  const nameColumn = batch.mapping?.find((m) => m.target === "name")?.columnNumber ?? null;
  for (const row of walk.rows.slice(0, MCX_LIST_ROWS)) {
    const cell = nameColumn === null ? null : (row.cells[nameColumn - 1] ?? null);
    const rowAt = (path: string): string => at(`row:${row.rowNumber}:${path}`);
    putFact(built, rowAt("rowNumber"), { value: row.rowNumber, unit: "code" });
    putFact(built, rowAt("status"), { value: row.status, unit: "state", enum: "row_status" });
    putFact(built, rowAt("issue"), { value: fixIssues(row)[0]?.code ?? null, unit: "code" });
    putFact(built, rowAt("reviewReason"), { value: row.reviewReason, unit: "state", enum: "review_reason" });
    // The product-name cell of a listed row: untrusted text, bidi controls stripped; the client fences it.
    putFact(built, rowAt("name"), { value: cell === null ? null : stripBidi(cell), unit: "text" });
  }
}
