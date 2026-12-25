/**
 * BooksCutoverService — RT-1702 (W10 RT-1684 slice II): the runtime of `console-books-cutover.openapi.yaml` 1.2.0-draft.
 * Every call runs in ONE transaction under the session tenant (`runWithTenantContext` on the NOBYPASSRLS domain pool):
 * RLS bounds every statement to that tenant, which comes from the session, never the request (§II, §XII).
 *
 * A submit takes the tenant's posting feed sequence lock first (the lock on the tenant's cutover: it serializes
 * submits, and the feed reads the cutover holds under the same lock, so a pull never sees half a batch), checks the
 * concurrency token and the live batch (409), the recorded start date if any (409, RTV-81), the parties (400), the Connector, the mappings and the balance (422),
 * then writes the batch, one `opening_stock` work item per store part, one `opening_ledger` work item and the audit
 * row. What ERPNext does with them is the Connector's (RT-1703); the holds on the feed are `POSTING_FEED_PAGE_SQL`.
 */
import { createHash } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import { lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { preCutoverSalesCount } from "../sales";
import {
  cutoverHeldSales,
  cutoverPartStates,
  insertCutoverBatch,
  insertOpeningPart,
  latestBooksStart,
  latestCutoverBatch,
  purchaseItemRefs,
  purchaseStoreWarehouseRef,
  settleReplacedBatch,
} from "../erp-sync";
import { canonicalJson } from "../common/hashing/canonical-json";
import { latestConnectorEvidence } from "../connector-health";
import { PG_POOL } from "../database";
import { supplierNames } from "../purchasing";
import { payerAccountNames } from "../settlement";
import { insertBatchSubmittedAudit } from "./books-cutover.audit";
import type { SubmitBooksCutoverBody } from "./books-cutover.query";
import { batchImbalance, checkBatchRules, checkInvoicesBeforeStart, OpeningBatchInvalidError, planStockParts, scaled } from "./books-cutover.rules";
import { batchView, type BooksCutoverStatus, type StoreOpeningStatus } from "./books-cutover.status";

const SOURCE_SYSTEM = "retail-tower";
const OPENING_KINDS = ["opening_stock", "opening_ledger"] as const;

export type BooksCutoverRefusal =
  | "books_cutover_changed_concurrently"
  | "books_cutover_already_posted"
  | "books_start_mismatch"
  | "opening_batch_unbalanced"
  | "opening_product_unmapped"
  | "opening_store_unmapped"
  | "opening_connector_not_ready";

/** A refusal the contract names (409 or 422). Nothing was written. */
export class BooksCutoverRefusedError extends Error {
  constructor(readonly code: BooksCutoverRefusal) {
    super(code);
    this.name = "BooksCutoverRefusedError";
  }

  get status(): 409 | 422 {
    return this.code.startsWith("books_cutover_") || this.code === "books_start_mismatch" ? 409 : 422;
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

async function cutoverBody(client: PoolClient, tenantId: string): Promise<BooksCutoverBody> {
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
    };
  }
  const view = batchView(await cutoverPartStates(client, latest.id));
  const held = await cutoverHeldSales(client, latest.cutoverDate);
  return {
    tenantId,
    status: view.status,
    cutoverDate: latest.cutoverDate,
    latestBatchId: latest.id,
    submittedAt: latest.submittedAt.toISOString(),
    submittedByUserId: latest.submittedByUserId,
    failureCode: view.failureCode,
    preCutoverSalesCount: await preCutoverSalesCount(client, latest.cutoverDate),
    stores: view.stores.map((s) => ({ ...s, heldSalesCount: s.status === "posted" ? 0 : held.get(s.storeId) ?? 0 })),
  };
}

/** The live batch and the concurrency token (409), read under the tenant's lock. Returns the batch it replaces. */
async function checkLiveBatch(client: PoolClient, tenantId: string, expectedBatchId: string | null): Promise<string | null> {
  const latest = await latestCutoverBatch(client, tenantId);
  if ((latest?.id ?? null) !== expectedBatchId) throw new BooksCutoverRefusedError("books_cutover_changed_concurrently");
  if (latest === null) return null;
  if (!batchView(await cutoverPartStates(client, latest.id)).replaceable) {
    throw new BooksCutoverRefusedError("books_cutover_already_posted");
  }
  return latest.id;
}

/** RTV-81: a batch must open the books on the recorded start date. No date recorded: the batch names its own, as before. */
async function checkStartDate(client: PoolClient, tenantId: string, body: SubmitBooksCutoverBody): Promise<void> {
  const start = await latestBooksStart(client, tenantId);
  if (start === null) return;
  if (body.cutoverDate !== start.startDate) throw new BooksCutoverRefusedError("books_start_mismatch");
  checkInvoicesBeforeStart(body, start.startDate);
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
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  read(tenantId: string): Promise<BooksCutoverBody> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) => cutoverBody(client, tenantId));
  }

  async submit(input: SubmitInput): Promise<BooksCutoverBody> {
    const { tenantId, body } = input;
    checkBatchRules(body, input.now ?? new Date());
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      await lockPostingFeedSequence(client, tenantId);
      const replaces = await checkLiveBatch(client, tenantId, body.expectedBatchId);
      await checkStartDate(client, tenantId, body);
      const customers = await payerAccountNames(client, [...new Set(body.receivables.map((r) => r.partyId))]);
      requireParties(body.receivables, customers, "customer");
      const suppliers = await supplierNames(client, [...new Set(body.payables.map((r) => r.partyId))]);
      requireParties(body.payables, suppliers, "supplier");
      await checkConnector(client, tenantId);
      const { items, warehouses } = await resolveMappings(client, body);
      if (batchImbalance(body) !== 0n) throw new BooksCutoverRefusedError("opening_batch_unbalanced");
      await this.write(client, input, replaces, { items, warehouses, customers, suppliers });
      return cutoverBody(client, tenantId);
    });
  }

  private async write(
    client: PoolClient,
    input: SubmitInput,
    replaces: string | null,
    refs: {
      items: Map<string, string>;
      warehouses: Map<string, string>;
      customers: Map<string, string>;
      suppliers: Map<string, string>;
    },
  ): Promise<void> {
    const { tenantId, body } = input;
    const batchId = newId();
    const parts = planStockParts(body.stock);
    await insertCutoverBatch(client, {
      id: batchId,
      tenantId,
      cutoverDate: body.cutoverDate,
      currencyCode: body.currencyCode,
      replacesBatchId: replaces,
      stockPartCount: parts.length,
      receivableCount: body.receivables.length,
      payableCount: body.payables.length,
      journalLineCount: body.journalLines.length,
      accountantName: body.accountant.name,
      accountantSignedOn: body.accountant.signedOn,
      accountantFileSha256: body.accountant.fileSha256,
      submittedByUserId: input.actorUserId,
    });
    const stockParts: string[] = [];
    for (const [i, part] of parts.entries()) {
      // sequential: the parts are written on one PoolClient, in batch order.
      const partRef = newId();
      const stock = {
        batchRef: batchId,
        partRef,
        partIndex: i + 1,
        partCount: parts.length,
        storeId: part.storeId,
        warehouseRef: refs.warehouses.get(part.storeId)!,
        currencyCode: body.currencyCode,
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
        sourceSystem: SOURCE_SYSTEM,
        body: stock,
        payloadHash: hashOf(stock),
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
    });
    const ledger = {
      batchRef: batchId,
      currencyCode: body.currencyCode,
      stockParts,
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
    await insertOpeningPart(client, {
      id: newId(),
      tenantId,
      batchId,
      kind: "opening_ledger",
      storeId: null,
      partIndex: null,
      externalId: `opening_ledger:${batchId}`,
      sourceSystem: SOURCE_SYSTEM,
      body: ledger,
      payloadHash: hashOf(ledger),
    });
    // Close the replaced batch's open parts and re-head the sales a moved cutover date releases (feed lock held).
    if (replaces !== null) await settleReplacedBatch(client, replaces);
    await insertBatchSubmittedAudit(client, {
      tenantId,
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      batchId,
      replacesBatchId: replaces,
      cutoverDate: body.cutoverDate,
      storeCount: body.stock.length,
      stockPartCount: parts.length,
      stockLineCount: body.stock.reduce((n, s) => n + s.lines.length, 0),
      receivableCount: body.receivables.length,
      payableCount: body.payables.length,
      journalLineCount: body.journalLines.length,
      accountantFileSha256: body.accountant.fileSha256,
    });
  }
}
