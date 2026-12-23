/**
 * RTV-20 B4 (spec 043 §4.1, §10.4) — the trusted clock's marks, sealed in the till database
 * (migration 0079), and the queue of clock incidents waiting for upload.
 *
 * The two failures `TrustedClockStore.load` tells apart:
 *  - cannot be read NOW (the database is busy or closed, safeStorage is not available): throws, and
 *    the clock asks again;
 *  - lost (never saved, a seal that cannot be opened, a body of another shape): null, and the clock
 *    trusts no time until the next server reading.
 *
 * A seal that could not be opened once may be readable at the next start, so its row is replaced only
 * by marks that hold a trusted time again, never by empty ones.
 *
 * Accepted limit (as for the offline grants, RT-113 OD11): the seal binds to the Windows user, so code
 * running as that user, or an older copy of the whole database, can bring back older marks.
 */
import { machineCodeOf, type DatabaseHandle } from '../db/client.js';
import type { SafeStorageLike } from '../secrets/safe-storage.js';
import type { ClockIncident, ClockMarks, TrustedClockStore, UntrustedEpisode } from './marks.js';

const BODY_KIND = 'trusted_clock_marks';
const BODY_VERSION = 1;

const SELECT_MARKS = 'SELECT sealed_body FROM trusted_clock_marks WHERE id = 1';
const UPSERT_MARKS = `INSERT INTO trusted_clock_marks (id, sealed_body, sealed_at) VALUES (1, ?, ?)
  ON CONFLICT (id) DO UPDATE SET sealed_body = excluded.sealed_body, sealed_at = excluded.sealed_at`;
/**
 * The pairing is read by the same statement, so a row always names the device it belongs to. Unpaired:
 * no row, there is nobody to report to. A repeat changes nothing and never blocks the marks.
 */
const QUEUE_INCIDENT = `INSERT INTO clock_incident_queue
  (tenant_id, branch_id, terminal_id, paired_at,
   kind, untrusted_episode, by_ms, trusted_floor_ms, from_wall_ms, anchored_at_ms)
  SELECT tenant_id, branch_id, terminal_id, paired_at, ?, ?, ?, ?, ?, ?
  FROM terminal_assignment WHERE id = 1
  ON CONFLICT DO NOTHING`;

interface Statement {
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}

interface SealedClockStoreDeps {
  readonly db: DatabaseHandle;
  readonly safeStorage: SafeStorageLike;
  /** The till's own time, for the diagnostic `sealed_at` only. */
  readonly now: () => Date;
  readonly logger: { warn(payload: Record<string, unknown>, message: string): void };
}

export function createSealedClockStore(deps: SealedClockStoreDeps): TrustedClockStore {
  const { db, safeStorage, logger } = deps;
  let unreadableRow = false;
  let failing = false;

  const stmt = (sql: string): Statement => db.prepare(sql) as Statement;

  function requireSeal(): void {
    if (safeStorage.isEncryptionAvailable()) return;
    throw Object.assign(new Error('trusted clock store: no seal'), { code: 'NO_SEAL' });
  }

  /** Name a failure once, not every minute: while it lasts, scheduled prices do not start. */
  function reported<T>(operation: 'load' | 'save', task: () => T): T {
    try {
      const result = task();
      failing = false;
      return result;
    } catch (err) {
      if (!failing) {
        logger.warn({ operation, code: machineCodeOf(err) }, 'trusted_clock:store_failed');
      }
      failing = true;
      throw err;
    }
  }

  function open(row: unknown): ClockMarks | null {
    try {
      const sealed = (row as { sealed_body: Uint8Array }).sealed_body;
      return marksOf(JSON.parse(safeStorage.decryptString(Buffer.from(sealed))));
    } catch {
      return null;
    }
  }

  return {
    load: () =>
      reported('load', () => {
        requireSeal();
        const row = stmt(SELECT_MARKS).get();
        if (row === undefined) return null;
        const marks = open(row);
        unreadableRow = marks === null;
        if (unreadableRow) logger.warn({}, 'trusted_clock:marks_lost');
        return marks;
      }),

    save(marks, incidents) {
      if (unreadableRow && marks.trustedFloorMs === null) {
        throw new Error('trusted clock store: keeping marks that could not be opened');
      }
      reported('save', () => {
        requireSeal();
        const body = JSON.stringify({ kind: BODY_KIND, v: BODY_VERSION, marks });
        const sealed = safeStorage.encryptString(body);
        db.transaction(() => {
          stmt(UPSERT_MARKS).run(sealed, deps.now().toISOString());
          for (const incident of incidents) queueIncident(incident);
        })();
      });
      unreadableRow = false;
    },
  };

  function queueIncident(incident: ClockIncident): void {
    stmt(QUEUE_INCIDENT).run(
      incident.kind,
      incident.untrustedEpisode,
      incident.byMs,
      incident.trustedFloorMs,
      incident.fromWallMs,
      incident.anchoredAtMs,
    );
  }
}

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null;
}

const isWhole = (value: unknown): value is number => Number.isSafeInteger(value);
const isWholeOrNull = (value: unknown): value is number | null => value === null || isWhole(value);

/** The marks of a sealed body; null for any other shape or version. */
function marksOf(body: unknown): ClockMarks | null {
  if (!isFields(body) || body['kind'] !== BODY_KIND || body['v'] !== BODY_VERSION) return null;
  const marks = body['marks'];
  if (!isFields(marks)) return null;
  const { trustedFloorMs, wallSeenMs, lastEpisode, episode } = marks;
  if (!isWholeOrNull(trustedFloorMs) || !isWholeOrNull(wallSeenMs) || !isWhole(lastEpisode)) {
    return null;
  }
  if (episode !== null && !isEpisode(episode)) return null;
  return { trustedFloorMs, wallSeenMs, lastEpisode, episode };
}

const EPISODE_FIELDS = [
  'number',
  'trustedFloorMs',
  'fromWallMs',
  'maxWallMs',
  'rolledBackByMs',
] as const satisfies readonly (keyof UntrustedEpisode)[];

function isEpisode(value: unknown): value is UntrustedEpisode {
  return isFields(value) && EPISODE_FIELDS.every((field) => isWhole(value[field]));
}
