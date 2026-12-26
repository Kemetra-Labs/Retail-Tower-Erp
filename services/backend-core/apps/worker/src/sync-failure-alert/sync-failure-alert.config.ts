/**
 * RT-1034 — configuration of the sync-failure email alert sweep (Automation V1 PoC).
 *
 * `SYNC_FAILURE_ALERT_ENABLED`
 *   - unset, blank or anything but the exact string `true` → the sweep job runs but does
 *     nothing (the alert is OFF by default, so a deploy of this code sends no mail).
 *
 * `SYNC_FAILURE_ALERT_WAITING_ENABLED` (RTV-153)
 *   - only the exact string `true` adds the three waiting conditions (tills and postings) to the sweep. It does
 *     nothing without `SYNC_FAILURE_ALERT_ENABLED`, so turning failure emails on does not turn these on.
 *
 * `SYNC_FAILURE_ALERT_SWEEP_INTERVAL_MS` (optional)
 *   - unset or blank → 300_000 (5 minutes: with BullMQ's retry window the worst-case delay
 *     from a failure state appearing to its email is well under the 10-minute AC3 target);
 *   - otherwise a whole number of milliseconds from 60_000 to 540_000 (9 minutes: the cap keeps
 *     the worst-case delay under the 10-minute target).
 * Any other value refuses boot (the scheduler resolves it at construction).
 */

const SYNC_FAILURE_ALERT_ENABLED_ENV = "SYNC_FAILURE_ALERT_ENABLED";
export const SYNC_FAILURE_ALERT_INTERVAL_ENV = "SYNC_FAILURE_ALERT_SWEEP_INTERVAL_MS";

export const DEFAULT_SYNC_FAILURE_ALERT_INTERVAL_MS = 5 * 60 * 1000;
const MIN_SYNC_FAILURE_ALERT_INTERVAL_MS = 60 * 1000;
/** Upper bound: interval + the 15 s BullMQ retry window must stay inside the 10-minute alert target (AC3). */
export const MAX_SYNC_FAILURE_ALERT_INTERVAL_MS = 9 * 60 * 1000;

export function resolveSyncFailureAlertEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[SYNC_FAILURE_ALERT_ENABLED_ENV] ?? "").trim() === "true";
}

export function resolveSyncFailureAlertWaitingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env["SYNC_FAILURE_ALERT_WAITING_ENABLED"] ?? "").trim() === "true";
}

/** The configured sweep interval in ms. Throws on an invalid value. */
export function resolveSyncFailureAlertIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = (env[SYNC_FAILURE_ALERT_INTERVAL_ENV] ?? "").trim();
  if (raw === "") return DEFAULT_SYNC_FAILURE_ALERT_INTERVAL_MS;
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_SYNC_FAILURE_ALERT_INTERVAL_MS ||
    value > MAX_SYNC_FAILURE_ALERT_INTERVAL_MS
  ) {
    throw new Error(
      `${SYNC_FAILURE_ALERT_INTERVAL_ENV} must be a whole number of milliseconds ` +
        `between ${MIN_SYNC_FAILURE_ALERT_INTERVAL_MS} and ${MAX_SYNC_FAILURE_ALERT_INTERVAL_MS}`,
    );
  }
  return value;
}
