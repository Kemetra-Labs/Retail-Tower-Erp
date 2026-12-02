/**
 * RT-1636 (RT-1491 slice C): the till's per-device event sequence (local migration 0074).
 *
 * Every sale, void and return is numbered by an AFTER INSERT trigger in the same transaction as its
 * enqueue (`device_event_seqs.device_seq`, AUTOINCREMENT: strictly increasing, never reused, even
 * across re-pairing). Backend-Core records each `deviceSeq` it settles, and the Count Cut barrier
 * requires every seq in the heartbeat's window (`pairing_floor`, `last_issued`] to be recorded.
 *
 * The gate (`device_seq_gates`): the till sends `deviceSeq` and the window only for a pairing whose
 * Backend-Core acked `pos_contract_revision` >= {@link DEVICE_SEQ_MIN_REVISION} (an older one
 * refuses the unknown key). Opening the gate records the floor = the high-water mark at that
 * moment, so an event sent before the gate opened can never fall inside a window. A heartbeat 400
 * (Backend-Core no longer accepts the revision) closes it; a later re-open starts a new floor.
 *
 * Every function here never throws: an unreadable fact is unknown (`null`), and a failed write leaves
 * the gate as it was (closed stays closed; open stays open with its floor).
 */
import type { DatabaseHandle } from '../db/client.js';

/** The first `pos_contract_revision` that accepts `deviceSeq` and the heartbeat `device_seq` (RT-1636). */
export const DEVICE_SEQ_MIN_REVISION = 5;

export type DeviceEventKind = 'sale' | 'void' | 'return';

/** The heartbeat window for the current pairing. */
export interface DeviceSeqWindow {
  /** Exclusive lower bound: the high-water mark when the gate opened for this pairing. */
  readonly pairingFloor: number;
  /** Inclusive upper bound: the highest seq the till has issued. */
  readonly lastIssued: number;
}

interface GetStatement<Row> {
  get(...params: unknown[]): Row | undefined;
}
interface RunStatement {
  run(...params: unknown[]): unknown;
}

type Db = Pick<DatabaseHandle, 'prepare'>;

const HIGH_WATER_SQL = `SELECT COALESCE(
    (SELECT seq FROM sqlite_sequence WHERE name = 'device_event_seqs'),
    (SELECT MAX(device_seq) FROM device_event_seqs),
    0) AS last_issued`;

function isSeq(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The highest seq ever issued on this till (0 when none); null when unreadable. */
export function readLastIssuedSeq(db: Db): number | null {
  try {
    const row = (db.prepare(HIGH_WATER_SQL) as GetStatement<{ last_issued: unknown }>).get();
    return isSeq(row?.last_issued) ? row.last_issued : null;
  } catch {
    return null;
  }
}

/** The seq issued for one event; null when it has none (enqueued before 0074) or it is unreadable. */
export function readEventSeq(db: Db, kind: DeviceEventKind, eventId: string): number | null {
  try {
    const row = (
      db.prepare(
        'SELECT device_seq FROM device_event_seqs WHERE event_kind = ? AND event_id = ?',
      ) as GetStatement<{ device_seq: unknown }>
    ).get(kind, eventId);
    return isSeq(row?.device_seq) && row.device_seq >= 1 ? row.device_seq : null;
  } catch {
    return null;
  }
}

/** The gate's floor for a pairing; null when the gate is closed for it or unreadable. */
export function readGateFloor(db: Db, terminalId: string | null): number | null {
  if (terminalId === null || terminalId === '') return null;
  try {
    const row = (
      db.prepare(
        'SELECT pairing_floor FROM device_seq_gates WHERE terminal_id = ?',
      ) as GetStatement<{
        pairing_floor: unknown;
      }>
    ).get(terminalId);
    return isSeq(row?.pairing_floor) ? row.pairing_floor : null;
  } catch {
    return null;
  }
}

/**
 * The `deviceSeq` to send with an event: its seq when the gate is open for the current pairing AND
 * the event was enqueued after the gate opened (seq > floor), otherwise undefined (the body stays as
 * an older Backend-Core accepts it).
 *
 * Deciding by the event's own seq keeps every retry of one event byte-identical: Backend-Core's
 * idempotency fingerprint covers the raw body, so an event first sent without `deviceSeq` must
 * never be re-sent with it. An event at or below the floor is outside every window anyway.
 */
export function deviceSeqToSend(
  db: Db,
  terminalId: string | null,
  kind: DeviceEventKind,
  eventId: string,
): number | undefined {
  const floor = readGateFloor(db, terminalId);
  if (floor === null) return undefined;
  const seq = readEventSeq(db, kind, eventId);
  return seq !== null && seq > floor ? seq : undefined;
}

/** The heartbeat window for the current pairing; null while the gate is closed or unreadable. */
export function readDeviceSeqWindow(db: Db, terminalId: string | null): DeviceSeqWindow | null {
  const pairingFloor = readGateFloor(db, terminalId);
  if (pairingFloor === null) return null;
  const lastIssued = readLastIssuedSeq(db);
  if (lastIssued === null || lastIssued < pairingFloor) return null;
  return { pairingFloor, lastIssued };
}

/**
 * Opens the gate for a pairing at the current high-water mark. Idempotent: an open gate keeps its
 * floor. The floor is read inside the INSERT, so no seq issued before it can exceed it.
 */
export function openDeviceSeqGate(db: Db, terminalId: string | null, now: string): void {
  if (terminalId === null || terminalId === '') return;
  try {
    (
      db.prepare(
        `INSERT OR IGNORE INTO device_seq_gates (terminal_id, pairing_floor, opened_at)
         VALUES (?, (${HIGH_WATER_SQL}), ?)`,
      ) as RunStatement
    ).run(terminalId, now);
  } catch {
    // The gate stays closed; the next acked beat tries again.
  }
}

/** Closes the gate for a pairing (Backend-Core no longer accepts the revision). */
export function closeDeviceSeqGate(db: Db, terminalId: string | null): void {
  if (terminalId === null || terminalId === '') return;
  try {
    (db.prepare('DELETE FROM device_seq_gates WHERE terminal_id = ?') as RunStatement).run(
      terminalId,
    );
  } catch {
    // Left open: the next 400 tries again.
  }
}
