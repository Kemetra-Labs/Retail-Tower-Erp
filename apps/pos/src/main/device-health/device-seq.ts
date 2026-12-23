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
 * The send decision (`device_seq_sends`): an event's first send records whether it carries a seq,
 * and every retry reuses that record, so a gate that closes later can never change its bytes
 * (Backend-Core's idempotency fingerprint covers the raw body). A send whose decision cannot be made
 * safely (a failed read, or a persisted gate this app run has not yet confirmed) is held:
 * {@link deviceSeqToSend} throws {@link DeviceSeqHeldError} and the sender retries it later. A due
 * seq is therefore never dropped because a read failed.
 *
 * Sales numbered by an older build (`device_seq_sale_cutoff`, migration 0078, RTV-24): builds before
 * 0078 recorded a sale's number as sent but left it out of the request. A sale at or below the
 * cutoff is therefore always sent without its number (the bytes that build sent), and the window
 * starts above the cutoff, because those sale numbers never reach Backend-Core.
 *
 * Every other function here never throws: an unreadable fact is unknown (`null`), and a failed write
 * leaves the gate as it was (closed stays closed; open stays open with its floor).
 */
import { randomUUID } from 'node:crypto';

import type { DatabaseHandle } from '../db/client.js';

/** This app run; a gate confirmed by an earlier run is not trusted until this run confirms it. */
const DEVICE_SEQ_BOOT_ID: string = randomUUID();

/** The send cannot be decided safely right now; the sender keeps the event and retries later. */
export class DeviceSeqHeldError extends Error {
  constructor(reason: string) {
    super(`device_seq: send held (${reason})`);
    this.name = 'DeviceSeqHeldError';
  }
}

/** The first `pos_contract_revision` that accepts `deviceSeq` and the heartbeat `device_seq` (RT-1636). */
export const DEVICE_SEQ_MIN_REVISION = 5;

export type DeviceEventKind = 'sale' | 'void' | 'return';

/** The heartbeat window for the current pairing. */
export interface DeviceSeqWindow {
  /** Exclusive lower bound: the high-water mark when the gate opened, or the 0078 cutoff if higher. */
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

interface SendOptions {
  readonly now?: string;
  readonly bootId?: string;
}

interface GateRow {
  readonly pairing_floor: unknown;
  readonly confirmed_boot: unknown;
}

function heldRead<T>(reason: string, read: () => T): T {
  try {
    return read();
  } catch {
    throw new DeviceSeqHeldError(reason);
  }
}

function readDecision(db: Db, kind: DeviceEventKind, eventId: string): number | null | undefined {
  const row = heldRead('decision unreadable', () =>
    (
      db.prepare(
        'SELECT device_seq FROM device_seq_sends WHERE event_kind = ? AND event_id = ?',
      ) as GetStatement<{ device_seq: unknown }>
    ).get(kind, eventId),
  );
  if (row === undefined) return undefined;
  if (row.device_seq === null) return null;
  if (isSeq(row.device_seq) && row.device_seq >= 1) return row.device_seq;
  throw new DeviceSeqHeldError('decision invalid');
}

/** The pairing's gate row (undefined when closed); throws when unreadable. */
function readGate(db: Db, terminalId: string | null): GateRow | undefined {
  if (terminalId === null || terminalId === '') return undefined;
  return heldRead('gate unreadable', () =>
    (
      db.prepare(
        'SELECT pairing_floor, confirmed_boot FROM device_seq_gates WHERE terminal_id = ?',
      ) as GetStatement<GateRow>
    ).get(terminalId),
  );
}

/** The confirmed floor of an open gate; throws while this run has not confirmed it. */
function confirmedFloor(gate: GateRow, bootId: string): number {
  if (!isSeq(gate.pairing_floor)) throw new DeviceSeqHeldError('gate invalid');
  if (gate.confirmed_boot !== bootId) throw new DeviceSeqHeldError('gate not confirmed this run');
  return gate.pairing_floor;
}

/** An event's issued seq (undefined when enqueued before 0074); throws when unreadable. */
function readIssuedSeq(db: Db, kind: DeviceEventKind, eventId: string): number | undefined {
  const row = heldRead('seq unreadable', () =>
    (
      db.prepare(
        'SELECT device_seq FROM device_event_seqs WHERE event_kind = ? AND event_id = ?',
      ) as GetStatement<{ device_seq: unknown }>
    ).get(kind, eventId),
  );
  if (row === undefined) return undefined;
  if (!isSeq(row.device_seq)) throw new DeviceSeqHeldError('seq invalid');
  return row.device_seq;
}

/** RTV-24: the last seq a build before 0078 may have dropped from a sale; throws when unknown. */
function readSaleCutoff(db: Db): number {
  const row = heldRead('sale cutoff unreadable', () =>
    (
      db.prepare(
        'SELECT last_unsent_seq FROM device_seq_sale_cutoff WHERE id = 1',
      ) as GetStatement<{
        last_unsent_seq: unknown;
      }>
    ).get(),
  );
  if (!isSeq(row?.last_unsent_seq)) throw new DeviceSeqHeldError('sale cutoff invalid');
  return row.last_unsent_seq;
}

/** RTV-24: true for a sale an older build numbered, and may have sent without its number. */
function isUnnumberedOldSale(db: Db, kind: DeviceEventKind, eventId: string): boolean {
  if (kind !== 'sale') return false;
  const issued = readIssuedSeq(db, kind, eventId);
  return issued !== undefined && issued <= readSaleCutoff(db);
}

/** The seq due now (null when none); throws {@link DeviceSeqHeldError} when it cannot be known. */
function dueSeq(
  db: Db,
  terminalId: string | null,
  kind: DeviceEventKind,
  eventId: string,
  bootId: string,
): number | null {
  const gate = readGate(db, terminalId);
  if (gate === undefined) return null;
  const floor = confirmedFloor(gate, bootId);
  const issued = readIssuedSeq(db, kind, eventId);
  if (issued === undefined) return null; // enqueued before 0074: below every floor
  return issued > floor ? issued : null;
}

/**
 * The `deviceSeq` to send with an event, decided once and reused by every retry.
 *
 * On the first send the seq is due when the gate is open for the current pairing, this app run has
 * confirmed it (a heartbeat reply with revision >= 5), and the event was enqueued after the gate
 * opened (seq > floor). The decision, a seq or none, is recorded before the send. Later sends read
 * the record, so a retry keeps its bytes even after the gate closes.
 *
 * A retry whose recorded decision carries a seq is sent only while the current pairing's gate is
 * open and confirmed by this app run (an older Backend-Core refuses the key); otherwise it is held,
 * never re-sent without its seq, which would break its idempotency match.
 *
 * A sale numbered at or below the 0078 cutoff never carries its seq, whatever its record says and
 * whatever the gate's state: a build that did not send the seq may have sent it already (RTV-24).
 *
 * Throws {@link DeviceSeqHeldError} when the decision cannot be made or read safely: the sender
 * keeps the event and tries again later, so a due seq is never dropped by a failed read.
 */
export function deviceSeqToSend(
  db: Db,
  terminalId: string | null,
  kind: DeviceEventKind,
  eventId: string,
  options: SendOptions = {},
): number | undefined {
  const bootId = options.bootId ?? DEVICE_SEQ_BOOT_ID;
  if (isUnnumberedOldSale(db, kind, eventId)) return undefined;
  const decided = readDecision(db, kind, eventId);
  if (decided === null) return undefined;
  if (decided !== undefined) {
    const gate = readGate(db, terminalId);
    if (gate === undefined) throw new DeviceSeqHeldError('gate closed for a numbered retry');
    confirmedFloor(gate, bootId);
    return decided;
  }
  const due = dueSeq(db, terminalId, kind, eventId, bootId);
  heldRead('decision not recorded', () =>
    (
      db.prepare(
        `INSERT OR IGNORE INTO device_seq_sends (event_kind, event_id, device_seq, decided_at)
         VALUES (?, ?, ?, ?)`,
      ) as RunStatement
    ).run(kind, eventId, due, options.now ?? new Date().toISOString()),
  );
  const recorded = readDecision(db, kind, eventId);
  if (recorded === undefined) throw new DeviceSeqHeldError('decision not recorded');
  return recorded ?? undefined;
}

/**
 * RTV-51: the seq an event's request already carried, for the quarantine upload of a refused sale
 * (Backend-Core since RTV-51 records it with the item, so a sale refused before its sale handler
 * leaves no gap).
 * Undefined when it was never sent, or was sent without a number. It decides nothing and does not
 * depend on the gate. Throws {@link DeviceSeqHeldError} when unreadable: the upload waits.
 */
export function sentDeviceSeq(db: Db, kind: DeviceEventKind, eventId: string): number | undefined {
  if (isUnnumberedOldSale(db, kind, eventId)) return undefined;
  return readDecision(db, kind, eventId) ?? undefined;
}

/**
 * RTV-24: the window's floor above the sale numbers an older build dropped. Those sales do not need
 * a number to be seen: an unsent, refused or held one is in the heartbeat's queue counts, and one
 * uploaded to the quarantine keeps the cut closed on Backend-Core while its item is open (RTV-33,
 * so that Backend-Core must be deployed before this build).
 * RTV-51: an uploaded sale therefore never holds the floor down. This till does not learn of the
 * item's repair, so holding it would keep the cut closed until the till is paired again.
 */
function floorAboveDroppedSales(db: Db, gateFloor: number): number | null {
  try {
    return Math.max(gateFloor, readSaleCutoff(db));
  } catch {
    return null;
  }
}

/** The heartbeat window for the current pairing; null while the gate is closed or unreadable. */
export function readDeviceSeqWindow(db: Db, terminalId: string | null): DeviceSeqWindow | null {
  const gateFloor = readGateFloor(db, terminalId);
  if (gateFloor === null) return null;
  const pairingFloor = floorAboveDroppedSales(db, gateFloor);
  if (pairingFloor === null) return null;
  const lastIssued = readLastIssuedSeq(db);
  if (lastIssued === null || lastIssued < pairingFloor) return null;
  return { pairingFloor, lastIssued };
}

/**
 * Opens (or re-confirms) the gate for a pairing. A new gate's floor is the current high-water mark,
 * read inside the INSERT, so no seq issued before it can exceed it. An open gate keeps its floor and
 * records this app run as the one that confirmed it.
 */
export function openDeviceSeqGate(
  db: Db,
  terminalId: string | null,
  now: string,
  bootId: string = DEVICE_SEQ_BOOT_ID,
): void {
  if (terminalId === null || terminalId === '') return;
  try {
    (
      db.prepare(
        `INSERT INTO device_seq_gates (terminal_id, pairing_floor, opened_at, confirmed_boot)
         VALUES (?, (${HIGH_WATER_SQL}), ?, ?)
         ON CONFLICT (terminal_id) DO UPDATE SET confirmed_boot = excluded.confirmed_boot`,
      ) as RunStatement
    ).run(terminalId, now, bootId);
  } catch {
    // The gate stays closed; the next acked beat tries again.
  }
}

/**
 * Closes the gate for a pairing (a heartbeat 400, or a reply with revision < 5). Events already
 * decided keep their decision; undecided ones are sent without a seq.
 */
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
