/**
 * RTV-20 B3 — how one ack changes what is recorded about a till (`posReportPricingAck`; spec 043
 * §9.2; 0163 `pricing_device_revision_state`). Pure.
 *
 * Acks are queued on the till, so they can arrive late, twice or out of order. A recorded pair only
 * moves forward; a repeat changes nothing, except that a repeated `failed` records its latest code;
 * `failed` never touches `applied`. The clock state is the till's latest, so an ack of a pair older
 * than one already recorded does not replace it.
 */
import type { PricingAck } from "./pos-pricing.dto";

interface Pair {
  readonly revision: number;
  readonly epoch: number;
}

export interface DeviceState {
  readonly received: (Pair & { readonly at: Date }) | null;
  readonly applied: (Pair & { readonly deviceAppliedAt: Date; readonly at: Date }) | null;
  readonly failed: (Pair & { readonly code: string; readonly at: Date }) | null;
  readonly clockState: string | null;
}

const compare = (x: Pair, y: Pair): number => x.revision - y.revision || x.epoch - y.epoch;
const isAfter = (pair: Pair, recorded: Pair | null): boolean => recorded === null || compare(pair, recorded) > 0;

function recorded(state: DeviceState, ack: PricingAck, now: Date): Partial<DeviceState> | null {
  const pair = { revision: ack.storeRevision, epoch: ack.timeBasisEpoch };
  if (ack.status === "received") return isAfter(pair, state.received) ? { received: { ...pair, at: now } } : null;
  if (ack.status === "applied") {
    return isAfter(pair, state.applied) ? { applied: { ...pair, deviceAppliedAt: ack.deviceAppliedAt, at: now } } : null;
  }
  const { failed } = state;
  const newCode = failed !== null && compare(pair, failed) === 0 && failed.code !== ack.failureCode;
  return newCode || isAfter(pair, failed) ? { failed: { ...pair, code: ack.failureCode, at: now } } : null;
}

/** The state after `ack`, or null when it changes nothing. */
export function foldAck(state: DeviceState, ack: PricingAck, now: Date): DeviceState | null {
  const change = recorded(state, ack, now);
  if (change === null) return null;
  const pair = { revision: ack.storeRevision, epoch: ack.timeBasisEpoch };
  const latest = [state.received, state.applied, state.failed].every((p) => p === null || compare(pair, p) >= 0);
  return { ...state, ...change, clockState: latest ? ack.clockState : state.clockState };
}
