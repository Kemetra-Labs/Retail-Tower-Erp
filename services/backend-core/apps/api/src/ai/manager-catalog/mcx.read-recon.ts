/**
 * RT-1689 — the product-reconciliation source of `mcx-pack/1` (C-06, C-07, C-08), tenant-wide (no
 * store axis): the live backlog, the runs list and one run's results, read in process for the
 * session's tenant. Pages of 500, at most 10 pages per walk.
 *
 *   backlog  asOf = the EARLIEST `observedAt` of the pages read (the read time when no row came back);
 *            more than one page is `live_multi_page`. Counts by class only over a complete walk (N-2).
 *   run      found in the runs list (no single-run read exists, CG-7): by id, or `latest` = the newest
 *            `startedAt`. asOf = its `finishedAt`. `running` / `failed` is `run_not_completed` with no
 *            class figure. The `summary` counts are copied as returned, from the six known classes only
 *            (a non-integer or unknown key is dropped). Open results by class are counted (N-2) over a
 *            complete results walk and labelled live (`result_state_live`).
 *
 * Never copied: a result's `detail`, an ERPNext item ref, a suggestion's author, a mapping id.
 */
import {
  ErpnextProductReconciliationService,
  RunNotFoundError,
  type BacklogItem,
  type ProductReconciliationResultBody,
  type ProductReconciliationRunBody,
} from "../../erp-sync/product-reconciliation-reads.module";
import { linkFor } from "./mcx.access";
import { countBy, markPartial, putDerivedCount, putFact, putLink, type ReadCtx } from "./mcx.built";
import { MCX_RECON_PAGE_SIZE, MCX_RECON_WALK_CAP } from "./mcx.constants";
import { STATE_ENUMS } from "./mcx.pack";
import { refOf, TENANT } from "./mcx.refs";

export type ReconReads = Pick<ErpnextProductReconciliationService, "listBacklog" | "listRuns" | "listResults">;

const BACKLOG_CLASSES = ["unmapped_dp2_product", "suggestion_unconfirmed"] as const;
const MISMATCH_CLASSES: readonly string[] = STATE_ENUMS.mismatch_class;

interface Walked<T> {
  readonly items: T[];
  readonly pages: number;
  readonly complete: boolean;
}

/** A bounded keyset walk: at most `MCX_RECON_WALK_CAP` pages of `MCX_RECON_PAGE_SIZE`. */
async function walk<T>(page: (cursor: string | null) => Promise<{ items: readonly T[]; nextCursor: string | null }>): Promise<Walked<T>> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let pages = 1; ; pages += 1) {
    const body = await page(cursor);
    items.push(...body.items);
    cursor = body.nextCursor;
    if (cursor === null) return { items, pages, complete: true };
    if (pages === MCX_RECON_WALK_CAP) return { items, pages, complete: false };
  }
}

function tenantWide(rc: ReadCtx): void {
  if (rc.request.storeIds.length > 0) rc.built.notices.push("tenant_wide_source");
}

/** C-06: the backlog by class. */
export async function readReconBacklog(reads: ReconReads, rc: ReadCtx): Promise<void> {
  const walked = await walk<BacklogItem>((cursor) => reads.listBacklog({ tenantId: rc.tenantId, cursor, limit: MCX_RECON_PAGE_SIZE }));
  const readAt = rc.now();
  const observed = walked.items.map((item) => item.observedAt).sort();
  const built = rc.built;
  built.sources.push({ ns: "rb", asOf: observed[0] ?? readAt, readAt, complete: walked.complete, pagesRead: walked.pages, rowsReturned: walked.items.length });
  putFact(built, refOf("rb", TENANT, "rowsReturned"), { value: walked.items.length, unit: "count" });
  if (walked.pages > 1) built.notices.push("live_multi_page");
  if (walked.complete) {
    const counts = countBy(walked.items, (item) => item.mismatchClass);
    for (const cls of BACKLOG_CLASSES) putDerivedCount(built, refOf("rb", TENANT, `class:${cls}`), counts.get(cls) ?? 0);
  } else {
    markPartial(built);
  }
  built.gaps.push("CG-6", "CG-8");
  tenantWide(rc);
  putLink(built, linkFor(rc.request.callerRole, "recon_backlog"));
}

/** The run the request names (an id, or the newest), from the runs list; an absent id is the 404. */
async function findRun(reads: ReconReads, rc: ReadCtx): Promise<ProductReconciliationRunBody | null> {
  const walked = await walk<ProductReconciliationRunBody>((cursor) => reads.listRuns({ tenantId: rc.tenantId, cursor, limit: MCX_RECON_PAGE_SIZE }));
  const readAt = rc.now();
  const wanted = rc.request.runId ?? "latest";
  const run =
    wanted === "latest"
      ? ([...walked.items].sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))[0] ?? null)
      : (walked.items.find((r) => r.id === wanted) ?? null);
  if (run === null && wanted !== "latest") rc.stop("not_found");
  // `latest` over a capped walk may miss a newer run: stated, never guessed.
  if (!walked.complete && wanted === "latest") markPartial(rc.built);
  rc.built.sources.push({ ns: "rrn", asOf: run?.finishedAt ?? null, readAt, complete: walked.complete, pagesRead: walked.pages, rowsReturned: walked.items.length });
  return run;
}

function putRun(rc: ReadCtx, run: ProductReconciliationRunBody): void {
  const at = (path: string): string => refOf("rrn", run.id, path);
  putFact(rc.built, at("status"), { value: run.status, unit: "state", enum: "run_status" });
  putFact(rc.built, at("erpnextViewStatus"), { value: run.erpnextViewStatus, unit: "state", enum: "view_status" });
  putFact(rc.built, at("startedAt"), { value: run.startedAt, unit: "time" });
  putFact(rc.built, at("finishedAt"), { value: run.finishedAt, unit: "time" });
  if (run.status !== "completed") rc.built.notices.push("run_not_completed");
  if (run.erpnextViewStatus === "unavailable") rc.built.notices.push("erpnext_view_unavailable");
  if (run.erpnextViewStatus === "partial") rc.built.notices.push("erpnext_view_partial");
}

/** C-07: the run header, its summary by class and its open results by class. */
export async function readReconRun(reads: ReconReads, rc: ReadCtx): Promise<void> {
  const built = rc.built;
  built.gaps.push("CG-7");
  tenantWide(rc);
  const run = await findRun(reads, rc);
  if (run === null) return;
  putRun(rc, run);
  putLink(built, linkFor(rc.request.callerRole, "recon_run", { runId: run.id }));
  if (run.status !== "completed") return;

  for (const [cls, value] of Object.entries(run.summary ?? {})) {
    if (MISMATCH_CLASSES.includes(cls) && Number.isSafeInteger(value) && (value as number) >= 0) {
      putFact(built, refOf("rrn", run.id, `summary:${cls}`), { value: value as number, unit: "count" });
    }
  }
  let walked: Walked<ProductReconciliationResultBody>;
  try {
    walked = await walk<ProductReconciliationResultBody>((cursor) => reads.listResults({ tenantId: rc.tenantId, runId: run.id, cursor, limit: MCX_RECON_PAGE_SIZE }));
  } catch (err) {
    if (err instanceof RunNotFoundError) rc.stop("not_found");
    throw err;
  }
  const readAt = rc.now();
  built.sources.push({ ns: "rr", asOf: run.finishedAt, readAt, complete: walked.complete, pagesRead: walked.pages, rowsReturned: walked.items.length });
  built.notices.push("result_state_live");
  if (!walked.complete) {
    markPartial(built);
    return;
  }
  const open = countBy(walked.items, (r) => (r.resultState === "open" ? r.mismatchClass : null));
  for (const cls of MISMATCH_CLASSES) if (cls !== "match") putDerivedCount(built, refOf("rr", run.id, `open:${cls}`), open.get(cls) ?? 0);
}

/** C-08: the run's status and instants (no figure). */
export async function readReconFreshness(reads: ReconReads, rc: ReadCtx): Promise<void> {
  tenantWide(rc);
  const run = await findRun(reads, rc);
  if (run !== null) putRun(rc, run);
}
