/**
 * Rate-limit helper — slice 3b.
 *
 * Generic fixed-window counter backed by Redis. The same primitive serves
 * the three buckets defined in research.md §PQ-4:
 *
 *   - per-(email, IP) failed sign-ins: 5 / 15 minutes, and per-account
 *     failed sign-ins: 20 / 15 minutes (RT-625 D1; a hit is released again
 *     unless the sign-in fails authentication — RT-136)
 *   - per-IP sign-in attempts:     30 / hour
 *   - per-IP password-reset:       100 / day  (wired by slice 3c)
 *
 * Each bucket is one Redis key. RT-618: every hit is ONE atomic round
 * trip (`RedisLike.incrWindow`, a Lua script in the ioredis adapter) that
 * does `INCR`, seeds the window TTL when the key has none, and returns
 * the count with the remaining TTL so callers can surface `resetAt` to
 * the client (HTTP `Retry-After`-equivalent). Seeding "when the key has
 * no TTL" rather than "when count === 1" is the self-heal: a counter that
 * was ever left without a TTL (a crash between the former separate
 * `INCR` and `PEXPIRE`, a manual `SET`) gets one on its next hit instead
 * of locking the bucket forever.
 *
 * The implementation depends on a narrow `RedisLike` interface, NOT on
 * `ioredis` directly, so:
 *
 *   - this slice ships zero new runtime deps, and
 *   - tests use an in-memory fake (see `rate-limit.spec.ts`); the
 *     production Redis client is wired in a later slice the same way
 *     `SessionCache` is — adapter on the edge, algorithm in the core.
 *
 * A fixed-window counter can admit up to twice the limit across a window
 * boundary; that's deliberate and the standard contract for sign-in rate
 * limits. See research.md §PQ-4.
 */
import { Injectable } from "@nestjs/common";

/**
 * Minimal Redis surface this helper requires. Production wiring picks a
 * concrete implementation (`ioredis`, `node-redis`, …) and adapts it to
 * this shape.
 */
export interface RedisLike {
  /**
   * RT-618: ONE atomic round trip for a fixed-window hit. Increments `key`,
   * gives it a TTL of `ttlMs` if it has none (the first hit of a window, or
   * a counter that lost its TTL), and returns the new count with the key's
   * remaining TTL in milliseconds. The ioredis adapter runs this as a Lua
   * script, so no other command can interleave between the steps.
   */
  incrWindow(key: string, ttlMs: number): Promise<WindowHit>;
  /** Milliseconds until expiry. -1 = no TTL set, -2 = key missing. */
  pttl(key: string): Promise<number>;
  /** Atomically decrement `key` and return the new value. */
  decr(key: string): Promise<number>;
  /** Delete `key`; returns the number of keys removed. */
  del(key: string): Promise<number>;
  /**
   * RT-1439: `incrWindow` that also returns the window's END on the REDIS SERVER clock (`TIME` plus
   * the key's TTL), as one atomic step. The end is the window's identity: a later refund presents it
   * to `decrIfWindowEnds`. Optional: a stub without it has no window identity.
   */
  incrWindowWithEnd?(key: string, ttlMs: number): Promise<WindowHit & { windowEndsAtMs: number }>;
  /**
   * RT-1439: ONE atomic step: decrement `key` only while its window still ends within `toleranceMs` of
   * `windowEndsAtMs`, both read on the Redis server clock, so neither a delayed command nor a skewed
   * application clock can match the wrong window. Returns true when it decremented. Optional.
   */
  decrIfWindowEnds?(key: string, windowEndsAtMs: number, toleranceMs: number): Promise<boolean>;
}

/** Result of {@link RedisLike.incrWindow}. */
export interface WindowHit {
  /** The counter's value after this hit. */
  count: number;
  /** Remaining TTL in ms; negative only from a stub that keeps no TTL. */
  ttlMs: number;
}

/**
 * Public, purpose-built buckets. The values here come from
 * research.md §PQ-4 (defaults). Callers should prefer these constants
 * over magic numbers so the rate-limit policy lives in exactly one
 * place.
 */
export const RATE_LIMIT_BUCKETS = {
  // RT-625 D1 (owner, 2026-11-01): failures per (email, client IP). One IP
  // locks only its own pair, never the owner signing in from elsewhere.
  signInPerPair: { limit: 5, windowMs: 15 * 60 * 1000 },
  // RT-625 D1: failures per email from every IP. Caps distributed guessing
  // at 20 per 15 min. Accepted: several IPs can still lock the account (4, or
  // 3 that time their bursts around the fixed pair windows; one IP adds at
  // most 9 per account window, never 20).
  signInPerAccount: { limit: 20, windowMs: 15 * 60 * 1000 },
  signInPerIp: { limit: 30, windowMs: 60 * 60 * 1000 },
  passwordResetPerIp: { limit: 100, windowMs: 24 * 60 * 60 * 1000 },
  passwordResetConfirmPerIp: { limit: 10, windowMs: 15 * 60 * 1000 },
  // RT-626 (RT-574 issue 5d) reset emails per address, two-tier since RT-625:
  // per (email, client IP), so one IP cannot block the owner's recovery, and
  // per address from every IP, so one inbox cannot be flooded. Over either
  // limit the request is still answered 202 (contract) but nothing is sent.
  passwordResetPerPair: { limit: 5, windowMs: 60 * 60 * 1000 },
  passwordResetPerEmail: { limit: 20, windowMs: 60 * 60 * 1000 },
  // RT-626: the public email-verification confirm route, per client IP.
  emailVerifyConfirmPerIp: { limit: 20, windowMs: 15 * 60 * 1000 },
  pairingPerIp: { limit: 30, windowMs: 60 * 60 * 1000 },
  // RT-937: invitation acceptance per IP. The route is public (the single-use token
  // is the credential) and can create a user, so it is bounded like sign-in.
  invitationAcceptPerIp: { limit: 20, windowMs: 15 * 60 * 1000 },
  // RT-1350 slice 3 (design D5): self-signup. `requestSignup` per client IP (429 over
  // the limit), per address (silent 202, nothing sent over the limit), and
  // `completeSignup` per client IP (the link token is the credential and the route
  // can create a user and a tenant).
  signupCreatePerIp: { limit: 10, windowMs: 60 * 60 * 1000 },
  signupCreatePerEmail: { limit: 3, windowMs: 24 * 60 * 60 * 1000 },
  signupCompletePerIp: { limit: 10, windowMs: 15 * 60 * 1000 },
  // RT-937: change-password attempts per signed-in user. Counts FAILED attempts
  // only (the hit is released on success), so a stolen session cannot be used
  // to guess the current password faster than the provider's own lockout.
  passwordChangePerUser: { limit: 5, windowMs: 15 * 60 * 1000 },
  // RT-1439: failed re-authentication password attempts per signed-in user, counted as
  // `passwordChangePerUser` is (a success gives its hit back), read BEFORE any password is checked.
  reauthPerUser: { limit: 5, windowMs: 15 * 60 * 1000 },
  // RT-141: verification-email requests per user. Over the limit the request
  // is still answered 202 (contract) but no further email is sent.
  emailVerifyRequestPerUser: { limit: 3, windowMs: 60 * 60 * 1000 },
  // RT-141: wrong pairing codes across ALL sources. Only guesses that match
  // no code consume it (a hit is released when the code exists), so a
  // distributed enumeration cannot sidestep the per-IP budget.
  pairingInvalidGlobal: { limit: 300, windowMs: 15 * 60 * 1000 },
} as const satisfies Record<string, RateLimitBucket>;

/**
 * POS write-endpoint buckets — ADR 0009 (audit M-2). Keyed per DEVICE (the bucket
 * identifier is the bound device id), NOT per IP or per operator token (ADR 0009
 * D1). These are the ADR 0009 D2 TUNABLE STARTING DEFAULTS — set conservatively
 * above realistic single-terminal throughput; calibrate from the AD-TOOL-003
 * observability layer's real per-device write rates. Enforced by
 * `PosWriteRateLimitGuard`.
 */
export const POS_WRITE_RATE_LIMIT_BUCKETS = {
  posWriteSale: { limit: 300, windowMs: 60 * 60 * 1000 },
  // RT-1403: the cashier void (`recordCashierVoid`). A void is rare (a few per
  // shift, plus a retry after a lost answer), so this sits far above a real till
  // and only bounds a device token driving admission lookups.
  posWriteSaleVoid: { limit: 120, windowMs: 60 * 60 * 1000 },
  // RT-1312 Phase 3(b) (decision P6): the sale quarantine upload, its own
  // bucket so an upload backlog never slows live capture. A till uploads each
  // refused or held sale once (plus a retry after a lost answer), so this is
  // far above a real backlog drain and only bounds a misbehaving device.
  posWriteSaleQuarantine: { limit: 120, windowMs: 60 * 60 * 1000 },
  // RT-17: the shift cash-up writes (open, pay-in / pay-out, close). A shift
  // is one open, a few movements and one close per terminal, so this sits
  // far above a real till's rate, including an offline backlog drain.
  posWriteShift: { limit: 120, windowMs: 60 * 60 * 1000 },
  // RT-1844: the lost-demand capture (either credential). A till records a few
  // per hour and drains an offline backlog once; the store's 500-per-day cap is
  // keyed by a client-set business day, so this bounds a device token driving
  // admission lookups.
  posWriteLostDemand: { limit: 300, windowMs: 60 * 60 * 1000 },
  // RT-539: the POS sale history. The same per-device limiter (ADR 0009) is
  // reused for the two reads (list and detail share one bucket, so a 31-day
  // scan cannot be repeated without bound) and for the reprint record.
  posReadSaleHistory: { limit: 1200, windowMs: 60 * 60 * 1000 },
  posWriteSaleReprint: { limit: 120, windowMs: 60 * 60 * 1000 },
  // RT-802: the till's payer lookup, read when a manager attaches payers to
  // a credit sale (online, a few times per sale at most).
  posReadPayers: { limit: 600, windowMs: 60 * 60 * 1000 },
  // RT-451 S1: the till's lot lookup, read when a tracked product is added to
  // a sale (online, about once per tracked line), like the payer lookup.
  posReadTrackedLots: { limit: 1200, windowMs: 60 * 60 * 1000 },
  // RT-451 S2: the Tracked Line Validation, called before each tracked line
  // completes and again on a retry or a lot change (online, a few times per
  // tracked line), so twice the lot lookup's budget.
  posValidateTrackedLine: { limit: 2400, windowMs: 60 * 60 * 1000 },
  // RT-369: the device token rotation. A till rotates about once per 75 days
  // (plus a retry after a lost response), so this only bounds abuse by a
  // device that holds a live token.
  posRotateDevice: { limit: 10, windowMs: 60 * 60 * 1000 },
  // RT-369: `pos.device.rotation_rejected` rows per matched device. Separate
  // from posRotateDevice, so a refused (stale) token can never spend the
  // live till's rotation budget and 429 its real rotation.
  posRotateRefusalAudit: { limit: 20, windowMs: 60 * 60 * 1000 },
  // RT-1112 (owner decision 3, RT-1112 c16636): FAILED voucher lookups per
  // device on V-A validate and redeem (an unknown code or intent token). A
  // found code gives its hit back (VoucherLookupLimiter), so a cashier who
  // mistypes a few codes is never blocked, while enumerating codes from one
  // till is capped at 10 guesses per 15 minutes.
  posVoucherLookupFailure: { limit: 10, windowMs: 15 * 60 * 1000 },
} as const satisfies Record<string, RateLimitBucket>;

export interface RateLimitBucket {
  /** Maximum number of allowed hits in the window. */
  readonly limit: number;
  /** Window length in milliseconds. */
  readonly windowMs: number;
}

export interface RateLimitDecision {
  /** True if this hit is allowed; false if the window is exhausted. */
  allowed: boolean;
  /** Hits consumed in the current window after this call. */
  count: number;
  /** Hits remaining before the bucket locks (never negative). */
  remaining: number;
  /**
   * Wall-clock ms until the window resets. -1 only from a stub client that
   * keeps no TTL (`AlwaysAllowRedis`); callers should treat that as "now".
   */
  resetMs: number;
  /**
   * RT-1439: the window's end on the Redis server clock, its identity for `releaseIfSameWindow`.
   * Absent from a stub client.
   */
  windowEndsAtMs?: number;
}

const KEY_PREFIX = "rl:";

function buildKey(bucketName: string, identifier: string): string {
  return `${KEY_PREFIX}${bucketName}:${identifier}`;
}

@Injectable()
export class RateLimiter {
  constructor(private readonly redis: RedisLike) {}

  /**
   * Atomically count this hit against a bucket and decide whether it is
   * allowed. The bucket key is `rl:<bucketName>:<identifier>` — bucket
   * name namespaces the policy (e.g. `signin_account`), identifier is
   * the per-caller dimension. Public-auth identifiers that would be an
   * email or an IP are HMAC'd first (RT-1043, `public-auth-keys.ts`), so
   * Redis never holds them; this class keys on whatever it is given.
   *
   * One Redis round trip (RT-618). The first hit in a fresh window seeds
   * the TTL; subsequent hits in the same window keep counting until
   * `limit` is reached, after which `allowed === false` until the window
   * rolls. A key found without a TTL is given one (self-heal).
   */
  async check(
    bucketName: string,
    identifier: string,
    bucket: RateLimitBucket,
  ): Promise<RateLimitDecision> {
    const key = buildKey(bucketName, identifier);
    const hit = this.redis.incrWindowWithEnd
      ? await this.redis.incrWindowWithEnd(key, bucket.windowMs)
      : await this.redis.incrWindow(key, bucket.windowMs);
    const { count, ttlMs } = hit;
    const resetMs = ttlMs < 0 ? -1 : ttlMs;
    const remaining = Math.max(0, bucket.limit - count);
    const allowed = count <= bucket.limit;

    const decision: RateLimitDecision = { allowed, count, remaining, resetMs };
    if ("windowEndsAtMs" in hit && typeof hit.windowEndsAtMs === "number") decision.windowEndsAtMs = hit.windowEndsAtMs;
    return decision;
  }

  /**
   * Give back one hit taken by {@link check}, for a hit that turned out not
   * to count — e.g. a sign-in that did not fail authentication (RT-136).
   * Reserving with `check` first and releasing afterwards keeps the limit
   * atomic under concurrent attempts.
   *
   * If the window expired in between, DECR recreates the key below zero with
   * no TTL; that key is deleted so the next window starts clean.
   */
  async release(bucketName: string, identifier: string): Promise<void> {
    const key = buildKey(bucketName, identifier);
    const count = await this.redis.decr(key);
    if (count < 0) await this.redis.del(key);
  }

  /**
   * Give back a hit only when the window it was taken in is STILL the live one (RT-1439). A hit
   * reserved before a slow call can outlive its window: releasing it then would decrement a
   * DIFFERENT request's hit in the new window. `windowEndsAtMs` is `check(...).windowEndsAtMs` (the
   * window's end on the Redis server clock); the script compares it with the live window's end read
   * on the same clock, in one atomic step. With no window identity (a stub Redis) the hit is simply
   * released, as `release` does.
   */
  async releaseIfSameWindow(
    bucketName: string,
    identifier: string,
    windowEndsAtMs: number | undefined,
    toleranceMs = 2_000,
  ): Promise<void> {
    if (windowEndsAtMs === undefined || !this.redis.decrIfWindowEnds) {
      await this.release(bucketName, identifier);
      return;
    }
    await this.redis.decrIfWindowEnds(buildKey(bucketName, identifier), windowEndsAtMs, toleranceMs);
  }

  /**
   * Drop a bucket's window entirely, so the next hit starts a fresh one.
   * RT-625 D2: a successful password-reset confirm clears that email's
   * sign-in lockout.
   */
  async clear(bucketName: string, identifier: string): Promise<void> {
    await this.redis.del(buildKey(bucketName, identifier));
  }
}
