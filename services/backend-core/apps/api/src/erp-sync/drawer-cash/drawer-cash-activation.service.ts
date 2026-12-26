/**
 * The tenant's drawer cash posting switch (RTV-111; see `posting-switch.ts`). Each change writes the audit row
 * `drawer_cash.posting.update`.
 *
 * It decides NEW shifts: each stores a yes or no when its open is recorded and keeps it. So switching off is always
 * allowed and strands nothing (an open shift that posts finishes posting), and switching on touches no recorded shift.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { Pool } from "pg";

import { MembershipRepository } from "../../context";
import { PG_POOL } from "../../database";
import { TenantPostingSwitchService, type PostingSwitchCaller } from "../posting-switch";
import { DRAWER_CASH_KIND } from "./drawer-cash-work-item";
import { DRAWER_CASH_POSTING } from "./drawer-cash.settings";

export type DrawerCashCaller = PostingSwitchCaller;

@Injectable()
export class DrawerCashActivationService extends TenantPostingSwitchService {
  constructor(
    @Inject(PG_POOL) pool: Pool,
    memberships: MembershipRepository,
    @Inject(DRAWER_CASH_POSTING) postingAllowed: boolean,
  ) {
    super(pool, memberships, postingAllowed, {
      table: "tenant_drawer_cash_settings",
      kind: DRAWER_CASH_KIND,
      auditAction: "drawer_cash.posting.update",
      unmetCode: "drawer_cash_posting_readiness_unmet",
      unmetMessage: "Drawer cash posting cannot be switched on yet.",
    });
  }
}
