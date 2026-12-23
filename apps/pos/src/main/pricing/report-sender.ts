/**
 * RTV-20 B4 — sends what the till has to tell Backend-Core about pricing (spec 043 §4.2, §5.4): the
 * acks of its price lists (migration 0080) and the evidence of a wrong till clock (migration 0079).
 *
 * Both queues are evidence only: nothing here blocks a sale or a price list. A row leaves its queue when
 * Backend-Core recorded it or refused it for good (the contract's Retry rules); any other answer keeps it
 * for a later run. Every repeat is harmless on the server, so a lost answer costs one more request.
 */
import type { DatabaseHandle } from '../db/client.js';
import type { PricingStreamClient, WireAck, WireClockIncident } from './pricing-stream-client.js';
import {
  SCOPE_IS,
  paramsOf,
  sameScope,
  type PairingScope,
  type Statement,
} from './projection-store.js';

/** The contract's limit for one incident report; also enough acks for one run. */
const BATCH = 100;
const LAST_INSTANT_MS = Date.parse('9999-12-31T23:59:59.999Z');

type Queue = 'pricing_ack_queue' | 'clock_incident_queue';

interface AckRow {
  readonly id: number;
  readonly status: WireAck['status'];
  readonly store_revision: number;
  readonly time_basis_epoch: number;
  readonly failure_code: string | null;
  readonly applied_at_ms: number | null;
  readonly clock_state: WireAck['clockState'];
}

interface IncidentRow {
  readonly id: number;
  readonly kind: WireClockIncident['kind'];
  readonly untrusted_episode: number;
  readonly by_ms: number;
  readonly trusted_floor_ms: number;
  readonly from_wall_ms: number;
  readonly anchored_at_ms: number;
}

interface ReportSenderDeps {
  readonly db: DatabaseHandle;
  readonly client: Pick<PricingStreamClient, 'ack' | 'clockIncidents'>;
  readonly currentScope: () => PairingScope | null;
  readonly readDeviceToken: () => Promise<string | null>;
  /** True once the database is about to close: a send in flight then changes nothing. */
  readonly isStopped: () => boolean;
  readonly logger: { warn(payload: Record<string, unknown>, message: string): void };
}

/** An instant the contract can carry: a broken till clock can show a year it cannot. */
const instant = (ms: number): string =>
  new Date(Math.min(Math.max(ms, 0), LAST_INSTANT_MS)).toISOString();

const ackOf = (row: AckRow): WireAck => ({
  status: row.status,
  storeRevision: row.store_revision,
  timeBasisEpoch: row.time_basis_epoch,
  clockState: row.clock_state,
  ...(row.failure_code === null ? {} : { failureCode: row.failure_code }),
  ...(row.applied_at_ms === null ? {} : { deviceAppliedAt: instant(row.applied_at_ms) }),
});

const incidentOf = (row: IncidentRow): WireClockIncident => ({
  kind: row.kind,
  untrustedEpisode: row.untrusted_episode,
  byMs: row.by_ms,
  trustedFloor: instant(row.trusted_floor_ms),
  from: instant(row.from_wall_ms),
  anchoredAt: instant(row.anchored_at_ms),
});

export class PricingReportSender {
  constructor(private readonly deps: ReportSenderDeps) {}

  /** One run over both queues; `undelivered` asks the caller to back off. */
  async flush(): Promise<{ readonly kind: 'idle' | 'undelivered' }> {
    const scope = this.deps.currentScope();
    if (scope === null) return { kind: 'idle' };
    const token = await this.deps.readDeviceToken();
    if (token === null || this.deps.isStopped()) return { kind: 'idle' };
    // The rows and the token must belong to one pairing.
    const now = this.deps.currentScope();
    if (now === null || !sameScope(now, scope)) return { kind: 'idle' };
    // Both read before the first await: after a re-pair the rows of `scope` are no longer the ones to keep.
    const ackRows = this.take('pricing_ack_queue', scope) as AckRow[];
    const incidents = this.take('clock_incident_queue', scope) as IncidentRow[];
    // One queue that cannot be sent does not hold up the other.
    const acks = await this.sendAcks(token, ackRows);
    if (this.deps.isStopped()) return { kind: 'idle' };
    const sent = (await this.sendIncidents(token, incidents)) && acks;
    return { kind: sent ? 'idle' : 'undelivered' };
  }

  /** The oldest rows of this pairing. Those of an earlier one can no longer be sent, and go. */
  private take(queue: Queue, scope: PairingScope): unknown[] {
    const params = paramsOf(scope);
    this.sql(`DELETE FROM ${queue} WHERE NOT (${SCOPE_IS})`).run(...params);
    return this.sql(
      `SELECT * FROM ${queue} WHERE ${SCOPE_IS} ORDER BY id LIMIT ${String(BATCH)}`,
    ).all(...params);
  }

  /** False when an ack must wait: those after it wait too. */
  private async sendAcks(token: string, rows: readonly AckRow[]): Promise<boolean> {
    for (const row of rows) {
      const status = await this.deps.client.ack(token, ackOf(row));
      if (!this.settle('pricing_ack_queue', [row], status)) return false;
    }
    return true;
  }

  private async sendIncidents(token: string, rows: readonly IncidentRow[]): Promise<boolean> {
    if (rows.length === 0) return true;
    const status = await this.deps.client.clockIncidents(token, rows.map(incidentOf));
    // All or nothing on the server: find the refused one by sending them one by one.
    if (status === 400 && rows.length > 1) {
      for (const row of rows) {
        if (this.deps.isStopped() || !(await this.sendIncidents(token, [row]))) return false;
      }
      return true;
    }
    return this.settle('clock_incident_queue', rows, status);
  }

  /**
   * Whether the answer ends these rows; if so they go, by id: a failure reported again meanwhile has a
   * new id and stays.
   */
  private settle(
    queue: Queue,
    rows: readonly { readonly id: number }[],
    status: number | null,
  ): boolean {
    if (this.deps.isStopped()) return false;
    if (status !== 202 && status !== 400 && status !== 404) return false;
    if (status !== 202) {
      this.deps.logger.warn({ queue, status, rows: rows.length }, 'pricing_reports:refused');
    }
    const drop = this.sql(`DELETE FROM ${queue} WHERE id = ?`);
    this.deps.db.transaction(() => {
      for (const { id } of rows) drop.run(id);
    })();
    return true;
  }

  private sql(text: string): Statement {
    return this.deps.db.prepare(text) as Statement;
  }
}
