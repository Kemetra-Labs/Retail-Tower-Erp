/**
 * RT-1636 (RT-1491 slice C): when a POS event's `deviceSeq` counts as settled.
 *
 * The Count Cut barrier requires every seq a till issued to be recorded, so a seq
 * is recorded once Backend-Core has given the till an answer it will not retry:
 *   - the event was stored (201) or replayed (200): recorded;
 *   - the event was refused with a final business answer (a 4xx other than
 *     401, 403 or 429): recorded too, because the till will not send it again
 *     and a refused void or return moves no stock. Without this, one refused
 *     event would leave a gap that blocks every later cut;
 *   - an authentication refusal (401, 403), a rate limit (429) or any server
 *     error (5xx, or a non-HTTP error): NOT recorded. The till retries it, and
 *     its queue counts already keep the cut closed meanwhile.
 *
 * If recording itself fails, the route answers 503 so the till retries; the
 * retry replays (or is refused again) and records then. Recording is
 * idempotent (`ON CONFLICT DO NOTHING`).
 */
import { HttpException, ServiceUnavailableException } from "@nestjs/common";

import type { DeviceEventKind } from "../../device-health";

export interface DeviceSeqSettlement {
  readonly tenantId: string;
  readonly deviceId: string;
  /** Absent from an older POS: nothing is recorded and the event is handled as before. */
  readonly deviceSeq: number | undefined;
  readonly kind: DeviceEventKind;
}

export type DeviceSeqRecorder = (input: {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly deviceSeq: number;
  readonly kind: DeviceEventKind;
}) => Promise<unknown>;

const RETRYABLE_CLIENT_STATUSES = new Set([401, 403, 429]);

/** True when `err` is an answer the till treats as final (see the file comment). */
export function isFinalRefusal(err: unknown): boolean {
  if (!(err instanceof HttpException)) return false;
  const status = err.getStatus();
  return status >= 400 && status < 500 && !RETRYABLE_CLIENT_STATUSES.has(status);
}

/**
 * Run the route's work, then record its `deviceSeq` when the outcome is settled.
 * The work's own result or error is returned unchanged, except that a failed
 * recording becomes a 503.
 */
export async function settleWithDeviceSeq<T>(
  record: DeviceSeqRecorder,
  settlement: DeviceSeqSettlement,
  run: () => Promise<T>,
): Promise<T> {
  const { deviceSeq } = settlement;
  if (deviceSeq === undefined) return run();
  const input = { tenantId: settlement.tenantId, deviceId: settlement.deviceId, deviceSeq, kind: settlement.kind };
  const recordOr503 = async (): Promise<void> => {
    try {
      await record(input);
    } catch {
      throw new ServiceUnavailableException("device_seq_not_recorded");
    }
  };
  let result: T;
  try {
    result = await run();
  } catch (err) {
    if (isFinalRefusal(err)) await recordOr503();
    throw err;
  }
  await recordOr503();
  return result;
}
