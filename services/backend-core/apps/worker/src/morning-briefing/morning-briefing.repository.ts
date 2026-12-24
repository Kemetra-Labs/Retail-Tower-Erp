/**
 * RTV-83 — Postgres side of the morning summary email.
 *
 * This file's SQL names only its own two tables. Tenants, memberships, stores and addresses go through
 * the owning modules' worker ports; the figures are `@data-pulse-2/db`'s `readStoreDays`, the same read
 * the Console's unusual results use. Every statement runs under ONE tenant's own context.
 *
 * A (tenant, user, local date) delivery is CLAIMED before the provider is called, so a person gets at
 * most one summary a day. Only a `failed` row (nothing was sent) is claimed again, up to
 * `BRIEFING_MAX_ATTEMPTS` times. A row stuck at `claimed` (the process died in between) is never sent.
 */
import { readStoreDays, type StoreDay } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";

import { liveUserEmails } from "../auth";
import { briefingStoreScope } from "../memberships";
import { activeStoreZones } from "../stores";
import { isTenantActive, listAllTenantIds, tenantName, TenantSweepRepository } from "../tenants";
import type { BriefingLocale } from "./morning-briefing.template";

const BRIEFING_MAX_ATTEMPTS = 3;

export interface Subscriber {
  readonly userId: string;
  readonly locale: BriefingLocale;
}

/** What one email is made from, read at send time. */
export interface BriefingSource {
  readonly email: string;
  readonly tenantName: string;
  readonly days: readonly StoreDay[];
}

export interface MorningBriefingRepository {
  listTenantIds(): Promise<string[]>;
  /** The members who turned the email on; none for a suspended or deleted tenant. */
  listSubscribers(tenantId: string): Promise<Subscriber[]>;
  /** The zones of the stores this member may read now; empty when they may receive nothing. */
  storeZones(tenantId: string, userId: string): Promise<string[]>;
  /** The delivery id to send under, or null when today's is taken or given up. */
  claim(tenantId: string, userId: string, localDate: string): Promise<string | null>;
  /** Read again after the claim: access, address and figures. Null: send nothing. */
  source(tenantId: string, userId: string, at: Date): Promise<BriefingSource | null>;
  markSent(tenantId: string, deliveryId: string): Promise<void>;
  markFailed(tenantId: string, deliveryId: string, errorClass: string): Promise<void>;
}

export class PgMorningBriefingRepository extends TenantSweepRepository implements MorningBriefingRepository {
  listTenantIds(): Promise<string[]> {
    return listAllTenantIds(this.pool);
  }

  listSubscribers(tenantId: string): Promise<Subscriber[]> {
    return this.inTenant(tenantId, async (client) => {
      if (!(await isTenantActive(client, tenantId))) return [];
      const r = await client.query<{ user_id: string; locale: BriefingLocale }>(
        `SELECT user_id::text, locale FROM morning_briefing_subscriptions
          WHERE tenant_id = $1 AND enabled ORDER BY user_id`,
        [tenantId],
      );
      return r.rows.map((row) => ({ userId: row.user_id, locale: row.locale }));
    });
  }

  storeZones(tenantId: string, userId: string): Promise<string[]> {
    return this.inTenant(tenantId, async (client) => {
      const scope = await briefingStoreScope(client, tenantId, userId);
      return scope === null ? [] : await activeStoreZones(client, tenantId, scope.storeIds);
    });
  }

  claim(tenantId: string, userId: string, localDate: string): Promise<string | null> {
    return this.inTenant(tenantId, async (client) => {
      const r = await client.query<{ id: string }>(
        `INSERT INTO morning_briefing_deliveries AS d (id, tenant_id, user_id, local_date, status)
         VALUES ($1, $2, $3, $4, 'claimed')
         ON CONFLICT (tenant_id, user_id, local_date) DO UPDATE
            SET status = 'claimed', attempts = d.attempts + 1, claimed_at = now()
          WHERE d.status = 'failed' AND d.attempts < ${BRIEFING_MAX_ATTEMPTS}
         RETURNING id`,
        [newId(), tenantId, userId, localDate],
      );
      return r.rows[0]?.id ?? null;
    });
  }

  source(tenantId: string, userId: string, at: Date): Promise<BriefingSource | null> {
    return this.inTenant(tenantId, async (client) => {
      if (!(await isTenantActive(client, tenantId))) return null;
      const scope = await briefingStoreScope(client, tenantId, userId);
      if (scope === null) return null;
      const [address] = await liveUserEmails(client, [userId]);
      if (address === undefined) return null;
      const days = await readStoreDays(client, { tenantId, storeIds: scope.storeIds, at });
      if (days.length === 0) return null;
      return { email: address.email, tenantName: await tenantName(client, tenantId), days };
    });
  }

  markSent(tenantId: string, deliveryId: string): Promise<void> {
    return this.inTenant(tenantId, async (client) => {
      await client.query(
        `UPDATE morning_briefing_deliveries SET status = 'sent', sent_at = now(), last_error_class = NULL
          WHERE tenant_id = $1 AND id = $2 AND status = 'claimed'`,
        [tenantId, deliveryId],
      );
    });
  }

  markFailed(tenantId: string, deliveryId: string, errorClass: string): Promise<void> {
    return this.inTenant(tenantId, async (client) => {
      await client.query(
        `UPDATE morning_briefing_deliveries SET status = 'failed', last_error_class = $3
          WHERE tenant_id = $1 AND id = $2 AND status = 'claimed'`,
        [tenantId, deliveryId, errorClass],
      );
    });
  }
}

/** Without a database (unit boots) the sweep finds nobody. */
export class NoOpMorningBriefingRepository implements MorningBriefingRepository {
  listTenantIds = (): Promise<string[]> => Promise.resolve([]);
  listSubscribers = (): Promise<Subscriber[]> => Promise.resolve([]);
  storeZones = (): Promise<string[]> => Promise.resolve([]);
  claim = (): Promise<string | null> => Promise.resolve(null);
  source = (): Promise<BriefingSource | null> => Promise.resolve(null);
  markSent = (): Promise<void> => Promise.resolve();
  markFailed = (): Promise<void> => Promise.resolve();
}
