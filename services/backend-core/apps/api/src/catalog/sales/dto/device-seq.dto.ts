/**
 * RT-1636 (RT-1491 slice C): the optional per-device event sequence number a POS
 * stamps on every stock-affecting event (sale capture, void, cashier void,
 * return). Strictly increasing per till, never reused across re-pairing,
 * bounded to the JSON safe-integer range (the 0147 CHECK). It is provenance, not
 * an event fact: each controller drops it before the service hashes the body
 * (it stays in the idempotency fingerprint, which covers the raw body), and
 * records it in `device_event_seqs` once the event is settled. Absent from an
 * older POS: the event is still accepted, and the Count Cut fails closed.
 */
import { z } from "zod";

export const DeviceSeqFieldSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
