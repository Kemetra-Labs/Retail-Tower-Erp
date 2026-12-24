/**
 * Store and ERPNext site keep the same local time — Jira RTV-44.
 *
 * The Connector posts a sale on its business date, which Backend-Core took in the STORE's zone, and the count at the cut
 * in the SITE's zone. Where the two local dates differ, ERPNext orders a sale and the count differently from how they
 * happened, and its stock ends wrong. So Count Sessions are switched on, cut and approved only while both keep the same
 * local time. Everything here FAILS CLOSED, and all time tests use the database clock.
 *
 *   - Same zone = equal local time from 26 hours before to 26 hours after the moment asked about, not equal names: only a
 *     document that close to the cut can change sides, because no two zones are further apart.
 *   - After either zone changed, a cut waits 26 hours: documents dated under the old zone may still sit on the wrong side
 *     of it. The first report of a site's zone counts as a change, because what it was before is not known.
 *   - In the hour that repeats when summer time ends, ERPNext cannot tell the first pass from the second: no cut then.
 */
import { ConflictException } from '@nestjs/common';
import type { PoolClient } from 'pg';

import { latestConnectorEvidence } from '../../connector-health';
import type { DirectoryStoreZone, InventoryStoreDirectory } from '../inventory-store-directory.port';
import { CONNECTOR_HEARTBEAT_MAX_AGE_MS } from './count-readiness';
import {
  SITE_ZONE_UNREPORTED_MESSAGE,
  siteZoneUnrecognisedMessage,
  zonesDifferMessage,
  type SiteZone,
} from './count-timezone.messages';

export const WINDOW_HOURS = 26;
const WINDOW_MS = WINDOW_HOURS * 60 * 60 * 1000;

/**
 * Read the site's zone; also the database time it was judged at. A short name other than `UTC` is not known: PostgreSQL
 * reads `AT TIME ZONE 'EET'` as an abbreviation without summer time, while the ERPNext site does observe it.
 */
export async function readSiteZone(client: PoolClient, tenantId: string): Promise<{ readonly now: Date; readonly site: SiteZone }> {
  const e = await latestConnectorEvidence(client, tenantId);
  const r = await client.query<{ now: Date; known: boolean }>(
    `SELECT clock_timestamp() AS now, EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = $1 AND (name = 'UTC' OR name LIKE '%/%')) AS known`,
    [e.siteTimezone],
  );
  const { now, known } = r.rows[0]!;
  if (e.siteTimezone === null || e.siteTimezoneReportedAt === null || e.siteTimezoneSince === null) {
    return { now, site: { status: 'unreported' } };
  }
  if (now.getTime() - e.siteTimezoneReportedAt.getTime() > CONNECTOR_HEARTBEAT_MAX_AGE_MS) {
    return { now, site: { status: 'unreported' } };
  }
  if (!known) return { now, site: { status: 'unrecognised', name: e.siteTimezone } };
  return { now, site: { status: 'known', name: e.siteTimezone, since: e.siteTimezoneSince } };
}

/** Which of `zones` keep the same local time as `siteZone` around `at`. Every name must be known to PostgreSQL. */
export async function zonesMatching(client: PoolClient, zones: readonly string[], siteZone: string, at: Date): Promise<ReadonlySet<string>> {
  const r = await client.query<{ zone: string }>(
    `SELECT z.zone
       FROM unnest($1::text[]) AS z(zone)
      CROSS JOIN generate_series($3::timestamptz - make_interval(hours => $4), $3::timestamptz + make_interval(hours => $4),
                                 interval '30 minutes') AS t
      GROUP BY z.zone
     HAVING bool_and((t AT TIME ZONE z.zone) = (t AT TIME ZONE $2::text))`,
    [[...new Set(zones)], siteZone, at, WINDOW_HOURS],
  );
  return new Set(r.rows.map((row) => row.zone));
}

/** True when the local time of `at` occurs twice in `zone` (the clock was or will be set back). */
export async function isRepeatedHour(client: PoolClient, zone: string, at: Date): Promise<boolean> {
  const r = await client.query<{ repeated: boolean }>(
    `SELECT bool_or(($2::timestamptz + make_interval(mins => m)) AT TIME ZONE $1::text = $2::timestamptz AT TIME ZONE $1::text) AS repeated
       FROM generate_series(-180, 180, 30) AS m WHERE m <> 0`,
    [zone, at],
  );
  return r.rows[0]?.repeated === true;
}

/** Contract `CountTimezoneDetails.reason`. */
type CountTimezoneReason = 'site_zone_unreported' | 'site_zone_unrecognised' | 'zones_differ' | 'zone_changed' | 'clock_change_hour';

interface Refusal {
  readonly reason: CountTimezoneReason;
  readonly message: string;
  readonly siteTimezone: string | null;
  readonly retryAt?: Date;
}

/** The moment of a cut. `taken`: the cut exists already (approval). */
interface CutMoment {
  readonly at: Date;
  readonly taken: boolean;
}

/** Why a cut cannot stand, or null when it can. */
export async function refusalOf(
  client: PoolClient,
  store: DirectoryStoreZone,
  site: SiteZone,
  cut: CutMoment,
): Promise<Refusal | null> {
  if (site.status === 'unreported') {
    return { reason: 'site_zone_unreported', message: SITE_ZONE_UNREPORTED_MESSAGE, siteTimezone: null };
  }
  if (site.status === 'unrecognised') {
    return { reason: 'site_zone_unrecognised', message: siteZoneUnrecognisedMessage(site.name), siteTimezone: site.name };
  }
  if (!(await zonesMatching(client, [store.timezone], site.name, cut.at)).has(store.timezone)) {
    const fix = zonesDifferMessage(`Store ${store.name}`, store.timezone, site.name);
    return {
      reason: 'zones_differ',
      message: cut.taken ? `${fix} Cancel this count and start a new one then.` : fix,
      siteTimezone: site.name,
    };
  }
  const settledAt = new Date(Math.max(site.since.getTime(), store.timezoneChangedAt?.getTime() ?? 0) + WINDOW_MS);
  if (cut.at < settledAt) {
    const why = `The time zone of store ${store.name} or of the ERPNext site changed, or was first reported, less than ${WINDOW_HOURS} hours before the count, or after it.`;
    return {
      reason: 'zone_changed',
      message: cut.taken
        ? `${why} Cancel this count and start a new one after ${settledAt.toISOString()}.`
        : `${why} Counting is possible again after ${settledAt.toISOString()}.`,
      siteTimezone: site.name,
      retryAt: settledAt,
    };
  }
  if (!cut.taken && (await isRepeatedHour(client, site.name, cut.at))) {
    return {
      reason: 'clock_change_hour',
      message: 'The clock is set back now, so this hour occurs twice and ERPNext cannot order the count. Try again when the repeated hour is over.',
      siteTimezone: site.name,
    };
  }
  return null;
}

/**
 * Refuse a cut about to be stored at `cut.at`, or the approval of one that was taken then. The store row is read `FOR SHARE`: a zone
 * change holds it `FOR UPDATE`, so it cannot commit between this check and the caller's commit. Returns the site's zone.
 */
export async function assertSameLocalTime(
  client: PoolClient,
  directory: InventoryStoreDirectory,
  target: { readonly tenantId: string; readonly storeId: string },
  cut: CutMoment,
): Promise<string> {
  const store = await directory.lockStoreZone(client, target.tenantId, target.storeId);
  if (store === null) throw new Error('assertSameLocalTime: the store of a live count session is missing');
  const { site } = await readSiteZone(client, target.tenantId);
  const refusal = await refusalOf(client, store, site, cut);
  if (refusal === null) {
    if (site.status !== 'known') throw new Error('assertSameLocalTime: a site zone that is not known was not refused');
    return site.name;
  }
  throw new ConflictException({
    code: 'count_timezone_not_ready',
    message: refusal.message,
    details: {
      reason: refusal.reason,
      storeTimezone: store.timezone,
      siteTimezone: refusal.siteTimezone,
      retryAt: refusal.retryAt?.toISOString() ?? null,
    },
  });
}
