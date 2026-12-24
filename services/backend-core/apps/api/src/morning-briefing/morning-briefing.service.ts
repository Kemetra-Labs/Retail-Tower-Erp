/**
 * RTV-83 — a member's own choice to get the morning summary by email
 * (`morning-briefing.openapi.yaml`). The API only records the choice; the worker sends.
 *
 * Only a live membership as owner, tenant admin or store manager may choose: the worker sends to
 * nobody else, so a choice it would never honour is refused. A platform admin without a membership
 * is refused for the same reason.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import { morningBriefingEmailEnabled } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { MembershipRepository } from "../context";
import { PG_POOL } from "../database";

const RECIPIENT_ROLES: ReadonlySet<string> = new Set(["owner", "tenant_admin", "store_manager"]);

export type BriefingLocale = "en" | "ar";

export interface BriefingEmailPreference {
  readonly enabled: boolean;
  readonly locale: BriefingLocale;
  /** False while the sender is switched off: the choice is kept, and no email goes out. */
  readonly sending: boolean;
}

export class NotABriefingRecipientError extends Error {
  constructor() {
    super("not a member who may receive the morning summary");
    this.name = "NotABriefingRecipientError";
  }
}

interface Self {
  readonly tenantId: string;
  readonly userId: string;
}

@Injectable()
export class MorningBriefingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(MembershipRepository) private readonly memberships: MembershipRepository,
  ) {}

  read(self: Self): Promise<BriefingEmailPreference> {
    return this.asMember(self, async (client) => {
      const r = await client.query<{ enabled: boolean; locale: BriefingLocale }>(
        `SELECT enabled, locale FROM morning_briefing_subscriptions WHERE tenant_id = $1 AND user_id = $2`,
        [self.tenantId, self.userId],
      );
      const row = r.rows[0];
      return { enabled: row?.enabled ?? false, locale: row?.locale ?? "en", sending: morningBriefingEmailEnabled() };
    });
  }

  write(self: Self, choice: { readonly enabled: boolean; readonly locale: BriefingLocale }): Promise<BriefingEmailPreference> {
    return this.asMember(self, async (client) => {
      await client.query(
        `INSERT INTO morning_briefing_subscriptions (tenant_id, user_id, enabled, locale)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET enabled = $3, locale = $4, updated_at = now()`,
        [self.tenantId, self.userId, choice.enabled, choice.locale],
      );
      return { ...choice, sending: morningBriefingEmailEnabled() };
    });
  }

  private asMember<T>(self: Self, work: (client: PoolClient) => Promise<T>): Promise<T> {
    return runWithTenantContext(this.pool, { tenantId: self.tenantId, isPlatformAdmin: false }, async (client) => {
      const role = await this.memberships.findRoleCodeForUserInTenant(self.userId, self.tenantId, client);
      if (role === null || !RECIPIENT_ROLES.has(role)) throw new NotABriefingRecipientError();
      return await work(client);
    });
  }
}
