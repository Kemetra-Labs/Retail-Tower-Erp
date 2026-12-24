/**
 * What a person sees of the approval requests, and who may decide on them: Jira RTV-28, RTV-46.
 *
 * The answers come from people's own active memberships at this moment. A request can belong to a store that was deleted
 * since: goods on the way to it must still be closable. For such a store only access to every store counts.
 */
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';

import { storeDeciders, tenantDeciders, type StoreDecider } from '../../memberships';
import { INVENTORY_STORE_DIRECTORY, type InventoryStoreDirectory } from '../inventory-store-directory.port';
import { SUPPLIER_RETURN_REQUESTS, type SupplierReturnRequests } from '../supplier-return-requests.port';
import type { RequestCaller } from './approval-request';
import { roleOf } from './write-off-evidence';
import { isSenior } from './write-off-limit.rules';
import { toRequestBodies, type WriteOffRequestBody } from './write-off-request.projection';
import { findRequest, requestBlocks, waitingSummary, type BlockRow, type RequestReader, type RequestRow, type WaitingSummary } from './write-off-request.store';

@Injectable()
export class ApprovalRequestReads {
  constructor(
    @Inject(INVENTORY_STORE_DIRECTORY) private readonly directory: InventoryStoreDirectory,
    @Inject(SUPPLIER_RETURN_REQUESTS) private readonly returns: SupplierReturnRequests,
  ) {}

  /** What the caller sees in `storeIds` (null: every store), by their own membership role. */
  async reader(client: PoolClient, caller: RequestCaller, storeIds: readonly string[] | null): Promise<RequestReader> {
    const { tenantId, userId } = caller;
    const people = await tenantDeciders(client, tenantId);
    const role = roleOf(people, userId);
    const reachesAll = people.some((p) => p.userId === userId.toLowerCase() && p.reachesAll);
    return {
      tenantId,
      userId,
      storeIds,
      isSenior: isSenior(role),
      isDecider: role !== null,
      seniorIds: people.filter((p) => isSenior(p.roleCode)).map((p) => p.userId),
      decidesAt: reachesAll ? null : await this.liveAmong(client, tenantId, storeIds),
    };
  }

  /** Who may decide in each of `storeIds`, by store id (lower case). */
  async deciders(
    client: PoolClient,
    tenantId: string,
    storeIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly StoreDecider[]>> {
    const people = await storeDeciders(client, tenantId, storeIds);
    const live = new Set(await this.liveAmong(client, tenantId, storeIds));
    return new Map(
      [...people].map(([id, deciders]) => [
        id,
        live.has(id) ? deciders : deciders.map((d) => ({ ...d, reachesStore: d.reachesAll })),
      ]),
    );
  }

  /** The request for this caller; 404 when they may not see it. The caller has checked the store. */
  async body(client: PoolClient, caller: RequestCaller, storeId: string, requestId: string): Promise<WriteOffRequestBody> {
    const row = await findRequest(client, await this.reader(client, caller, [storeId]), storeId, requestId);
    if (!row) throw new NotFoundException('Not Found');
    return (await this.bodies(client, caller, [row]))[0]!;
  }

  /** Project `requests` for one caller, with everything needed to decide without opening each one. */
  async bodies(client: PoolClient, caller: RequestCaller, requests: readonly RequestRow[]): Promise<WriteOffRequestBody[]> {
    const { tenantId } = caller;
    const waiting = requests.filter((r) => r.state === 'pending');
    const returns = requests.filter((r) => r.kind === 'supplier_return').map((r) => r.id);
    return await toRequestBodies(client, caller, requests, {
      blocks: await this.blocks(client, tenantId, waiting),
      deciders: await this.deciders(client, tenantId, [...new Set(requests.map((r) => r.storeId))]),
      returns: returns.length === 0 ? new Map() : await this.returns.details(client, tenantId, returns),
    });
  }

  /** The waiting numbers for the reader; a return that is no longer possible counts as blocked. */
  async summary(client: PoolClient, reader: RequestReader): Promise<Omit<WaitingSummary, 'unblockedReturnIds'>> {
    const { unblockedReturnIds, ...counts } = await waitingSummary(client, reader);
    if (unblockedReturnIds.length === 0) return counts;
    const refused = await this.returns.refused(client, reader.tenantId, unblockedReturnIds);
    return { ...counts, blockedCount: counts.blockedCount + refused.length };
  }

  private async blocks(client: PoolClient, tenantId: string, waiting: readonly RequestRow[]): Promise<BlockRow[]> {
    const returns = waiting.filter((r) => r.kind === 'supplier_return').map((r) => r.id);
    const refused = returns.length === 0 ? [] : await this.returns.refused(client, tenantId, returns);
    const own = await requestBlocks(client, waiting.map((r) => r.id));
    return [...own, ...refused.map((requestId) => ({ requestId, lineNo: null, cause: 'return_no_longer_possible' as const }))];
  }

  private async liveAmong(client: PoolClient, tenantId: string, storeIds: readonly string[] | null): Promise<readonly string[]> {
    const live = await this.directory.stockHoldingStoreIds(client, tenantId);
    if (storeIds === null) return live;
    const asked = new Set(storeIds.map((id) => id.toLowerCase()));
    return live.filter((id) => asked.has(id));
  }
}
