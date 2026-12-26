/**
 * ItemSetupFeedService — RTV-147, the Backend-Core side of `erpnext-connector/item-setup-feed.yaml` 1.0.0-draft.
 * Backend-Core makes no outbound call (§IX): the Connector pulls the wanted work and reports it once.
 *
 *   - `pull`: the tenant's open request, or a new one when a product waits for a look, or, only while creation is
 *     approved, for its Item. A tenant that never chose is `off` and gets nothing. After a failed report nothing is asked
 *     for 15 minutes. When both kinds of work wait, they take turns.
 *   - `report`: closes the request and decides what each answer means (`item-setup.rules.ts`). A product that was edited,
 *     retired, linked or asked about again after the offer is not linked: it is looked up again. An answer that is older
 *     than the product's newest one changes nothing, except that a created Item is still linked. A report that arrives
 *     after the setting was switched off is kept, and links nothing.
 *
 * A product that already has its link is in a request only after a person asked again (RTV-149). Its answer makes no
 * link: it says whether the linked Item is in ERPNext, or why a person must decide.
 *
 * Pulls, reports and setting changes of one tenant run one at a time (an advisory lock). A link and its audit row are
 * written in the report's transaction. Idempotency: as in the supplier balance feed, the stored hash of the report lets
 * the same report be answered again; any other report of a closed request is 409. The tenant is the connector
 * principal's only (§XII); RLS scopes every read and write.
 */
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { newId } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { insertAuditRowsInTransaction, type TransactionalAuditRow } from "../../audit";
import { canonicalJson } from "../../common/hashing/canonical-json";
import { PG_POOL } from "../../database";
import { INVENTORY_STORE_DIRECTORY, type InventoryStoreDirectory } from "../../inventory";
import { ErpnextItemMapService } from "../erpnext-item-map/erpnext-item-map.service";
import type { ItemSetupReport, LineResult } from "./dto/item-setup-report.dto";
import { judge, judgeAgain, lineUnit, type Creation, type OfferedLine, type OfferedProduct } from "./item-setup.rules";
import {
  inTenant,
  addHolder,
  closeRequest,
  holdersOfItems,
  insertRequest,
  lastRequest,
  lockItemSetup,
  lockRequest,
  newestCreations,
  nextProducts,
  openRequest,
  productsNow,
  pruneLooks,
  readSetting,
  retiredCreatedItems,
  saveAnswers,
  type ItemSetupMode,
  type ProductAnswer,
  type ProductNow,
  type ProductScope,
  type SetupRequest,
} from "./item-setup.store";

const LINES_PER_REQUEST = 100;
const REQUEST_TTL_MINUTES = 10;
const PAUSE_AFTER_FAILURE_MINUTES = 15;
/** The contract's code pattern ends at two digits. */
const MAX_CODE_NUMBER = 99;

/** Contract `ItemSetupRequest`. */
export interface ItemSetupRequestWire {
  readonly kind: "look" | "create";
  readonly requestRef: string;
  readonly requestedAt: string;
  readonly expiresAt: string;
  readonly lines: readonly Readonly<Record<string, unknown>>[];
}

/** Contract `RecordedItemSetupReport`. */
export interface RecordedItemSetupReport {
  readonly requestRef: string;
  readonly outcome: "completed" | "failed";
  readonly recordedAt: string;
}

export class ItemSetupNotFoundError extends Error {}
export class ItemSetupSettledError extends Error {}
export class ItemSetupValidationError extends Error {}

@Injectable()
export class ItemSetupFeedService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(INVENTORY_STORE_DIRECTORY) private readonly stores: InventoryStoreDirectory,
    private readonly itemMap: ErpnextItemMapService,
  ) {}

  pull(tenantId: string): Promise<ItemSetupRequestWire[]> {
    return inTenant(this.pool, tenantId, async (client) => {
      if ((await readSetting(client, tenantId)).mode === "off") return [];
      await lockItemSetup(client, tenantId);
      // Read again under the lock: the setting may have changed while waiting for it.
      const setting = await readSetting(client, tenantId);
      if (setting.mode === "off") return [];
      const open = await openRequest(client, tenantId, setting.mode === "create");
      if (open !== null) return [wireOf(open)];
      const request = await this.nextRequest(client, tenantId, setting.approvedBy);
      return request === null ? [] : [wireOf(request)];
    });
  }

  report(
    tenantId: string,
    requestRef: string,
    body: ItemSetupReport,
  ): Promise<{ readonly replayed: boolean; readonly view: RecordedItemSetupReport }> {
    const hash = createHash("sha256").update(canonicalJson(body)).digest("hex");
    return inTenant(this.pool, tenantId, async (client) => {
      await lockItemSetup(client, tenantId);
      const request = await lockRequest(client, tenantId, requestRef);
      if (request === null) throw new ItemSetupNotFoundError();
      if (request.status === "completed" || request.status === "failed") {
        if (request.reportHash !== hash) throw new ItemSetupSettledError();
        return { replayed: true, view: viewOf(requestRef, request.status, request.reportedAt!) };
      }
      if (body.outcome === "completed") await this.recordAnswers(client, tenantId, request, answersByProduct(request, body.lines));
      const reportedAt = await closeRequest(client, {
        id: requestRef,
        outcome: body.outcome,
        observedAt: body.observedAt,
        failureCode: body.outcome === "failed" ? body.failureCode : null,
        hash,
      });
      return { replayed: false, view: viewOf(requestRef, body.outcome, reportedAt) };
    });
  }

  /** Open the next piece of work, or null when there is none or the Connector just failed. */
  private async nextRequest(client: PoolClient, tenantId: string, approvedBy: string | null): Promise<SetupRequest | null> {
    const last = await lastRequest(client, tenantId, PAUSE_AFTER_FAILURE_MINUTES);
    if (last.paused) return null;
    const scope = await this.scope(client, tenantId);
    const kinds = approvedBy === null ? (["look"] as const) : last.kind === "create" ? (["look", "create"] as const) : (["create", "look"] as const);
    for (const kind of kinds) {
      const products = await nextProducts(client, scope, kind === "look" ? "waiting" : "ready", LINES_PER_REQUEST);
      if (products.length === 0) continue;
      const lines = kind === "look" ? products.map(({ itemRef: _, ...line }) => line) : await this.withItemCodes(client, tenantId, products);
      await pruneLooks(client, tenantId);
      return insertRequest(client, {
        id: newId(),
        tenantId,
        kind,
        lines,
        approvedBy: kind === "create" ? approvedBy : null,
        ttlMinutes: REQUEST_TTL_MINUTES,
      });
    }
    return null;
  }

  /** A linked product keeps its code; a new Item gets the next one. */
  private async withItemCodes(
    client: PoolClient,
    tenantId: string,
    products: readonly (OfferedLine & { readonly itemRef: string | null })[],
  ): Promise<OfferedLine[]> {
    const retired = await retiredCreatedItems(
      client,
      tenantId,
      products.map((p) => p.productRef),
    );
    return products.map(({ itemRef, ...p }) => {
      if (itemRef !== null) return { ...p, itemCode: itemRef };
      const n = Math.min((retired.get(p.productRef) ?? 0) + 1, MAX_CODE_NUMBER);
      return { ...p, itemCode: `RT-${p.productRef}${n === 1 ? "" : `-${n}`}` };
    });
  }

  private async recordAnswers(
    client: PoolClient,
    tenantId: string,
    request: SetupRequest,
    results: ReadonlyMap<string, LineResult>,
  ): Promise<void> {
    const ids = request.lines.map((l) => l.productRef);
    const { mode } = await readSetting(client, tenantId);
    const now = await productsNow(client, await this.scope(client, tenantId), ids);
    const creations = await creationsOf(client, tenantId, request, results);
    const holders = await holdersOfItems(client, tenantId, [...results.values()].flatMap(itemCodesOf));
    const answers: ProductAnswer[] = [];
    const audit: TransactionalAuditRow[] = [];
    for (const { productRef: productId, product } of request.lines) {
      const result = results.get(productId)!;
      // Nothing is stored for it: what is known of the product stays, and its mark already says what comes next.
      if (!stillFits(now.get(productId), product, request.requestedAt, mode) || isOutdated(now.get(productId), result, request)) continue;
      const answer = { productId, product, reason: null, candidates: [] };
      const verdict = judge(result, product, creations.get(productId) ?? null, (code) =>
        [...(holders.get(code.toLowerCase()) ?? [])].some((holder) => holder !== productId),
      );
      const linkedCode = now.get(productId)!.itemRef;
      if (linkedCode !== null) {
        const again = judgeAgain(result, verdict, product, linkedCode);
        // Nothing is stored for a product that was not reached: the person's question stays open.
        if (again !== null) answers.push({ ...answer, ...again, candidates: "found" in verdict ? verdict.found : [] });
      } else if (verdict.outcome === "none" || verdict.outcome === "not_reached") {
        answers.push({ ...answer, outcome: verdict.outcome });
      } else if (verdict.outcome === "held") {
        answers.push({ ...answer, outcome: "held", reason: verdict.reason, candidates: verdict.found });
      } else {
        const { itemCode, source, confirmedBy } = verdict;
        const link = await this.itemMap.recordFoundOnClient(client, {
          tenantId,
          tenantProductId: productId,
          erpnextItemRef: itemCode,
          source,
          confirmedBy,
        });
        // A person linked the product in this very moment: their link stays.
        if (link.kind === "conflict") continue;
        addHolder(holders, itemCode, productId);
        answers.push({ ...answer, outcome: confirmedBy === null ? "suggested" : "linked", candidates: verdict.found });
        audit.push({
          tenantId,
          actorUserId: null,
          storeId: null,
          action: confirmedBy === null ? "erpnext_item_map.suggested" : "erpnext_item_map.confirmed",
          targetType: "erpnext_item_map",
          targetId: link.id,
          requestId: null,
          metadata: { source, tenant_product_id: productId, item_setup_request_id: request.id, creation_approved_by: confirmedBy },
        });
      }
    }
    await saveAnswers(client, tenantId, answers);
    await insertAuditRowsInTransaction(client, audit);
  }

  private async scope(client: PoolClient, tenantId: string): Promise<ProductScope> {
    return { tenantId, storeIds: await this.stores.stockHoldingStoreIds(client, tenantId) };
  }
}

/** Every line answered once, with an answer that its kind of request can have. */
function answersByProduct(request: SetupRequest, results: readonly LineResult[]): ReadonlyMap<string, LineResult> {
  const byProduct = new Map(results.map((r) => [r.productRef, r]));
  if (byProduct.size !== results.length) throw new ItemSetupValidationError("A product is reported twice.");
  if (results.length !== request.lines.length || !request.lines.every((l) => byProduct.has(l.productRef))) {
    throw new ItemSetupValidationError("The report must hold exactly one result for every product of the request.");
  }
  for (const r of results) {
    if (r.result === "none" && request.kind === "create") {
      throw new ItemSetupValidationError("none is not a result of a create request.");
    }
    if (r.result === "own_item") {
      if (r.createdNow && request.kind === "look") throw new ItemSetupValidationError("A look creates nothing.");
      if (r.item.itemProductRef !== r.productRef) throw new ItemSetupValidationError("own_item must carry the product's reference.");
    }
  }
  return byProduct;
}

function itemCodesOf(r: LineResult): string[] {
  if (r.result === "own_item") return [r.item.itemCode];
  return r.result === "candidates" ? r.candidates.map((c) => c.item.itemCode) : [];
}

/** Whether the product still is what was offered, has no link, and nobody asked again since. */
function stillFits(now: ProductNow | undefined, offered: OfferedProduct, requestedAt: Date, mode: ItemSetupMode): boolean {
  if (now === undefined || mode === "off" || now.product === null || now.mark === "needs:link_retired") return false;
  if (now.askedAt !== null && now.askedAt > requestedAt) return false;
  return canonicalJson(now.product) === canonicalJson(offered);
}

/** A newer request answered about the product already. An Item that carries its reference still counts. */
function isOutdated(now: ProductNow | undefined, result: LineResult, request: SetupRequest): boolean {
  const checkedAt = now?.checkedAt ?? null;
  return checkedAt !== null && checkedAt > request.requestedAt && result.result !== "own_item";
}

/** product → the approval its own Item was created under: this request's, or for a look the newest one's. */
async function creationsOf(
  client: PoolClient,
  tenantId: string,
  request: SetupRequest,
  results: ReadonlyMap<string, LineResult>,
): Promise<ReadonlyMap<string, Creation>> {
  const { approvedBy } = request;
  if (approvedBy !== null) return new Map(request.lines.map((l) => [l.productRef, { approvedBy, product: l.product }]));
  const own = [...results.values()].filter((r) => r.result === "own_item").map((r) => r.productRef);
  return newestCreations(client, tenantId, own);
}

function wireOf(request: SetupRequest): ItemSetupRequestWire {
  return {
    kind: request.kind,
    requestRef: request.id,
    requestedAt: request.requestedAt.toISOString(),
    expiresAt: request.expiresAt.toISOString(),
    lines: request.lines.map(({ productRef, product: { units, ...facts }, itemCode }) => {
      const unit = lineUnit(units);
      return { productRef, ...facts, ...(unit === null ? {} : { unit }), ...(itemCode === undefined ? {} : { itemCode }) };
    }),
  };
}

const viewOf = (requestRef: string, outcome: "completed" | "failed", recordedAt: Date): RecordedItemSetupReport => ({
  requestRef,
  outcome,
  recordedAt: recordedAt.toISOString(),
});
