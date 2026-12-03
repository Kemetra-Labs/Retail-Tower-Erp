/**
 * LostDemandService — RT-1695: the W1 lost-demand record (decision record RT-1646 §3–§6;
 * `catalog/lost-demand.yaml` 1.0.0-draft; table `lost_demand_events`, 0151).
 *
 * Capture (`posCaptureLostDemand`), in this order:
 *   1. the description screen (`pii-screen.ts`) → 422 `pii_suspected`, before any read; the value is never logged;
 *   2. in one tenant transaction with `app.current_store` pinned to the principal's store:
 *      a. an event already recorded under the same `client_event_id` → returned as is (durable dedup, 200);
 *      b. a `product` subject must be an active tenant product the store resolves as active (the read-down's
 *         Tenant ⊕ Store Override rule, `readStoreProductTracking`) → else 422 `product_not_available`;
 *      c. the daily cap: at most {@link LOST_DEMAND_DAILY_CAP} accepted events per store per business day, counted
 *         under an advisory lock → else 429 `daily_cap_reached`;
 *      d. the INSERT (`ON CONFLICT DO NOTHING`; a concurrent first write is read back and returned as recorded).
 *   Tenant, store, terminal and operator come from the principal only. Nothing is written to `unknown_items` (Q1).
 *
 * Summary (`consoleGetLostDemandSummary`): the operator-surface store scope (`callerStoreScope`: owner and
 * tenant_admin by membership, store_manager narrowed to the active store); a `store_id` outside it, or not of the
 * tenant, is the non-disclosing 404. The scope is applied to the 0151 RLS store sentinel with
 * `applyListStoreScope` (the unknown-items list rule). Counts only, from one statement (one snapshot); `asOf` is
 * read after it.
 */
import { HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";

import { PG_POOL } from "../../database";
import { callerStoreScope, MembershipRepository, type ResolvedContext, type StoreScope } from "../../context";
import { pinOverrideStore } from "../store-resolution/store-product-resolution";
import { readStoreProductTracking } from "../store-resolution/store-product-tracking";
import { applyListStoreScope } from "../unknown-items/unknown-item-store-scope";
import type { CaptureLostDemandBody, LostDemandSummaryQuery } from "./lost-demand.dto";
import { findEvent, insertEvent, lockAndCountDay, readSummary, type LostDemandEventRow } from "./lost-demand.repository";
import { shapeSummary, type LostDemandSummary } from "./lost-demand.summary";
import { screenDescription } from "./pii-screen";

/** Record §5 / Q3: the most accepted events per store per business day. Beyond it: 429 `daily_cap_reached`. */
export const LOST_DEMAND_DAILY_CAP = 500;

/** The principal of a capture: every id comes from the authenticated POS operator, never from the body. */
export interface CapturePrincipal {
  readonly tenantId: string;
  readonly storeId: string;
  readonly terminalId: string;
  readonly operatorId: string;
}

export interface CaptureOutcome {
  /** `created`: written now (201). `recorded`: the `client_event_id` already had an event (200). */
  readonly kind: "created" | "recorded";
  readonly event: LostDemandEventRow;
}

const NOT_FOUND = { code: "not_found", message: "Not Found" };

function piiSuspected(): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: "pii_suspected",
    message: "The description may hold customer details; remove any phone number or name.",
  });
}

/** The normalised description of a `text` subject (or null); throws 422 `pii_suspected` without the value. */
function screenedDescription(body: CaptureLostDemandBody): string | null {
  if (body.description === undefined || body.description === null) return null;
  const verdict = screenDescription(body.description);
  if (!verdict.ok) throw piiSuspected();
  return verdict.value;
}


@Injectable()
export class LostDemandService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly memberships: MembershipRepository,
  ) {}

  async capture(principal: CapturePrincipal, body: CaptureLostDemandBody): Promise<CaptureOutcome> {
    const description = screenedDescription(body);
    return runWithTenantContext(this.pool, { tenantId: principal.tenantId, isPlatformAdmin: false }, async (client) => {
      await pinOverrideStore(client, principal.storeId);
      const key = { tenantId: principal.tenantId, storeId: principal.storeId, clientEventId: body.client_event_id };
      const recorded = await findEvent(client, key);
      if (recorded) return { kind: "recorded", event: recorded };

      if (body.product_id) {
        const product = await readStoreProductTracking(client, { ...principal, productId: body.product_id });
        if (!product?.sellable_at_store) {
          throw new UnprocessableEntityException({
            code: "product_not_available",
            message: "The product is not an active product of this store.",
          });
        }
      }

      const accepted = await lockAndCountDay(client, { ...principal, businessDay: body.business_day });
      if (accepted >= LOST_DEMAND_DAILY_CAP) {
        throw new HttpException({ code: "daily_cap_reached", message: "The store's lost-demand events for this day are full." }, 429);
      }

      const created = await insertEvent(client, {
        id: randomUUID(),
        tenantId: principal.tenantId,
        storeId: principal.storeId,
        clientEventId: body.client_event_id,
        terminalId: principal.terminalId,
        operatorId: principal.operatorId,
        reason: body.reason,
        itemKind: body.item_kind,
        productId: body.product_id ?? null,
        barcode: body.barcode ?? null,
        description,
        quantityRequested: body.quantity_requested,
        businessDay: body.business_day,
        capturedAt: body.captured_at,
      });
      if (created) return { kind: "created", event: created };
      const raced = await findEvent(client, key);
      if (!raced) throw new Error("lost-demand capture: the conflicting event is not visible");
      return { kind: "recorded", event: raced };
    });
  }

  async summary(input: {
    readonly tenantId: string;
    readonly context: ResolvedContext;
    readonly query: LostDemandSummaryQuery;
  }): Promise<LostDemandSummary> {
    const { tenantId, query } = input;
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      const callerScope = await callerStoreScope(client, this.memberships, { tenantId, context: input.context });
      const scope = query.store_id ? await this.narrowToStore(client, tenantId, callerScope, query.store_id) : callerScope;
      const storeIds = await applyListStoreScope(client, scope);
      const read = await readSummary(client, {
        tenantId,
        from: query.from,
        to: query.to,
        storeIds,
        reason: query.reason ?? null,
        groupBy: query.group_by,
        rowLimit: query.limit + 1,
      });
      return shapeSummary({
        from: query.from,
        to: query.to,
        groupBy: query.group_by,
        limit: query.limit,
        storeCount: Number(read.totals.stores),
        asOf: new Date(),
        totals: read.totals,
        groups: read.groups,
      });
    });
  }

  /**
   * The scope narrowed to `storeId`, or the non-disclosing 404 when that store is outside it, deleted or not of the
   * tenant. A tenant-wide caller is checked through the `context` port (no `stores` import: RT-1454 cycles).
   */
  private async narrowToStore(
    client: PoolClient,
    tenantId: string,
    scope: StoreScope,
    storeId: string,
  ): Promise<StoreScope> {
    const inScope =
      scope.kind === "tenant"
        ? (await this.memberships.findStoreSummary(storeId, tenantId, client)) !== null
        : scope.storeIds.includes(storeId);
    if (!inScope) throw new NotFoundException(NOT_FOUND);
    return { kind: "stores", storeIds: [storeId] };
  }
}
