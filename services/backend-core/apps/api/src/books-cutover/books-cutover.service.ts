/**
 * BooksCutoverService — RT-1702 (W10 RT-1684 slice II): the runtime of `console-books-cutover.openapi.yaml` 1.5.0-draft.
 * Every call runs in ONE transaction under the session tenant (`runWithTenantContext` on the NOBYPASSRLS domain pool):
 * RLS bounds every statement to that tenant, which comes from the session, never the request (§II, §XII).
 *
 * A submit takes the tenant's posting feed sequence lock first (the lock on the tenant's cutover: it serializes
 * submits, and the feed reads the cutover holds under the same lock, so a pull never sees half a batch), checks the
 * concurrency token and the live batch (409), the recorded start date if any (409, RTV-81), the parties (400), the Connector, the mappings and the balance (422),
 * then sets apart the lines ERPNext already holds in posted parts when it replaces a failed batch (RTV-90, 409),
 * RTV-92: for a tenant with a books start date, a submit also lists everything that is still unmet (409), and closes the
 * postings from before the start in its transaction (`books-opening.conditions.ts`). Locks: the purchasing settings, the
 * posting feed and the inventory settings, in that order, as recording the date does; the clock is read after them.
 *
 * It then writes the batch, one `opening_stock` work item per new store part, one `opening_ledger` work item and the audit
 * row. What ERPNext does with them is the Connector's (RT-1703); the holds on the feed are `POSTING_FEED_PAGE_SQL`.
 */
import { createHash } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import { closeBooksHistory, lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { countRecentConnectorRegistrations } from "../connector";
import { preCutoverSalesCount } from "../sales";
import {
  completeEmptyOpening,
  cutoverHeldSales,
  cutoverPartStates,
  insertCutoverBatch,
  insertOpeningPart,
  latestBooksStart,
  latestCutoverBatch,
  latestOpeningDocuments,
  offerOpeningPartsAgain,
  OPENING_SOURCE_SYSTEM,
  openingStockBodies,
  purchaseItemRefs,
  purchaseStoreWarehouseRef,
  settleReplacedBatch,
  type CutoverPartState,
  type OpeningStockBody,
} from "../erp-sync";
import { canonicalJson } from "../common/hashing/canonical-json";
import { latestConnectorEvidence } from "../connector-health";
import { PG_POOL } from "../database";
import { lockInventorySettingsExclusive, recomputeCountSession } from "../inventory";
import { lockPurchasingSettings, olderPurchases, supplierNames, type OlderPurchases } from "../purchasing";
import { payerAccountNames } from "../settlement";
import { insertBatchSubmittedAudit, insertPartsOfferedAgainAudit } from "./books-cutover.audit";
import { linesByErpItem, splitKeptLines, type ChangedLine } from "./books-cutover.kept-parts";
import type { SubmitBooksCutoverBody } from "./books-cutover.query";
import { judgeRecovery, MAX_LISTED, type RecoveryView } from "./books-cutover.recovery";
import { batchImbalance, checkBatchRules, checkInvoicesBeforeStart, checkPartCount, OpeningBatchInvalidError, planStockParts, scaled } from "./books-cutover.rules";
import { batchView, failureCodeOf, isRejected, type BooksCutoverStatus, type StoreOpeningStatus } from "./books-cutover.status";
import { openingRefusal, type OpeningPreconditionDetails } from "./books-opening.conditions";
import { openingWaitView, type OpeningWaitView } from "./books-opening.wait";
import { databaseNow } from "./books-start.conditions";
import { BOOKS_START_ERP_READER, type BooksStartErpReader } from "./books-start.settings";

/** How long a Connector registration that was switched off still casts doubt on which site answered (RTV-87). */
const LOOK_MAX_AGE_SECONDS = 15 * 60;
const OPENING_KINDS = ["opening_stock", "opening_ledger"] as const;

export type BooksCutoverRefusal =
  | "books_cutover_changed_concurrently"
  | "books_cutover_already_posted"
  | "books_start_mismatch"
  | "opening_preconditions_unmet"
  | "opening_look_needed"
  | "opening_documents_unsettled"
  | "opening_posted_part_changed"
  | "opening_item_repeated"
  | "opening_batch_unbalanced"
  | "opening_product_unmapped"
  | "opening_store_unmapped"
  | "opening_connector_not_ready";

/** Contract `OlderPurchases`. */
export type OlderPurchasesBody = OlderPurchases & { readonly startDate: string | null };

/** Contract `OpeningPostedPartDetails`: what ERPNext holds, and the first lines of it the file changed. */
interface PostedPartDetails {
  readonly cutoverDate: string;
  readonly currencyCode: string;
  readonly changedLineCount: number;
  readonly changedLines: ChangedLine[];
}

const UNPROCESSABLE: ReadonlySet<BooksCutoverRefusal> = new Set([
  "opening_item_repeated",
  "opening_batch_unbalanced",
  "opening_product_unmapped",
  "opening_store_unmapped",
  "opening_connector_not_ready",
]);

/** A refusal the contract names (409 or 422). Nothing was written. */
export class BooksCutoverRefusedError extends Error {
  constructor(
    readonly code: BooksCutoverRefusal,
    readonly details?: PostedPartDetails | OpeningPreconditionDetails,
  ) {
    super(code);
    this.name = "BooksCutoverRefusedError";
  }

  get status(): 409 | 422 {
    return UNPROCESSABLE.has(this.code) ? 422 : 409;
  }
}

export interface BooksCutoverBody {
  readonly tenantId: string;
  readonly status: BooksCutoverStatus;
  readonly cutoverDate: string | null;
  readonly latestBatchId: string | null;
  readonly submittedAt: string | null;
  readonly submittedByUserId: string | null;
  readonly failureCode: string | null;
  readonly preCutoverSalesCount: number;
  readonly stores: Array<{
    readonly storeId: string;
    readonly status: StoreOpeningStatus;
    readonly heldSalesCount: number;
    readonly failureCode: string | null;
  }>;
  readonly recovery: RecoveryView | null;
  /** RTV-92: null for a tenant without a books start date. */
  readonly wait: OpeningWaitView | null;
}

export interface OfferAgainInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly expectedBatchId: string;
}

export interface SubmitInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly body: SubmitBooksCutoverBody;
  readonly now?: Date;
}

const hashOf = (body: object): string => createHash("sha256").update(canonicalJson(body)).digest("hex");

/** `"0"` for a zero amount (the wire's `const: "0"`), else the amount as sent. */
const amount = (value: string): string => (scaled(value, 4) === 0n ? "0" : value);

/** At most 140 code points (the wire's `partyName`). */
const partyName = (name: string): string => [...name].slice(0, 140).join("");

/** What a failed batch needs before it can be replaced, from the newest look (RTV-90). */
async function recoveryOf(client: PoolClient, tenantId: string, parts: readonly CutoverPartState[]) {
  const look = await latestOpeningDocuments(client, tenantId);
  const registrations = await countRecentConnectorRegistrations(client, tenantId, LOOK_MAX_AGE_SECONDS);
  return judgeRecovery(parts, look, registrations === 1);
}

async function cutoverBody(client: PoolClient, tenantId: string, erpReader: BooksStartErpReader): Promise<BooksCutoverBody> {
  const latest = await latestCutoverBatch(client, tenantId);
  if (latest === null) {
    return {
      tenantId,
      status: "not_started",
      cutoverDate: null,
      latestBatchId: null,
      submittedAt: null,
      submittedByUserId: null,
      failureCode: null,
      preCutoverSalesCount: 0,
      stores: [],
      recovery: null,
      wait: await openingWaitView(client, tenantId, "first", erpReader),
    };
  }
  const parts = await cutoverPartStates(client, latest.id);
  const view = batchView(parts);
  const held = await cutoverHeldSales(client, latest.cutoverDate);
  const wait = await openingWaitView(client, tenantId, view.status === "failed" ? "replacement" : null, erpReader);
  const released = (status: StoreOpeningStatus): boolean => status === "posted" && wait?.waiting !== true;
  return {
    tenantId,
    status: view.status,
    cutoverDate: latest.cutoverDate,
    latestBatchId: latest.id,
    submittedAt: latest.submittedAt.toISOString(),
    submittedByUserId: latest.submittedByUserId,
    failureCode: view.failureCode,
    preCutoverSalesCount: await preCutoverSalesCount(client, latest.cutoverDate),
    stores: view.stores.map((s) => ({ ...s, heldSalesCount: released(s.status) ? 0 : held.get(s.storeId) ?? 0 })),
    recovery: view.status === "failed" ? (await recoveryOf(client, tenantId, parts)).view : null,
    wait,
  };
}

/** The batch a submit replaces, and its stock parts that stay because ERPNext holds them. */
interface Replaced {
  readonly batchId: string;
  readonly keptPartIds: readonly string[];
}

/** The live batch and the concurrency token (409), read under the tenant's lock. Returns the batch it replaces. */
async function checkLiveBatch(client: PoolClient, tenantId: string, expectedBatchId: string | null): Promise<Replaced | null> {
  const latest = await latestCutoverBatch(client, tenantId);
  if ((latest?.id ?? null) !== expectedBatchId) throw new BooksCutoverRefusedError("books_cutover_changed_concurrently");
  if (latest === null) return null;
  const parts = await cutoverPartStates(client, latest.id);
  if (batchView(parts).status !== "failed") throw new BooksCutoverRefusedError("books_cutover_already_posted");
  const { view, keptPartIds } = await recoveryOf(client, tenantId, parts);
  if (view.blockedBy === "parts_waiting") throw new BooksCutoverRefusedError("books_cutover_already_posted");
  if (view.blockedBy === "documents_unsettled") throw new BooksCutoverRefusedError("opening_documents_unsettled");
  if (view.blockedBy !== null) throw new BooksCutoverRefusedError("opening_look_needed");
  return { batchId: latest.id, keptPartIds };
}

/** The stock that still has to go to ERPNext. Kept parts must be in the file unchanged, on their own date (409). */
async function stockToSend(
  client: PoolClient,
  body: SubmitBooksCutoverBody,
  refs: { items: Map<string, string>; warehouses: Map<string, string> },
  keptPartIds: readonly string[],
): Promise<SubmitBooksCutoverBody["stock"]> {
  const placed = linesByErpItem(body.stock, refs);
  if (placed === null) throw new BooksCutoverRefusedError("opening_item_repeated");
  if (keptPartIds.length === 0) return body.stock;
  const kept = await openingStockBodies(client, keptPartIds);
  const { cutoverDate, body: first } = kept[0]!; // every kept part has one date and currency: this check holds the chain
  const { rest, changed } = splitKeptLines(body.stock, placed, kept.map((k) => k.body));
  if (changed.length > 0 || body.cutoverDate !== cutoverDate || body.currencyCode !== first.currencyCode) {
    throw new BooksCutoverRefusedError("opening_posted_part_changed", {
      cutoverDate,
      currencyCode: first.currencyCode,
      changedLineCount: changed.length,
      changedLines: changed.slice(0, MAX_LISTED),
    });
  }
  checkPartCount(rest, keptPartIds.length);
  return rest;
}

/**
 * RTV-81: a batch must open the books on the recorded start date, and (RTV-92) everything that date needs must hold. No
 * date recorded: the batch names its own, as before. Returns whether there is one.
 */
async function checkStartDate(
  client: PoolClient,
  tenantId: string,
  body: SubmitBooksCutoverBody,
  first: boolean,
  erpReader: BooksStartErpReader,
): Promise<boolean> {
  const start = await latestBooksStart(client, tenantId);
  if (start === null) {
    const needs = (
      [
        ["countedTransfers", body.countedTransfers],
        ["receivedNotBilled", body.receivedNotBilled],
        ["nothingToOpen", body.nothingToOpen],
        ["purchaseInvoiceId", body.payables.find((p) => p.purchaseInvoiceId !== undefined)],
      ] as const
    ).find(([, value]) => value !== undefined);
    if (needs !== undefined) throw new OpeningBatchInvalidError(`${needs[0]} needs a books start date.`);
    return false;
  }
  if (body.nothingToOpen === true && !first) {
    throw new OpeningBatchInvalidError("nothingToOpen cannot replace a batch: ERPNext may hold some of its documents.");
  }
  const { startDate } = start;
  if (body.cutoverDate !== startDate) throw new BooksCutoverRefusedError("books_start_mismatch");
  checkInvoicesBeforeStart(body, startDate);
  const unmet = await openingRefusal(client, tenantId, { startDate, first, now: await databaseNow(client), body }, erpReader);
  if (unmet !== null) throw new BooksCutoverRefusedError("opening_preconditions_unmet", unmet);
  return true;
}

/** The postings from before the books start are in the opening balances: close them for good. Returns how many. */
async function closeHistory(client: PoolClient, tenantId: string): Promise<number> {
  const closed = await closeBooksHistory(client, tenantId);
  for (const { id, kind } of closed) {
    // sequential: one PoolClient runs one query at a time.
    if (kind === "inventory_count") await recomputeCountSession(client, id);
  }
  return closed.length;
}

/** Throws 400 unless every party named by `rows` is in `names` (the tenant's parties of that kind). */
function requireParties(rows: ReadonlyArray<{ partyId: string }>, names: Map<string, string>, what: string): void {
  if (rows.some((r) => !names.has(r.partyId))) {
    throw new OpeningBatchInvalidError(`A partyId is not a ${what} of the tenant.`);
  }
}

async function checkConnector(client: PoolClient, tenantId: string): Promise<void> {
  const kinds = (await latestConnectorEvidence(client, tenantId)).acceptedKinds ?? [];
  if (!OPENING_KINDS.every((k) => kinds.includes(k))) throw new BooksCutoverRefusedError("opening_connector_not_ready");
}

/** productId -> ERPNext Item, storeId -> warehouse; a missing one is the 422 the contract names. */
async function resolveMappings(
  client: PoolClient,
  body: SubmitBooksCutoverBody,
): Promise<{ items: Map<string, string>; warehouses: Map<string, string> }> {
  const productIds = [...new Set(body.stock.flatMap((s) => s.lines.map((l) => l.productId)))];
  const items = await purchaseItemRefs(client, productIds);
  if (productIds.some((id) => !items.has(id))) throw new BooksCutoverRefusedError("opening_product_unmapped");
  const warehouses = new Map<string, string>();
  for (const store of body.stock) {
    // sequential: one PoolClient runs one query at a time.
    const ref = await purchaseStoreWarehouseRef(client, store.storeId);
    if (ref === null) throw new BooksCutoverRefusedError("opening_store_unmapped");
    warehouses.set(store.storeId, ref);
  }
  return { items, warehouses };
}

@Injectable()
export class BooksCutoverService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(BOOKS_START_ERP_READER) private readonly erpReader: BooksStartErpReader,
  ) {}

  read(tenantId: string): Promise<BooksCutoverBody> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) =>
      cutoverBody(client, tenantId, this.erpReader),
    );
  }

  /**
   * RTV-92: one foreign document in ERPNext stops every part, so one call offers all refused parts of the latest batch
   * again. A ledger that stopped because a stock document was cancelled stays: only a replacement helps it. With nothing to
   * offer it changes nothing.
   */
  offerAgain(input: OfferAgainInput): Promise<BooksCutoverBody> {
    const { tenantId } = input;
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      await lockPostingFeedSequence(client, tenantId);
      const latest = await latestCutoverBatch(client, tenantId);
      if (latest?.id !== input.expectedBatchId) throw new BooksCutoverRefusedError("books_cutover_changed_concurrently");
      const parts = (await cutoverPartStates(client, latest.id)).filter(
        (p) => isRejected(p) && !(p.kind === "opening_ledger" && failureCodeOf(p) === "stock_part_cancelled"),
      );
      if (parts.length > 0) {
        await offerOpeningPartsAgain(client, parts.map((p) => p.workItemRef));
        await insertPartsOfferedAgainAudit(client, {
          ...input,
          batchId: latest.id,
          partCount: parts.length,
          documentRefs: parts.flatMap((p) => (p.documentToCheck === null ? [] : [p.documentToCheck])),
        });
      }
      return cutoverBody(client, tenantId, this.erpReader);
    });
  }

  /** RTV-127: what the opening has to carry for the purchases from before the books start. */
  async olderPurchases(tenantId: string): Promise<OlderPurchasesBody> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      const startDate = (await latestBooksStart(client, tenantId))?.startDate ?? null;
      if (startDate === null) return { startDate, invoices: [], receivedNotBilled: "0" };
      return { startDate, ...(await olderPurchases(client, startDate)) };
    }, { oneSnapshot: true });
  }

  async submit(input: SubmitInput): Promise<BooksCutoverBody> {
    const { tenantId, body } = input;
    checkBatchRules(body, input.now ?? new Date());
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      await lockPurchasingSettings(client, tenantId, "exclusive");
      await lockPostingFeedSequence(client, tenantId);
      await lockInventorySettingsExclusive(client, tenantId);
      const replaces = await checkLiveBatch(client, tenantId, body.expectedBatchId);
      const dated = await checkStartDate(client, tenantId, body, replaces === null, this.erpReader);
      const customers = await payerAccountNames(client, [...new Set(body.receivables.map((r) => r.partyId))]);
      requireParties(body.receivables, customers, "customer");
      const suppliers = await supplierNames(client, [...new Set(body.payables.map((r) => r.partyId))]);
      requireParties(body.payables, suppliers, "supplier");
      await checkConnector(client, tenantId);
      const { items, warehouses } = await resolveMappings(client, body);
      const stock = await stockToSend(client, body, { items, warehouses }, replaces?.keptPartIds ?? []);
      if (batchImbalance(body) !== 0n) throw new BooksCutoverRefusedError("opening_batch_unbalanced");
      await this.write(client, input, replaces, stock, { items, warehouses, customers, suppliers, dated });
      return cutoverBody(client, tenantId, this.erpReader);
    });
  }

  private async write(
    client: PoolClient,
    input: SubmitInput,
    replaces: Replaced | null,
    stock: SubmitBooksCutoverBody["stock"],
    refs: {
      items: Map<string, string>;
      warehouses: Map<string, string>;
      customers: Map<string, string>;
      suppliers: Map<string, string>;
      /** The tenant has a books start date. */
      dated: boolean;
    },
  ): Promise<void> {
    const { tenantId, body } = input;
    const batchId = newId();
    // RTV-92: inside the frozen body, so a Connector that can't make the check refuses the part.
    const emptyBooks = refs.dated ? ({ requireEmptyBooks: true } as const) : {};
    const parts = planStockParts(stock);
    const stockParts = (replaces?.keptPartIds ?? []).map((id) => `opening_stock:${id}`);
    const stockPartCount = stockParts.length + parts.length;
    await insertCutoverBatch(client, {
      id: batchId,
      tenantId,
      cutoverDate: body.cutoverDate,
      currencyCode: body.currencyCode,
      replacesBatchId: replaces?.batchId ?? null,
      stockPartCount,
      receivableCount: body.receivables.length,
      payableCount: body.payables.length,
      journalLineCount: body.journalLines.length,
      accountantName: body.accountant.name,
      accountantSignedOn: body.accountant.signedOn,
      accountantFileSha256: body.accountant.fileSha256,
      submittedByUserId: input.actorUserId,
    });
    for (const [i, part] of parts.entries()) {
      // sequential: the parts are written on one PoolClient, in batch order.
      const partRef = newId();
      const stockBody: OpeningStockBody = {
        batchRef: batchId,
        partRef,
        partIndex: i + 1,
        partCount: parts.length,
        storeId: part.storeId,
        warehouseRef: refs.warehouses.get(part.storeId)!,
        currencyCode: body.currencyCode,
        ...emptyBooks,
        lines: part.lines.map((l) => ({
          lineRef: newId(),
          erpnextItemRef: refs.items.get(l.productId)!,
          quantity: l.quantity,
          unit: l.unit,
          valuationRate: l.unitCost,
        })),
      };
      const externalId = `opening_stock:${partRef}`;
      stockParts.push(externalId);
      await insertOpeningPart(client, {
        id: partRef,
        tenantId,
        batchId,
        kind: "opening_stock",
        storeId: part.storeId,
        partIndex: i + 1,
        externalId,
        sourceSystem: OPENING_SOURCE_SYSTEM,
        body: stockBody,
        payloadHash: hashOf(stockBody),
      });
    }
    const row = (names: Map<string, string>) => (r: SubmitBooksCutoverBody["receivables"][number]) => ({
      rowRef: newId(),
      partyRef: r.partyId,
      partyName: partyName(names.get(r.partyId)!),
      legacyInvoiceNumber: r.legacyInvoiceNumber,
      postingDate: r.postingDate,
      dueDate: r.dueDate,
      outstandingAmount: r.outstandingAmount,
      ...(r.purchaseInvoiceId === undefined ? {} : { purchaseInvoiceRef: r.purchaseInvoiceId }),
    });
    const ledger = {
      batchRef: batchId,
      currencyCode: body.currencyCode,
      ...emptyBooks,
      stockParts,
      ...(body.receivedNotBilled === undefined ? {} : { receivedNotBilled: body.receivedNotBilled }),
      receivables: body.receivables.map(row(refs.customers)),
      payables: body.payables.map(row(refs.suppliers)),
      journalLines: body.journalLines.map((j) => ({
        lineRef: newId(),
        accountRef: j.accountRef,
        debit: amount(j.debit),
        credit: amount(j.credit),
      })),
      accountant: { ...body.accountant },
    };
    const ledgerPosting = await insertOpeningPart(client, {
      id: newId(),
      tenantId,
      batchId,
      kind: "opening_ledger",
      storeId: null,
      partIndex: null,
      externalId: `opening_ledger:${batchId}`,
      sourceSystem: OPENING_SOURCE_SYSTEM,
      body: ledger,
      payloadHash: hashOf(ledger),
    });
    // Close the replaced batch's open parts and re-head the sales a moved cutover date releases (feed lock held).
    if (replaces !== null) await settleReplacedBatch(client, tenantId, replaces.batchId);
    const closedPostingCount = refs.dated ? await closeHistory(client, tenantId) : 0;
    if (body.nothingToOpen === true) await completeEmptyOpening(client, tenantId, ledgerPosting);
    await insertBatchSubmittedAudit(client, {
      tenantId,
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      batchId,
      replacesBatchId: replaces?.batchId ?? null,
      cutoverDate: body.cutoverDate,
      storeCount: body.stock.length,
      stockPartCount,
      keptPartCount: stockPartCount - parts.length,
      stockLineCount: body.stock.reduce((n, s) => n + s.lines.length, 0),
      receivableCount: body.receivables.length,
      payableCount: body.payables.length,
      journalLineCount: body.journalLines.length,
      accountantFileSha256: body.accountant.fileSha256,
      closedPostingCount,
      countedTransferIds: body.countedTransfers ?? [],
      carriedInvoiceCount: body.payables.filter((p) => p.purchaseInvoiceId !== undefined).length,
      nothingToOpen: body.nothingToOpen === true,
    });
  }
}
