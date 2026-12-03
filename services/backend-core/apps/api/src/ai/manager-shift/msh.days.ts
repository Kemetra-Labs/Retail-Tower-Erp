/**
 * RT-1696 — the store-local day of a closes list (amendment §4, owner decision O-S4): "a shift of
 * date D" is a close whose `closedAt` falls in the store-local calendar day D, in the store's own
 * `stores.timezone`. `today` and `yesterday` are resolved against the database clock in that zone.
 *
 * The window is computed in SQL (Postgres owns the IANA zone rules), never in JS. A store that is not
 * live in the tenant has no window (null): the caller answers the non-disclosing 404.
 */
import { Inject, Injectable } from "@nestjs/common";
import { runWithTenantContext } from "@data-pulse-2/db";
import type { Pool } from "pg";

import { PG_POOL } from "../../database";
import { liveStoreTimezone } from "../../stores";
import type { DateRef } from "./msh.request";

export interface StoreDay {
  /** The store-local calendar date, `YYYY-MM-DD`. */
  readonly localDate: string;
  /** RFC 3339 UTC: the local day's start, inclusive (the list's `closedFrom`). */
  readonly from: string;
  /** RFC 3339 UTC: the next local day's start, exclusive (the list's `closedTo`). */
  readonly to: string;
}

const UTC = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;

const DAY_SQL = `
  WITH d AS (
    SELECT CASE $2::text
             WHEN 'today' THEN (now() AT TIME ZONE $1::text)::date
             WHEN 'yesterday' THEN (now() AT TIME ZONE $1::text)::date - 1
             ELSE $3::date
           END AS day
  )
  SELECT to_char(day, 'YYYY-MM-DD') AS local_date,
         to_char((day::timestamp AT TIME ZONE $1::text) AT TIME ZONE 'UTC', ${UTC}) AS from_at,
         to_char(((day + 1)::timestamp AT TIME ZONE $1::text) AT TIME ZONE 'UTC', ${UTC}) AS to_at
    FROM d`;

@Injectable()
export class MshStoreDays {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** The store-local day `dateRef` names at `storeId`, or null when the store is not live in the tenant. */
  async windowOf(tenantId: string, storeId: string, dateRef: DateRef): Promise<StoreDay | null> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      const timezone = await liveStoreTimezone(client, tenantId, storeId);
      if (timezone === null) return null;
      const kind = typeof dateRef === "string" ? dateRef : "date";
      const date = typeof dateRef === "string" ? null : dateRef.date;
      const r = await client.query<{ local_date: string; from_at: string; to_at: string }>(DAY_SQL, [timezone, kind, date]);
      const row = r.rows[0];
      return row === undefined ? null : { localDate: row.local_date, from: row.from_at, to: row.to_at };
    });
  }
}

/** What the evidence builder needs of the day window (the evaluation fakes it). */
export type StoreDays = Pick<MshStoreDays, "windowOf">;
