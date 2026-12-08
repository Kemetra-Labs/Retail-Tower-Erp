/**
 * Cashier AI operator session policy (RT-1700, RT-1645 slice d; Confluence 104988673 §4, owner decision O-1).
 *
 * Read per request from the environment, as `readCashierAdmissionPolicy` is.
 *
 * | Variable                                      | Default | Meaning |
 * | --------------------------------------------- | ------- | ------- |
 * | `CASHIER_AI_SESSION_TTL_SECONDS`              | 300     | Lifetime of a minted AI session. 60 … 900. Never longer than the admission. |
 * | `CASHIER_AI_SESSION_MINT_RATE_LIMIT`          | 30      | Mints allowed per device per window (a replay is not counted). ≥ 1. |
 * | `CASHIER_AI_SESSION_MINT_RATE_WINDOW_SECONDS` | 300     | The mint window. ≥ 1. |
 *
 * An unset, non-integer or out-of-range value falls back to the default (the admissions convention). The 900 s upper
 * bound is also the `ai_operator_sessions_window_valid` CHECK of migration 0152.
 */
import type { RateLimitBucket } from "../common/rate-limit/rate-limit";
import { readInt, type Env } from "./cashier-admissions.config";

export const DEFAULT_AI_SESSION_TTL_SECONDS = 300;
const MIN_AI_SESSION_TTL_SECONDS = 60;
const MAX_AI_SESSION_TTL_SECONDS = 900;
const DEFAULT_AI_SESSION_MINT_RATE_LIMIT = 30;
const DEFAULT_AI_SESSION_MINT_RATE_WINDOW_SECONDS = 300;

export interface CashierAiSessionPolicy {
  readonly ttlSeconds: number;
  readonly mintLimit: RateLimitBucket;
}

export function readCashierAiSessionPolicy(env: Env = process.env): CashierAiSessionPolicy {
  const windowSeconds = readInt(env, {
    name: "CASHIER_AI_SESSION_MINT_RATE_WINDOW_SECONDS",
    fallback: DEFAULT_AI_SESSION_MINT_RATE_WINDOW_SECONDS,
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
  });
  return {
    ttlSeconds: readInt(env, {
      name: "CASHIER_AI_SESSION_TTL_SECONDS",
      fallback: DEFAULT_AI_SESSION_TTL_SECONDS,
      min: MIN_AI_SESSION_TTL_SECONDS,
      max: MAX_AI_SESSION_TTL_SECONDS,
    }),
    mintLimit: {
      limit: readInt(env, {
        name: "CASHIER_AI_SESSION_MINT_RATE_LIMIT",
        fallback: DEFAULT_AI_SESSION_MINT_RATE_LIMIT,
        min: 1,
        max: Number.MAX_SAFE_INTEGER,
      }),
      windowMs: windowSeconds * 1000,
    },
  };
}
