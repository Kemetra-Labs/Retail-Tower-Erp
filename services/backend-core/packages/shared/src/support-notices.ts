/**
 * RTV-58 — the support notice sender's sign of life, shared by the worker that writes it and the API
 * that reads it. The key exists only while the worker's sweep is turned on, has a real mail transport
 * that is not known to be down, and finished a tick without a database error in the last
 * `SUPPORT_NOTICES_ALIVE_TTL_MS`. It lives in the Redis of `REDIS_URL`, under this exact name (no
 * BullMQ prefix). The number goes up when the worker learns a new subject, so nothing that needs it
 * starts while only an older worker runs.
 */
export const SUPPORT_NOTICES_ALIVE_KEY = "support-notices:alive:2";
/** Three missed ticks of the sweep, which runs every minute. */
export const SUPPORT_NOTICES_ALIVE_TTL_MS = 3 * 60 * 1000;

/**
 * `SUPPORT_NOTICES_ENABLED`: only the exact string `true` turns the notices on. Otherwise the worker's
 * sweep does nothing and leaves no sign of life, and the API writes no request or suspension notice and
 * starts no emergency entry.
 */
export function supportNoticesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env["SUPPORT_NOTICES_ENABLED"] ?? "").trim() === "true";
}
