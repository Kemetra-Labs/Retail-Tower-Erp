/**
 * RTV-20 B5 — the Pricing Health state of one till (spec 043 §10.1), from what the server recorded about
 * it (0163), the Store's current revision and when each revision takes effect there. Pure.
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
  | "critical_not_applied"
  | "missed_pre_delivery";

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

export interface RevisionActivation {
  readonly revision: number;
  /** The first instant the revision changes a price in the Store. */
  readonly atMs: number;
}

export interface StoreFacts {
  /** The Store's current revision, or null when none reached it. */
  readonly headRevision: number | null;
  /** The newest critical revision that reached the Store, or null. */
  readonly criticalRevision: number | null;
  /** Of the revisions a till may not have applied yet. */
  readonly activations: readonly RevisionActivation[];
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
  // A revision the till lacks is already in effect in its Store (spec 043 §10.1).
  if (store.activations.some((a) => a.revision > (device.appliedRevision ?? 0) && a.atMs <= store.now.getTime())) {
    states.push("missed_pre_delivery");
  }
  return states;
}
