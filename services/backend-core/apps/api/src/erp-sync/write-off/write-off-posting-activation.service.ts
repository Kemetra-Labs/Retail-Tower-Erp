/**
 * The tenant's write-off posting switch (RTV-32; see `posting-switch.ts`). Each change writes the audit row
 * `write_off_posting.update`.
 *
 * It decides new movements only, so switching off strands nothing and switching on touches nothing recorded before.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { Pool } from "pg";

import { MembershipRepository } from "../../context";
import { PG_POOL } from "../../database";
import { TenantPostingSwitchService } from "../posting-switch";
import { WRITE_OFF_KIND } from "./write-off-work-item";
import { WRITE_OFF_POSTING } from "./write-off-posting.settings";

@Injectable()
export class WriteOffPostingActivationService extends TenantPostingSwitchService {
  constructor(
    @Inject(PG_POOL) pool: Pool,
    memberships: MembershipRepository,
    @Inject(WRITE_OFF_POSTING) postingAllowed: boolean,
  ) {
    super(pool, memberships, postingAllowed, {
      table: "tenant_write_off_posting_settings",
      kind: WRITE_OFF_KIND,
      auditAction: "write_off_posting.update",
      unmetCode: "write_off_posting_readiness_unmet",
      unmetMessage: "Write-off posting cannot be switched on yet.",
    });
  }
}
