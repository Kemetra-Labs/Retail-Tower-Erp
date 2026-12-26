/**
 * RTV-20 B5 — the Pricing Health state of one till (spec 043 §10.1), from what the server recorded about
 * it (0163) and the Store's current revision. Pure. `missed_pre_delivery` needs the revision's first
 * activation instant in the Store's zone and is not derived here yet.
 */
export type DeviceHealthState =
  | "never_applied"
  | "pending"
  | "received"
  | "applied"
  | "failed"
  | "stale"
  | "clock_suspect"
  | "clock_rolled_back"
  | "critical_not_applied";

export interface DeviceFacts {
  readonly receivedRevision: number | null;
  readonly appliedRevision: number | null;
  readonly failedRevision: number | null;
  readonly clockState: string | null;
  /** The server time of the till's latest manifest read. */
  readonly lastCheckAt: Date | null;
  /** A `rolled_back` clock incident was reported within {@link ROLLED_BACK_SHOWN_DAYS}. */
  readonly rolledBackRecently: boolean;
}

export interface StoreFacts {
  /** The Store's current revision, or null when none reached it. */
  readonly headRevision: number | null;
  /** The newest critical revision that reached the Store, or null. */
  readonly criticalRevision: number | null;
  readonly maxStalenessSeconds: number;
  readonly now: Date;
}

/** An incident is append-only and nothing resolves it, so it is shown for a while, not for ever. */
export const ROLLED_BACK_SHOWN_DAYS = 7;

/** Where the till is against the Store's current revision. */
function delivery(device: DeviceFacts, head: number): DeviceHealthState[] {
  const applied = device.appliedRevision ?? 0;
  if (applied >= head) return ["applied"];
  const states: DeviceHealthState[] = [device.appliedRevision === null ? "never_applied" : "pending"];
  if (device.receivedRevision === head) states.push("received");
  if (device.failedRevision !== null && device.failedRevision > applied) states.push("failed");
  return states;
}

export function deviceHealthStates(device: DeviceFacts, store: StoreFacts): DeviceHealthState[] {
  // Before the first revision a till that has applied nothing can sell nothing (spec 043 §5.4).
  const none: DeviceHealthState[] = device.appliedRevision === null ? ["never_applied"] : [];
  const states = store.headRevision === null ? none : delivery(device, store.headRevision);
  const age = device.lastCheckAt === null ? null : store.now.getTime() - device.lastCheckAt.getTime();
  if (age === null || age > store.maxStalenessSeconds * 1000) states.push("stale");
  if (device.clockState === "suspect") states.push("clock_suspect");
  if (device.rolledBackRecently) states.push("clock_rolled_back");
  if (store.criticalRevision !== null && (device.appliedRevision ?? 0) < store.criticalRevision) {
    states.push("critical_not_applied");
  }
  return states;
}
