import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync } from 'node:fs';
import path from 'node:path';

import { machineCodeOf, type DatabaseHandle } from './client.js';

/**
 * RTV-158 — a recent copy of the till database while sales are still unsent.
 *
 * A sale made offline exists only in the live database until it is sent. This
 * keeps a consistent copy of that database in `<userData>/backups/` (the same
 * folder, Windows user and DPAPI-sealed secrets as the live file) so support
 * can read the unsent sales if the live file is damaged
 * (`scripts/read-unsent-sales.mjs`, runbook `docs/runbook/unsent-sales-copy.md`).
 *
 * A copy is NEVER restored: an old copy would reuse sale sequence numbers and
 * could send a sale twice. Nothing here opens a copy for writing.
 *
 * Selling comes first. The copy uses SQLite's online backup, which moves a few
 * pages per event-loop turn (`VACUUM INTO` would hold the main process for the
 * whole copy); only its final sync to disk is one step, which grows with the
 * database size. It is skipped when the disk is low, and every failure is
 * logged and swallowed.
 *
 * Retention: the newest `retain` copies, plus any older one that holds an
 * unsent sale the live database can no longer read (damaged, replaced or
 * re-paired till) or that cannot be checked. Once nothing is unsent, the other
 * copies are removed, so a stale copy cannot later be read as "these were never
 * sent".
 *
 * The backup copies pages as they are, damaged ones included. So each new copy
 * is first read back: if an unsent sale cannot be read from it, no older copy
 * is removed, and only the newest such `-damaged` copy is kept.
 */

export const UNSENT_COPY_PREFIX = 'pos-pulse-unsent-';
const PARTIAL_MARK = '.partial';
const DAMAGED_MARK = '-damaged.db';
const DEFAULT_UNSENT_COPY_RETENTION = 2;
/** Free space that must remain after a copy, so copying never fills the disk. */
export const MIN_FREE_BYTES_AFTER_COPY = 512 * 1024 * 1024;

/** An outbox sale the server does not hold: not synced and not quarantined. */
const unsentSql = (schema: string): string =>
  `FROM ${schema}.sale_sync_outbox o
   LEFT JOIN ${schema}.sale_sync_state s ON s.sale_id = o.sale_id
   LEFT JOIN ${schema}.sale_quarantine_upload q
     ON q.sale_id = o.sale_id AND q.state = 'uploaded'
   WHERE (s.sale_id IS NULL OR s.sync_status <> 'synced') AND q.sale_id IS NULL`;

interface UnsentSalesCopyLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface UnsentSalesCopierDeps {
  /** The live database handle. */
  db: DatabaseHandle;
  /** Online backup of the live database into `targetPath`; `aborted` ends it early. */
  backup: (targetPath: string, aborted: () => boolean) => Promise<unknown>;
  backupsDir: string;
  now: () => Date;
  logger: UnsentSalesCopyLogger;
  freeBytes?: (dir: string) => number;
  retain?: number;
}

type UnsentSalesCopyOutcome =
  | 'copied'
  | 'up_to_date'
  | 'nothing_unsent'
  | 'low_disk'
  | 'busy'
  | 'stopped'
  | 'failed';

interface UnsentSalesCopier {
  /** Copy if a sale or void is not in the last copy yet. Never rejects. */
  run(): Promise<UnsentSalesCopyOutcome>;
  stop(): void;
}

interface Get<Row> {
  get(...params: unknown[]): Row | undefined;
}
interface Run {
  run(...params: unknown[]): unknown;
}

export function createUnsentSalesCopier(deps: UnsentSalesCopierDeps): UnsentSalesCopier {
  const { db, backup, backupsDir, now, logger } = deps;
  const retain = deps.retain ?? DEFAULT_UNSENT_COPY_RETENTION;
  const freeBytes = deps.freeBytes ?? diskFreeBytes;
  let stopped = false;
  let running = false;
  /** What the newest copy written by this process covers. */
  let covered: { marker: string; path: string } | null = null;
  let lastProblem = '';
  const isStopped = (): boolean => stopped;

  const one = (sql: string): number => (db.prepare(sql) as Get<{ n: number }>).get()?.n ?? 0;

  /**
   * Run `check` with `copyPath` attached as `old_copy`; false when it cannot be
   * opened or read.
   */
  function attached(copyPath: string, check: () => boolean): boolean {
    try {
      (db.prepare('ATTACH DATABASE ? AS old_copy') as Run).run(path.toNamespacedPath(copyPath));
      try {
        return check();
      } finally {
        db.exec('DETACH DATABASE old_copy');
      }
    } catch (err) {
      problem('unchecked', { copyPath, code: machineCodeOf(err) });
      return false;
    }
  }

  /**
   * True when every unsent sale of the attached copy can be read in full from
   * `salesSchema` (the columns are concatenated so their pages are read).
   */
  const allReadableFrom = (salesSchema: 'main' | 'old_copy'): boolean =>
    one(
      `SELECT COUNT(*) AS n ${unsentSql('old_copy')}
       AND NOT EXISTS (
         SELECT 1 FROM ${salesSchema}.sales m WHERE m.sale_id = o.sale_id
           AND length(m.sale_number || m.settled_at || m.subtotal_minor || m.total_tax_minor
                      || m.tender_lines_summary_json || m.lines_json) > 0)`,
    ) === 0;

  /** Both tables only grow, so this changes with every new sale and void. */
  const marker = (): string =>
    [
      one('SELECT COALESCE(MAX(rowid), 0) AS n FROM sale_sync_outbox'),
      one('SELECT COALESCE(MAX(rowid), 0) AS n FROM sale_void_journal'),
    ].join(':');

  function problem(key: string, obj: object): void {
    // Once per kind of problem, not once a minute.
    if (key === lastProblem) return;
    lastProblem = key;
    logger.warn(obj, `db:unsent-copy:${key}`);
  }

  /** Remove all but the newest `keepNewest` of the copies the live database covers. */
  function prune(keepNewest: number): void {
    const copies = listCopies(backupsDir).filter((name) => !name.endsWith(DAMAGED_MARK));
    for (const name of copies.slice(0, Math.max(0, copies.length - keepNewest))) {
      const copyPath = path.join(backupsDir, name);
      if (attached(copyPath, () => allReadableFrom('main'))) rmSync(copyPath, { force: true });
    }
  }

  /** Read the new copy back before it replaces anything. */
  function settle(written: string): string {
    if (attached(written, () => allReadableFrom('old_copy'))) {
      logger.info({ copyPath: written }, 'db:unsent-copy:written');
      prune(retain);
      return written;
    }
    const damaged = written.replace(/\.db$/, DAMAGED_MARK);
    renameSync(written, damaged);
    problem('damaged', { copyPath: damaged });
    for (const name of listCopies(backupsDir)) {
      const other = path.join(backupsDir, name);
      if (name.endsWith(DAMAGED_MARK) && other !== damaged) rmSync(other, { force: true });
    }
    return damaged;
  }

  async function copy(): Promise<UnsentSalesCopyOutcome> {
    if (one(`SELECT EXISTS (SELECT 1 ${unsentSql('main')}) AS n`) === 0) {
      prune(0);
      covered = null;
      return 'nothing_unsent';
    }
    // Read before copying: a sale made during the copy is copied next time.
    const current = marker();
    if (covered?.marker === current && existsSync(covered.path)) return 'up_to_date';

    mkdirSync(backupsDir, { recursive: true });
    removePartials(backupsDir);
    const dbBytes =
      Number(db.pragma('page_count', { simple: true })) *
      Number(db.pragma('page_size', { simple: true }));
    if (freeBytes(backupsDir) < dbBytes + MIN_FREE_BYTES_AFTER_COPY) {
      problem('low_disk', { backupsDir });
      return 'low_disk';
    }

    const target = path.join(backupsDir, nextCopyName(backupsDir, now()));
    const partial = `${target}${PARTIAL_MARK}`;
    try {
      await backup(path.toNamespacedPath(partial), () => stopped);
      renameSync(partial, target);
    } catch (err) {
      rmSync(partial, { force: true });
      throw err;
    }
    lastProblem = '';
    // The database may have been closed while the copy finished.
    covered = { marker: current, path: isStopped() ? target : settle(target) };
    return 'copied';
  }

  return {
    async run() {
      if (stopped) return 'stopped';
      if (running) return 'busy';
      running = true;
      try {
        return await copy();
      } catch (err) {
        if (isStopped()) return 'stopped';
        const code = machineCodeOf(err);
        problem(`failed:${code ?? 'unknown'}`, { code });
        return 'failed';
      } finally {
        running = false;
      }
    },
    stop() {
      stopped = true;
    },
  };
}

interface BackupCapable {
  backup(
    destination: string,
    options: { progress: (info: { remainingPages: number }) => number },
  ): Promise<unknown>;
}

/** Pages copied per event-loop turn (4 KB pages: 400 KB). */
const PAGES_PER_STEP = 100;

/** Bind the online backup to a better-sqlite3 handle. */
export function bindOnlineBackup(handle: DatabaseHandle): UnsentSalesCopierDeps['backup'] {
  return (targetPath, aborted) =>
    (handle as unknown as BackupCapable).backup(targetPath, {
      progress: () => {
        // Throwing ends the backup; better-sqlite3 rejects and removes the file.
        if (aborted()) throw new Error('unsent sales copy aborted');
        return PAGES_PER_STEP;
      },
    });
}

function diskFreeBytes(dir: string): number {
  const stats = statfsSync(dir);
  return stats.bavail * stats.bsize;
}

function listCopies(backupsDir: string): string[] {
  if (!existsSync(backupsDir)) return [];
  return readdirSync(backupsDir)
    .filter((name) => name.startsWith(UNSENT_COPY_PREFIX) && name.endsWith('.db'))
    .sort();
}

/**
 * A running number first, so the order survives a till clock that moves
 * backwards; then the UTC time, ':' and '.' replaced to be filesystem-safe.
 */
function nextCopyName(backupsDir: string, at: Date): string {
  const last = listCopies(backupsDir).at(-1)?.slice(UNSENT_COPY_PREFIX.length);
  const number = String(Number.parseInt(last ?? '0', 10) + 1).padStart(8, '0');
  return `${UNSENT_COPY_PREFIX}${number}-${at.toISOString().replaceAll(/[:.]/g, '-')}.db`;
}

/** A crash mid-copy leaves a `.partial` (and its journal); neither is a copy. */
function removePartials(backupsDir: string): void {
  for (const name of readdirSync(backupsDir)) {
    if (name.startsWith(UNSENT_COPY_PREFIX) && name.includes(PARTIAL_MARK)) {
      rmSync(path.join(backupsDir, name), { force: true });
    }
  }
}
