/**
 * RTV-20 B4 — the till's price list in SQLite (migration 0080): stage, verify, promote (spec 043 §5.3).
 *
 *  - The live list is the one generation `pricing_sync_state.active_generation` names. A new list is
 *    written beside it, read back and checked, and then promoted by ONE small transaction that moves
 *    that number. So the till always holds the rows of exactly one pair, and a promote never stops it.
 *  - Large work (writing, checking, deleting) is cut into short steps with a pause between them, so
 *    scans and sales go on.
 *  - Every write checks, inside its own transaction, that the till is still in the pairing it began
 *    with. After a re-pair nothing more is written (`PairingChanged`).
 */
import type { DatabaseHandle } from '../db/client.js';
import type { ClockState } from '../trusted-clock/trusted-clock.js';
import {
  DEFAULT_FRESHNESS,
  ProjectionCheck,
  type PricingFreshness,
  type PricingManifest,
  type PricingPair,
  type PricingSegment,
  type PricingTarget,
} from './wire.js';

/** Why an apply failed: the closed set of `PricingAck.failureCode`. */
export type ApplyFailure =
  | 'transport'
  | 'page_inconsistent'
  | 'malformed'
  | 'invalid_segment'
  | 'hash_mismatch'
  | 'downgrade'
  | 'storage';

/** One pairing of this till. Pairing again, even to the same Store, is another one. */
export interface PairingScope {
  readonly tenant_id: string;
  readonly branch_id: string;
  readonly terminal_id: string;
  readonly paired_at: number;
}

export interface AppliedState {
  readonly pair: PricingPair;
  readonly contentHash: string;
  readonly etag: string | null;
}

interface OpenedState {
  /** The applied pair, or null when there is none. */
  readonly applied: AppliedState | null;
  /** From the last manifest of this pairing; the default before the first one. */
  readonly pollIntervalSeconds: number;
}

export class PairingChanged extends Error {
  override readonly name = 'PairingChanged';
}

/** The trusted clock at an event worth reporting. */
interface ReportClock {
  readonly state: ClockState;
  readonly lowerMs: number | null;
}

const STEP_ROWS = 2_000;

export const SCOPE_IS = 'tenant_id = ? AND branch_id = ? AND terminal_id = ? AND paired_at = ?';
const SELECT_SCOPE =
  'SELECT tenant_id, branch_id, terminal_id, paired_at FROM terminal_assignment WHERE id = 1';
const SEGMENT_COLUMNS =
  'product_id, sell_unit, from_at, to_at, amount, currency_code, tax_price_basis, source_scope, ' +
  'price_event_id, price_kind, pricing_revision';
/** A segment served twice stays once; the count or the hash then refuses the list. */
const INSERT_SEGMENT = `INSERT INTO pricing_segments (generation, tenant_id, ${SEGMENT_COLUMNS})
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`;
const SELECT_STEP = `SELECT ${SEGMENT_COLUMNS} FROM pricing_segments
  WHERE generation = ? AND tenant_id = ? AND (product_id, sell_unit, from_at) > (?, ?, ?)
  ORDER BY product_id, sell_unit, from_at LIMIT ${String(STEP_ROWS)}`;
const KEY = '(generation, tenant_id, product_id, sell_unit, from_at)';
/** One other generation at a time, found by its number, so the live rows are never walked. */
const DELETE_STEP = `DELETE FROM pricing_segments WHERE ${KEY} IN (
  SELECT generation, tenant_id, product_id, sell_unit, from_at FROM pricing_segments
  WHERE generation = COALESCE(
    (SELECT MIN(generation) FROM pricing_segments WHERE generation < ?),
    (SELECT MAX(generation) FROM pricing_segments WHERE generation > ?))
  LIMIT ${String(STEP_ROWS)})`;
const QUEUE_ACK = `INSERT OR REPLACE INTO pricing_ack_queue
  (tenant_id, branch_id, terminal_id, paired_at, status, store_revision, time_basis_epoch,
   failure_code, applied_at_ms, clock_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export interface Statement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { readonly changes: number };
}

interface StateRow {
  readonly active_generation: number;
  readonly etag: string | null;
  readonly applied_revision: number | null;
  readonly applied_epoch: number;
  readonly content_hash: string;
  readonly poll_interval_seconds: number | null;
}

type SegmentRow = Readonly<Record<string, string | number | null>>;

function segmentOf(row: SegmentRow): PricingSegment {
  return {
    productId: row['product_id'],
    sellUnit: row['sell_unit'],
    from: row['from_at'],
    to: row['to_at'],
    amount: row['amount'],
    currencyCode: row['currency_code'],
    taxPriceBasis: row['tax_price_basis'],
    sourceScope: row['source_scope'],
    priceEventId: row['price_event_id'],
    priceKind: row['price_kind'],
    pricingRevision: row['pricing_revision'],
  } as PricingSegment;
}

export const paramsOf = (s: PairingScope): readonly unknown[] => [
  s.tenant_id,
  s.branch_id,
  s.terminal_id,
  s.paired_at,
];

export const sameScope = (a: PairingScope, b: PairingScope): boolean =>
  a.tenant_id === b.tenant_id &&
  a.branch_id === b.branch_id &&
  a.terminal_id === b.terminal_id &&
  a.paired_at === b.paired_at;

interface ProjectionStoreDeps {
  readonly db: DatabaseHandle;
  /** Lets the rest of the till run between two steps of a long task. */
  readonly pause: () => Promise<void>;
}

/** The price list of ONE pairing. Every method throws `PairingChanged` once the till left it. */
export class ProjectionStore {
  constructor(
    private readonly deps: ProjectionStoreDeps,
    private readonly scope: PairingScope,
  ) {}

  /** The till's pairing now, or null when it is not paired. */
  static currentScope(db: DatabaseHandle): PairingScope | null {
    return ((db.prepare(SELECT_SCOPE) as Statement).get() as PairingScope | undefined) ?? null;
  }

  /** What this pairing holds. Drops the state of an earlier pairing. */
  open(): OpenedState {
    return this.write(() => {
      this.sql(`DELETE FROM pricing_sync_state WHERE NOT (${SCOPE_IS})`).run(
        ...paramsOf(this.scope),
      );
      this.sql(
        `INSERT INTO pricing_sync_state (id, tenant_id, branch_id, terminal_id, paired_at)
         VALUES (1, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      ).run(...paramsOf(this.scope));
      const row = this.state();
      const applied =
        row.applied_revision === null
          ? null
          : {
              pair: { revision: row.applied_revision, epoch: row.applied_epoch },
              contentHash: row.content_hash,
              etag: row.etag,
            };
      return {
        applied,
        pollIntervalSeconds: row.poll_interval_seconds ?? DEFAULT_FRESHNESS.pollIntervalSeconds,
      };
    });
  }

  /**
   * Keep a manifest's authority and settings. `etag` is the manifest's own tag when it names the
   * applied pair, else null: a tag must never vouch for a pair the till has not applied.
   */
  saveManifest(manifest: PricingManifest, etag: string | null): void {
    this.write(() => {
      this.writeManifest(manifest.authority, manifest.freshness, etag);
    });
  }

  /**
   * A successful check of the applied pair. A plain write: the trusted clock never goes back by itself,
   * and once it was reset, a wrong time from before must not keep an old list fresh.
   */
  recordCheck(lowerMs: number): void {
    this.write(() => {
      this.sql(
        `UPDATE pricing_sync_state SET last_check_ms = ?
         WHERE id = 1 AND applied_revision IS NOT NULL`,
      ).run(lowerMs);
    });
  }

  /** Delete every row that is not in the live list: an interrupted download, or the list before. */
  async clearStaging(): Promise<void> {
    for (;;) {
      const changes = this.write(() => {
        const live = this.state().active_generation;
        return this.sql(DELETE_STEP).run(live, live).changes;
      });
      if (changes === 0) return;
      await this.deps.pause();
    }
  }

  async stage(segments: readonly PricingSegment[]): Promise<void> {
    for (let start = 0; start < segments.length; start += STEP_ROWS) {
      if (start > 0) await this.deps.pause();
      this.write(() => {
        const generation = this.state().active_generation + 1;
        const insert = this.sql(INSERT_SEGMENT);
        for (const s of segments.slice(start, start + STEP_ROWS)) {
          insert.run(
            generation,
            this.scope.tenant_id,
            s.productId,
            s.sellUnit,
            s.from,
            s.to,
            s.amount,
            s.currencyCode,
            s.taxPriceBasis,
            s.sourceScope,
            s.priceEventId,
            s.priceKind,
            s.pricingRevision,
          );
        }
      });
    }
  }

  /** Read the staged list back from the database and check it against the manifest. */
  async verify(target: PricingTarget): Promise<ApplyFailure | null> {
    const check = new ProjectionCheck(target.pair.revision);
    let last: readonly [string, string, string] = ['', '', ''];
    for (;;) {
      const generation = this.state().active_generation + 1;
      const rows = this.sql(SELECT_STEP).all(generation, this.scope.tenant_id, ...last);
      for (const row of rows as SegmentRow[]) {
        const segment = segmentOf(row);
        if (!check.add(segment)) return 'invalid_segment';
        last = [segment.productId, segment.sellUnit, segment.from];
      }
      if (rows.length < STEP_ROWS) break;
      await this.deps.pause();
    }
    const total = check.total();
    const same = total.contentHash === target.contentHash && total.entryCount === target.entryCount;
    return same ? null : 'hash_mismatch';
  }

  /** Make the staged list the live one, with everything that describes it, in one transaction. */
  promote(input: {
    readonly target: PricingTarget;
    readonly etag: string | null;
    /** Trusted time now; a list is never applied without one. */
    readonly appliedAtMs: number;
    /** Trusted time at the manifest that named the pair; null when that answer proved none. */
    readonly checkedAtMs: number | null;
    readonly clockState: ClockState;
  }): void {
    const { target, etag, appliedAtMs, checkedAtMs, clockState } = input;
    this.write(() => {
      this.sql(
        `UPDATE pricing_sync_state SET active_generation = active_generation + 1, etag = ?,
           applied_revision = ?, applied_epoch = ?, content_hash = ?, entry_count = ?,
           applied_at_ms = ?, last_check_ms = COALESCE(?, last_check_ms),
           failed_revision = NULL, failed_epoch = NULL, failure_code = NULL, failed_at_ms = NULL
         WHERE id = 1`,
      ).run(
        etag,
        target.pair.revision,
        target.pair.epoch,
        target.contentHash,
        target.entryCount,
        appliedAtMs,
        checkedAtMs,
      );
      this.queueAck('applied', target.pair, clockState, { appliedAtMs });
    });
  }

  /** Report that a list arrived whole and correct, before it is applied. */
  recordReceived(pair: PricingPair, clockState: ClockState): void {
    this.write(() => {
      this.queueAck('received', pair, clockState, {});
    });
  }

  /** The live list, its check time and its settings stay as they are. */
  recordFailure(pair: PricingPair, code: ApplyFailure, clock: ReportClock): void {
    this.write(() => {
      this.sql(
        `UPDATE pricing_sync_state SET failed_revision = ?, failed_epoch = ?, failure_code = ?,
           failed_at_ms = ? WHERE id = 1`,
      ).run(pair.revision, pair.epoch, code, clock.lowerMs);
      this.queueAck('failed', pair, clock.state, { code });
    });
  }

  private queueAck(
    status: 'received' | 'applied' | 'failed',
    pair: PricingPair,
    clockState: ClockState,
    detail: { readonly code?: ApplyFailure; readonly appliedAtMs?: number },
  ): void {
    this.sql(QUEUE_ACK).run(
      ...paramsOf(this.scope),
      status,
      pair.revision,
      pair.epoch,
      detail.code ?? null,
      detail.appliedAtMs ?? null,
      clockState,
    );
  }

  private writeManifest(authority: string, f: PricingFreshness, etag: string | null): void {
    this.sql(
      `UPDATE pricing_sync_state SET authority = ?, offline_mode = ?, max_staleness_seconds = ?,
         warn_after_seconds = ?, online_window_seconds = ?, poll_interval_seconds = ?,
         policy_revision_id = ?, etag = ? WHERE id = 1`,
    ).run(
      authority,
      f.offlineMode,
      f.maxStalenessSeconds,
      f.warnAfterSeconds,
      f.onlineWindowSeconds,
      f.pollIntervalSeconds,
      f.policyRevisionId,
      etag,
    );
  }

  private state(): StateRow {
    const row = this.sql(
      `SELECT active_generation, etag, applied_revision, applied_epoch, content_hash,
         poll_interval_seconds
       FROM pricing_sync_state WHERE id = 1 AND ${SCOPE_IS}`,
    ).get(...paramsOf(this.scope));
    if (row === undefined) throw new PairingChanged();
    return row as StateRow;
  }

  /** One transaction, refused when the till is no longer in this pairing. */
  private write<T>(task: () => T): T {
    return this.deps.db.transaction((): T => {
      const now = ProjectionStore.currentScope(this.deps.db);
      if (now === null || !sameScope(now, this.scope)) throw new PairingChanged();
      return task();
    })();
  }

  private sql(text: string): Statement {
    return this.deps.db.prepare(text) as Statement;
  }
}
