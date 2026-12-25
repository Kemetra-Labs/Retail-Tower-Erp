/**
 * ItemSetupConsoleService — RTV-147: the owner's side of `console-item-setup.openapi.yaml` 1.0.0-draft, and the platform's
 * approval of creation.
 *
 * Three steps: `off` (the default; nothing happens), `check` (the Connector only looks, and the owner sees what it would
 * do), `create`. The owner sets the first two. Only a platform admin's approval turns creation on, after a look has
 * answered, and the database refuses it in any other transaction (0192). Every change writes its audit row in its own
 * transaction.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import { insertAuditRowInTransaction } from "../../audit";
import type { Principal } from "../../auth";
import { decodeOpaque, encodeOpaque, InvalidCursorError } from "../../common/cursor/opaque-cursor";
import { maxCodePoints } from "../../common/text-validation";
import { PG_POOL } from "../../database";
import { MembershipRepository } from "../../context";
import { INVENTORY_STORE_DIRECTORY, type InventoryStoreDirectory } from "../../inventory";
import { StaffCaller, withStaffTenantCtx } from "../../platform-support-sessions";
import { tenantNameAndStatus } from "../../tenants";
import { PAGE_SIZE_DEFAULT, type ItemSetupStatus, type ListQuery } from "./dto/item-setup-console.dto";
import type { FoundItem, NeedsDecisionReason } from "./item-setup.rules";
import {
  inTenant,
  anyAnswer,
  countMarks,
  listProducts,
  lockItemSetup,
  newestReport,
  readSetting,
  recordPersonsWish,
  writeSetting,
  type ItemSetupMode,
  type ListedProduct,
  type Mark,
  type ProductScope,
} from "./item-setup.store";

export interface ItemSetupBody {
  readonly mode: ItemSetupMode;
  readonly creationApprovedAt: string | null;
  readonly lastReport: { readonly at: string; readonly outcome: "completed" | "failed"; readonly failureCode: string | null } | null;
  readonly counts: { readonly waiting: number; readonly ready: number; readonly suggested: number; readonly linked: number; readonly needsDecision: number };
  readonly reasons: readonly { readonly reason: NeedsDecisionReason; readonly count: number }[];
}

export interface ItemSetupProductBody {
  readonly productId: string;
  readonly name: string;
  readonly status: ItemSetupStatus;
  readonly reason: NeedsDecisionReason | null;
  readonly itemCode: string | null;
  readonly units: readonly string[];
  readonly chosenUnit: string | null;
  readonly foundItems: readonly FoundItem[];
  readonly checkedAt: string | null;
}

export interface CreationApprovalBody {
  readonly mode: ItemSetupMode;
  readonly creationApprovedAt: string | null;
}

export interface Actor {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
}

/** One of the named products is not a live product of the tenant, or the tenant does not exist. */
export class ItemSetupUnknownError extends Error {}
/** Creation can be approved only from `check`, after an answer. */
export class ItemSetupCheckFirstError extends Error {}
export class InvalidItemSetupCursorError extends InvalidCursorError {}

const NEEDS = "needs:";
const CursorSchema = z
  .object({ k: z.literal("item_setup"), t: z.string().uuid(), n: z.string().min(1).superRefine(maxCodePoints(500)), i: z.string().uuid() })
  .strict();

@Injectable()
export class ItemSetupConsoleService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(INVENTORY_STORE_DIRECTORY) private readonly stores: InventoryStoreDirectory,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  read(tenantId: string): Promise<ItemSetupBody> {
    return inTenant(this.pool, tenantId, (client) => this.body(client, tenantId));
  }

  async list(tenantId: string, query: ListQuery): Promise<{ items: ItemSetupProductBody[]; nextCursor: string | null }> {
    const after = query.cursor === undefined ? null : decodeCursor(tenantId, query.cursor);
    const limit = query.page_size ?? PAGE_SIZE_DEFAULT;
    const rows = await inTenant(this.pool, tenantId, async (client) =>
      listProducts(client, await this.scope(client, tenantId), { marks: marksOf(query), after, limit: limit + 1 }),
    );
    const items = rows.slice(0, limit);
    const last = items[items.length - 1];
    const nextCursor =
      rows.length > limit && last !== undefined
        ? encodeOpaque({ k: "item_setup", t: tenantId.toLowerCase(), n: last.name, i: last.id })
        : null;
    return { items: items.map(productBody), nextCursor };
  }

  /** The owner's own choice. From `create`, either value also withdraws the approval. */
  setMode(actor: Actor, mode: "off" | "check"): Promise<ItemSetupBody> {
    return inTenant(this.pool, actor.tenantId, async (client) => {
      await this.changeMode(client, actor, mode);
      return this.body(client, actor.tenantId);
    });
  }

  askAgain(actor: Actor, productIds: readonly string[]): Promise<void> {
    return this.wish(actor, productIds, null);
  }

  chooseUnit(actor: Actor, productIds: readonly string[], unit: string): Promise<void> {
    return this.wish(actor, productIds, unit);
  }

  /** The platform admin's approval, or its withdrawal, for any tenant; through the door for checked staff only. */
  async approveCreation(
    input: { readonly principal: Principal | undefined; readonly tenantId: string; readonly requestId: string | null },
    approved: boolean,
  ): Promise<CreationApprovalBody> {
    const staff = await StaffCaller.check(this.memberships, input.principal);
    const actor: Actor = { tenantId: input.tenantId, actorUserId: staff.userId, requestId: input.requestId };
    return withStaffTenantCtx(this.pool, staff, actor.tenantId, async (client) => {
      if ((await tenantNameAndStatus(client, actor.tenantId)) === null) throw new ItemSetupUnknownError();
      await lockItemSetup(client, actor.tenantId);
      const { mode } = await readSetting(client, actor.tenantId);
      if (approved && mode !== "create") {
        if (mode !== "check" || !(await anyAnswer(client, actor.tenantId))) throw new ItemSetupCheckFirstError();
        await this.changeMode(client, actor, "create");
      }
      if (!approved && mode === "create") await this.changeMode(client, actor, "check");
      const setting = await readSetting(client, actor.tenantId);
      return { mode: setting.mode, creationApprovedAt: setting.approvedAt?.toISOString() ?? null };
    });
  }

  private async changeMode(client: PoolClient, actor: Actor, mode: ItemSetupMode): Promise<void> {
    await lockItemSetup(client, actor.tenantId);
    const before = await readSetting(client, actor.tenantId);
    if (before.mode === mode) return;
    await writeSetting(client, actor.tenantId, mode, actor.actorUserId);
    await this.audit(client, actor, "erpnext_item_setup.mode_changed", actor.tenantId, { from: before.mode, to: mode });
  }

  private wish(actor: Actor, productIds: readonly string[], unit: string | null): Promise<void> {
    return inTenant(this.pool, actor.tenantId, async (client) => {
      await lockItemSetup(client, actor.tenantId);
      if (!(await recordPersonsWish(client, { tenantId: actor.tenantId, productIds, actor: actor.actorUserId, unit }))) {
        throw new ItemSetupUnknownError();
      }
      const action = unit === null ? "erpnext_item_setup.asked_again" : "erpnext_item_setup.unit_chosen";
      await this.audit(client, actor, action, actor.tenantId, { product_ids: productIds, ...(unit === null ? {} : { unit }) });
    });
  }

  private async body(client: PoolClient, tenantId: string): Promise<ItemSetupBody> {
    const setting = await readSetting(client, tenantId);
    const last = await newestReport(client, tenantId);
    const marks = await countMarks(client, await this.scope(client, tenantId));
    const reasons = [...marks].filter(([mark]) => mark.startsWith(NEEDS)).map(([mark, count]) => ({ reason: reasonOf(mark)!, count }));
    return {
      mode: setting.mode,
      creationApprovedAt: setting.approvedAt?.toISOString() ?? null,
      lastReport: last === null ? null : { ...last, at: last.at.toISOString() },
      counts: {
        waiting: marks.get("waiting") ?? 0,
        ready: marks.get("ready") ?? 0,
        suggested: marks.get("suggested") ?? 0,
        linked: marks.get("linked") ?? 0,
        needsDecision: reasons.reduce((sum, r) => sum + r.count, 0),
      },
      reasons,
    };
  }

  private async scope(client: PoolClient, tenantId: string): Promise<ProductScope> {
    return { tenantId, storeIds: await this.stores.stockHoldingStoreIds(client, tenantId) };
  }

  private audit(client: PoolClient, actor: Actor, action: string, targetId: string, metadata: Record<string, unknown>): Promise<void> {
    return insertAuditRowInTransaction(client, { ...actor, storeId: null, action, targetType: "erpnext_item_setup", targetId, metadata });
  }
}

const reasonOf = (mark: Mark): NeedsDecisionReason | null =>
  mark.startsWith(NEEDS) ? (mark.slice(NEEDS.length) as NeedsDecisionReason) : null;

/** The marks a query asks for, as a LIKE pattern; an underscore in a mark matches itself. */
function marksOf(query: ListQuery): string | null {
  if (query.status === undefined) return null;
  return query.status === "needs_decision" ? `${NEEDS}${query.reason ?? "%"}` : query.status;
}

function decodeCursor(tenantId: string, cursor: string): { readonly name: string; readonly id: string } {
  const parsed = decodeOpaque(cursor, CursorSchema, () => new InvalidItemSetupCursorError());
  if (parsed.t !== tenantId.toLowerCase() || parsed.n.includes("\u0000")) throw new InvalidItemSetupCursorError();
  return { name: parsed.n, id: parsed.i };
}

function productBody(p: ListedProduct): ItemSetupProductBody {
  const reason = reasonOf(p.mark);
  return {
    productId: p.id,
    name: p.name,
    status: reason === null ? (p.mark as ItemSetupStatus) : "needs_decision",
    reason,
    itemCode: p.itemRef,
    units: p.units ?? [],
    chosenUnit: p.chosenUnit,
    foundItems: p.candidates ?? [],
    checkedAt: p.checkedAt?.toISOString() ?? null,
  };
}
