/**
 * RTV-111: erp-sync's answer to the pos-shifts port `SHIFT_DRAWER_POSTINGS`, on the cash-up's own client and transaction.
 */
import type { PoolClient } from "pg";

import type { DrawerCashFactRef, ShiftDrawerPostings } from "../../pos-shifts";
import { latestBooksStart } from "../books-cutover/books-start.store";
import { insertPostingIntentOnce } from "../erpnext-posting/posting-intent-insert";
import { DRAWER_CASH_KIND, DRAWER_CASH_SOURCE_SYSTEM, drawerCashExternalId, drawerCashSource } from "./drawer-cash-work-item";
import { readPostingSwitch } from "../posting-switch";

/** The exact list of the partial unique index of migration 0187. A code constant, never caller input. */
const DRAWER_CASH_KINDS_SQL = "('drawer_cash')";

export class ErpShiftDrawerPostings implements ShiftDrawerPostings {
  constructor(private readonly postingAllowed: boolean) {}

  /** The books start date once the tenant's switch is on: a shift of an earlier day belongs to the opening balances. */
  async postsFrom(client: PoolClient, tenantId: string): Promise<string | null> {
    if (!this.postingAllowed) return null;
    if ((await readPostingSwitch(client, "tenant_drawer_cash_settings", tenantId))?.enabled !== true) return null;
    return this.booksStart(client, tenantId);
  }

  async booksStart(client: PoolClient, tenantId: string): Promise<string | null> {
    return (await latestBooksStart(client, tenantId))?.startDate ?? null;
  }

  async record(client: PoolClient, tenantId: string, ref: DrawerCashFactRef): Promise<void> {
    const source = await drawerCashSource(client, ref);
    if (source === null) throw new Error(`drawer cash ${ref.fact} ${ref.id} was not stored to post`);
    const intent = await insertPostingIntentOnce(client, DRAWER_CASH_KINDS_SQL, "DrawerCashPosting", {
      tenantId,
      storeId: source.storeId,
      kind: DRAWER_CASH_KIND,
      sourceRefId: ref.id,
      sourceSystem: DRAWER_CASH_SOURCE_SYSTEM,
      externalId: drawerCashExternalId(ref),
      payloadHash: source.payloadHash,
    });
    // Only a first record calls this, so an existing row is a defect, never a retry.
    if (!intent.fresh) throw new Error(`drawer cash ${ref.fact} ${ref.id} already has a posting row`);
  }
}
