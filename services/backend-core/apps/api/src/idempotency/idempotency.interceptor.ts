/**
 * IdempotencyInterceptor — T520.
 *
 * NestJS interceptor that enforces HTTP idempotency for routes annotated
 * with `@Idempotent(policy)`.
 *
 * Flow (strategy.md §3.4.3):
 *   1. Read `@Idempotent` metadata. No metadata → pass through.
 *   2. Extract `Idempotency-Key` header; enforce policy (required → 400 if missing).
 *   3. Validate header format (16–128 chars, printable ASCII, no whitespace).
 *   4. Compose dedup tuple: `${method}:${route}[:${params}]:${clientId}:${key}`
 *      — the resolved path params are bound into the key (RT-82 K1, store-key.ts).
 *   5. Check in-progress marker. Present → 425 Too Early.
 *   6. Check IdempotencyKeyStore. Hit → return cached response (replay),
 *                                   or 409 when the route forbids replay (K3).
 *                                   Collision → 409 Conflict.
 *   7. Set in-progress marker.
 *   8. Invoke handler. On success → save to store; on error → release the claim, unless the
 *      outcome of COMMIT is unknown and the route keeps it (RTV-76); on any exit → clear marker.
 *
 * Redaction policy (strategy.md §15 / redaction-matrix):
 *   - Raw `Idempotency-Key` is NEVER logged. Only `key_fingerprint`
 *     (SHA-256 first 8 hex chars) may appear in structured logs.
 *
 * Replay path short-circuits BEFORE the handler → no second audit event
 * (strategy.md §6.4). `AuditEmitterInterceptor` is a global APP_INTERCEPTOR
 * but the `invite` route has no `@Auditable` decorator, so audit is a
 * no-op on that route regardless.
 *
 * Constitution §VII / FR-D-001 / FR-D-002 / FR-D-007 / FR-D-009.
 */
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { createHash } from "node:crypto";
import { EMPTY, Observable, from } from "rxjs";
import { catchError, concatMap, finalize, map, switchMap } from "rxjs/operators";

import { isCommitOutcomeUnknown } from "@data-pulse-2/db/middleware/tenant-context";
import {
  IdempotencyKeyStore,
  type IdempotencyEntry,
  type Logger,
  type StoredResult,
} from "@data-pulse-2/shared";

import {
  AUDIT_JOB_ENQUEUER,
  type AuditJobEnqueuer,
} from "../audit/audit-job.enqueuer";
import type { AuditJobPayload } from "../audit/audit-job.types";
import { ROOT_LOGGER } from "../common/logging.interceptor";
import type { ResolvedContext } from "../context/types";
import {
  IDEMPOTENT_OPTIONS_KEY,
  IDEMPOTENT_POLICY_KEY,
  type IdempotentOptions,
  type IdempotentPolicy,
} from "./idempotent.decorator";
import { canonicalJson } from "../common/hashing/canonical-json";
import {
  DEFAULT_INFLIGHT_TTL_SEC,
  InProgressMarker,
} from "./in-progress-marker";
import { isNonReplayableMarker, nonReplayableMarker } from "./non-replayable";
import { composeStoreKey } from "./store-key";
import {
  recordIdempotencyConflict,
  recordIdempotencyInProgress,
  recordIdempotencyReplay,
  recordIdempotencyTokenMismatch,
} from "../observability/metrics/api.metrics";

export const IDEMPOTENCY_KEY_STORE = Symbol.for("api.idempotency.store");

/** Header name — case-insensitive per RFC. Express lowercases incoming headers. */
const HEADER_NAME = "idempotency-key";

/** Valid printable ASCII, no whitespace, 16–128 chars. */
const KEY_REGEX = /^[\x21-\x7E]{16,128}$/;

/**
 * Extract clientId from the resolved context.
 * Falls back to "anonymous" only when the tenant context is absent
 * (should never happen on routes that use TenantContextGuard).
 */
function clientId(ctx: ExecutionContext): string {
  const req = ctx
    .switchToHttp()
    .getRequest<{ context?: ResolvedContext; principal?: { userId?: string }; provisioner?: { hostLabel: string } }>();
  // RT-1358: the provisioner principal is the ERP host (every provisioner token shares one
  // system actor, so the actor id alone would collide across hosts).
  if (req.provisioner) return `provisioner:${req.provisioner.hostLabel}`;
  return req.context?.userId ?? req.principal?.userId ?? "anonymous";
}

/**
 * RT-369 — the client partition of a `clientScope: "device"` route: the
 * device the route's guard authenticated (`request.posDeviceId`). Fails
 * closed (401) when the guard published none.
 */
function deviceClientId(ctx: ExecutionContext): string {
  const req = ctx.switchToHttp().getRequest<{ posDeviceId?: string }>();
  if (!req.posDeviceId) throw new UnauthorizedException("Unauthorized");
  return deviceClientKey(req.posDeviceId);
}

/**
 * The client partition of a device on a `clientScope: "device"` route. Exported
 * for RT-1112: the V-A redeem guard looks up a stored replay with the same key
 * before the cashier admission check.
 */
export function deviceClientKey(deviceId: string): string {
  return `device:${deviceId}`;
}

function tenantId(ctx: ExecutionContext): string | null {
  const req = ctx
    .switchToHttp()
    .getRequest<{
      context?: ResolvedContext;
      principal?: { tenantId?: string | null };
    }>();
  // Fall back to the authenticated principal's tenant when the resolved context
  // is absent — connector-facing routes (@UseGuards(ConnectorAuthGuard), e.g. the
  // 015 posting-ack + 019 bin-view-report surfaces) do NOT run TenantContextGuard,
  // so `req.context` is undefined there. Without this fallback the partition tenant
  // collapses to null/"no-tenant" and idempotency keys collide ACROSS tenants
  // (a connector credential issued by the same human admin in two tenants shares a
  // partition) — a cross-tenant dedup/replay leak (#530). The connector token
  // principal carries a non-null `tenantId`; mirror the `clientId` principal
  // fallback above so the partition is always tenant-scoped.
  return req.context?.tenantId ?? req.principal?.tenantId ?? null;
}

/** SHA-256 of a string, returned as a Buffer. */
function sha256Buffer(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** First 8 hex chars of SHA-256 of the header value — safe to log. */
function keyFingerprint(headerValue: string): string {
  return createHash("sha256").update(headerValue).digest("hex").slice(0, 8);
}

/** Canonical JSON fingerprint of the request body. */
export function bodyFingerprint(body: unknown): Buffer {
  return sha256Buffer(canonicalJson(body ?? null));
}

function idempotencyConflict(message: string): ConflictException {
  return new ConflictException({ code: "idempotency_key_conflict", message });
}

const NON_REPLAYABLE_MESSAGE =
  "The provided Idempotency-Key already completed a request whose response is never replayed. Generate a new key.";

/**
 * In-flight marker tuple. Tenant is part of the namespace: the same user
 * in two tenants must not block the other with 425.
 */
export function composeTuple(tenantId: string, storeKey: string): string {
  return `${tenantId}:${storeKey}`;
}

interface IdempotentRequest {
  method: string;
  route?: { path?: string };
  params?: Record<string, unknown>;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  context?: ResolvedContext;
  principal?: { userId?: string };
}

/** The dedup identity of one idempotent request (`resolvePolicyAndKey`). */
interface ResolvedKey {
  req: IdempotentRequest;
  headerValue: string;
  routePath: string;
  /** `${METHOD}:${routePath}` — the metric label. */
  route: string;
  clientId: string;
  tenantId: string;
  storeKey: string;
  replayForbidden: boolean;
  replayBodyOverrides: Readonly<Record<string, unknown>> | null;
  tuple: string;
  fingerprint: Buffer;
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(IDEMPOTENCY_KEY_STORE) private readonly store: IdempotencyKeyStore,
    private readonly marker: InProgressMarker,
    // Catalog-domain telemetry on the collision branch — FR-021c (counter)
    // and FR-082 (audit subject) for the 005 unknown-items capture route.
    // Inlined here because NestJS interceptor execution order means a
    // downstream route-level interceptor's tap.error never observes a
    // ConflictException thrown by this APP_INTERCEPTOR BEFORE invoking
    // next.handle() — the inner chain is never subscribed.
    // Both deps are @Optional so this interceptor remains usable in
    // legacy/non-catalog test fixtures that don't wire AuditModule.
    // Architectural pivot context: specs/005-pos-catalog-sync-reconciliation/wave-status.md
    // §"Investigation update — 2026-05-28 (PR #386 CI evidence)" +
    // PR #389 CI evidence that the route-level interceptor pattern never
    // fired the side effect (mismatchCounter stayed 0).
    @Optional()
    @Inject(AUDIT_JOB_ENQUEUER)
    private readonly auditEnqueuer: AuditJobEnqueuer | null = null,
    @Optional()
    @Inject(ROOT_LOGGER)
    private readonly logger?: Logger,
  ) {}

  intercept(execCtx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const policy = this.reflector.get<IdempotentPolicy | undefined>(
      IDEMPOTENT_POLICY_KEY,
      execCtx.getHandler(),
    );

    // No @Idempotent decorator → pass through.
    if (!policy) {
      return next.handle();
    }

    const options = this.reflector.get<IdempotentOptions>(
      IDEMPOTENT_OPTIONS_KEY,
      execCtx.getHandler(),
    ) ?? {};

    return from(this.handle(execCtx, next, policy, options)).pipe(
      switchMap((obs) => obs),
    );
  }

  /**
   * Step 2–4: enforce the header policy and compose the dedup identity.
   * Returns null when an optional route has no header (pass through without
   * replay protection). Throws 400 for a missing required or malformed key,
   * and 401 (via `deviceClientId`) for a device route with no device.
   */
  private resolvePolicyAndKey(
    execCtx: ExecutionContext,
    policy: IdempotentPolicy,
    options: IdempotentOptions,
  ): ResolvedKey | null {
    const req = execCtx.switchToHttp().getRequest<IdempotentRequest>();
    const rawKey = req.headers[HEADER_NAME];
    const headerValue = Array.isArray(rawKey) ? rawKey[0] : rawKey;

    if (!headerValue) {
      if (policy === "required") {
        throw new BadRequestException({
          code: "idempotency_key_required",
          message:
            "This endpoint requires an Idempotency-Key header. Generate a UUIDv7 and include it with every retry.",
        });
      }
      return null;
    }
    if (!KEY_REGEX.test(headerValue)) {
      throw new BadRequestException({
        code: "idempotency_key_malformed",
        message:
          "Idempotency-Key must be 16–128 printable ASCII characters with no whitespace.",
      });
    }

    const method = req.method.toUpperCase();
    const routePath = req.route?.path ?? req.url;
    const cId = options.clientScope === "device" ? deviceClientId(execCtx) : clientId(execCtx);
    const tId = tenantId(execCtx) ?? "no-tenant";
    // RT-155: the resolved path params are bound into the store key.
    const storeKey = composeStoreKey({ method, routePath, params: req.params }, cId, headerValue);
    return {
      req,
      headerValue,
      routePath,
      route: `${method}:${routePath}`,
      clientId: cId,
      tenantId: tId,
      storeKey,
      replayForbidden: options.replay === "forbid",
      replayBodyOverrides: options.replayBodyOverrides ?? null,
      tuple: composeTuple(tId, storeKey),
      fingerprint: bodyFingerprint(req.body),
    };
  }

  /** Another request holds the in-progress marker for this tuple: 425. */
  private handleInFlight(execCtx: ExecutionContext, route: string): Observable<unknown> {
    recordIdempotencyInProgress({ route });
    return replyInProgress(execCtx);
  }

  /** Stored result for this key and body: release the marker, then replay or refuse (K3). */
  private async handleReplay(
    execCtx: ExecutionContext,
    key: ResolvedKey,
    entry: IdempotencyEntry,
  ): Promise<Observable<unknown>> {
    await this.marker.del(key.tuple);
    return replayOrRefuse(execCtx, key.route, key.replayForbidden, entry, key.replayBodyOverrides);
  }

  /** Same key, different body: release the marker, then 409 with its telemetry. */
  private async handleCollision(key: ResolvedKey): Promise<never> {
    await this.marker.del(key.tuple);
    return this.rejectCollision(key.req, key.route, key.routePath);
  }

  /**
   * Same key, different body — conflict. Always throws 409 after the
   * platform-axis counter and (on the unknown-items capture route only) the
   * catalog-axis counter + audit subject.
   */
  private rejectCollision(
    req: {
      context?: ResolvedContext;
      principal?: { userId?: string };
    },
    route: string,
    routePath: string,
  ): never {
    // Platform-axis observability (001): operator-dashboard counter.
    // Fires for EVERY idempotent route's collision — this is the
    // cross-cutting platform signal and is intentionally unscoped.
    recordIdempotencyConflict({ route });
    // The catalog-axis side effects below (FR-021c counter + FR-082
    // audit subject) are domain-specific to the 005 unknown-items
    // capture route and MUST NOT fire for unrelated idempotent routes
    // (e.g. POST /api/v1/memberships/invite). This global APP_INTERCEPTOR
    // sees every @Idempotent route, so we gate on the route template.
    // `routePath` is `req.route?.path` (or `req.url`); we match by
    // suffix so the check is agnostic to Express's leading-slash
    // normalization and to any future mount-prefix changes. The
    // `:id`-suffixed sibling routes (dismiss/link/create-product) do
    // not match `/catalog/unknown-items` exactly, so this is precise.
    // No HTTP-verb guard is needed: the only OTHER route whose path
    // ends in `/catalog/unknown-items` is the GET LIST endpoint, which
    // carries no @Idempotent decorator and so never reaches this
    // collision branch. A `method === "POST"` arm here would be a
    // permanently-uncovered branch (collision is POST-only by routing).
    const isUnknownItemsCaptureRoute =
      routePath.endsWith("/catalog/unknown-items");
    // Catalog-axis observability (005 FR-021c): per-tenant capture-flow
    // counter. Co-increments with the platform counter on a capture-route
    // collision — intentional, see signals.md §1.1.
    if (isUnknownItemsCaptureRoute) {
      recordIdempotencyTokenMismatch();
    }
    // Catalog-domain audit subject (005 FR-082): fire-and-forget.
    // The enqueue promise is NOT awaited — if the audit pipeline
    // rejects (BullMQ outage, Redis disconnect), the 409 contract
    // must NOT be replaced by an audit failure. The .catch() logs
    // and swallows. Mirrors AuditEmitterInterceptor's pattern.
    // Skipped when not on the capture route, or when AUDIT_JOB_ENQUEUER
    // is not wired (legacy test fixtures that don't import AuditModule).
    if (isUnknownItemsCaptureRoute && this.auditEnqueuer !== null) {
      const principal = req.principal;
      const ctx = req.context;
      const requestId = (req as unknown as { requestId?: string })
        .requestId;
      const payload: AuditJobPayload = {
        actor_user_id: principal?.userId ?? null,
        actor_label: null,
        tenant_id: ctx?.tenantId ?? null,
        store_id: ctx?.storeId ?? null,
        action: "unknown_item.idempotency_mismatch_rejected",
        target_type: null,
        target_id: null,
        request_id: requestId ?? null,
        metadata: null,
      };
      this.auditEnqueuer.enqueue(payload).catch((err: unknown) => {
        this.logger?.error(
          { err, action: payload.action },
          "IdempotencyInterceptor: catalog audit enqueue failed on collision",
        );
      });
    }
    throw new ConflictException({
      code: "idempotency_key_conflict",
      message:
        "The provided Idempotency-Key has already been used for a different request body. Generate a new key.",
    });
  }

  /**
   * Dispatcher (RT-1223). Policy and key → in-progress marker → stored
   * result → replay / collision / fresh execution.
   */
  private async handle(
    execCtx: ExecutionContext,
    next: CallHandler,
    policy: IdempotentPolicy,
    options: IdempotentOptions,
  ): Promise<Observable<unknown>> {
    const key = this.resolvePolicyAndKey(execCtx, policy, options);
    if (key === null) return next.handle();

    // Step 5: the in-progress marker is checked BEFORE the store lookup.
    const inflightTtlSec = options.inflightTtlSec ?? DEFAULT_INFLIGHT_TTL_SEC;
    if (!(await this.marker.trySet(key.tuple, inflightTtlSec))) {
      return this.handleInFlight(execCtx, key.route);
    }

    try {
      // Step 6: check the IdempotencyKeyStore.
      const stored = await this.store.findOrCreate(
        key.tenantId, null, key.clientId, key.storeKey, key.fingerprint,
      );
      if (stored.hit === true) return await this.handleReplay(execCtx, key, stored.entry);
      if (stored.hit === "collision") return await this.handleCollision(key);
      // Deliberately NOT awaited: a rejection from runFresh (e.g. the claim
      // write) bypasses this catch and leaves the marker to its TTL. This is
      // the pre-RT-1223 behaviour, pinned by the characterization matrix.
      return runFresh(this.freshAttempt(execCtx, next, key, options, stored.hit));
    } catch (err) {
      await this.marker.del(key.tuple).catch(() => undefined);
      throw err;
    }
  }

  private freshAttempt(
    execCtx: ExecutionContext,
    next: CallHandler,
    key: ResolvedKey,
    options: IdempotentOptions,
    hit: false | "in_progress",
  ): FreshAttempt {
    return {
      store: this.store,
      marker: this.marker,
      logger: this.logger,
      execCtx,
      next,
      route: key.route,
      tuple: key.tuple,
      tenantId: key.tenantId,
      clientId: key.clientId,
      storeKey: key.storeKey,
      fingerprint: key.fingerprint,
      replayTtlMs:
        options.replayTtlSec !== undefined
          ? options.replayTtlSec * 1000
          : 72 * 60 * 60 * 1000, // 72h default
      claimLeaseMs: options.claimLeaseSec !== undefined ? options.claimLeaseSec * 1000 : null,
      keepClaimOnUnknownCommit: options.keepClaimOnUnknownCommit === true,
      claimRetried: false,
      hit,
      keyFingerprint: keyFingerprint(key.headerValue),
      replayForbidden: key.replayForbidden,
      replayMarkerFields: options.replayMarkerFields ?? [],
      replayBodyOverrides: key.replayBodyOverrides,
    };
  }
}

interface FreshAttempt {
  store: IdempotencyKeyStore;
  marker: InProgressMarker;
  logger: Logger | undefined;
  execCtx: ExecutionContext;
  next: CallHandler;
  route: string;
  tuple: string;
  tenantId: string;
  clientId: string;
  storeKey: string;
  fingerprint: Buffer;
  replayTtlMs: number;
  /** RT-1325: the claim lease (`claimLeaseSec`); null = the claim lives as long as the replay record. */
  claimLeaseMs: number | null;
  /** RTV-76: a COMMIT whose outcome is unknown leaves the claim in place. */
  keepClaimOnUnknownCommit: boolean;
  /** RT-1325: a lost claim was already retried once (bounds the app/DB clock-skew loop). */
  claimRetried: boolean;
  hit: false | "in_progress";
  keyFingerprint: string;
  /** K3: store a non-secret marker instead of the body; never replay. */
  replayForbidden: boolean;
  replayMarkerFields: readonly string[];
  replayBodyOverrides: Readonly<Record<string, unknown>> | null;
}

async function runFresh(attempt: FreshAttempt): Promise<Observable<unknown>> {
  if (attempt.hit === "in_progress") {
    await attempt.marker.del(attempt.tuple);
    recordIdempotencyInProgress({ route: attempt.route });
    return replyInProgress(attempt.execCtx);
  }
  const now = Date.now();
  // The saved result's replay expiry (72 h default, or `replayTtlSec`).
  const expiresAt = new Date(now + attempt.replayTtlMs);
  // RT-1325 (R-03): the claim's own expiry. Default: the same as the replay
  // record (unchanged). An opted-in route claims for a short lease only, so
  // an orphaned claim stops answering 425 once it lapses. The claim's expiry
  // also identifies it: release and completion below touch only this claim.
  const claimExpiresAt = attempt.claimLeaseMs === null ? expiresAt : new Date(now + attempt.claimLeaseMs);
  const claimed = await attempt.store.claim({
    tenantId: attempt.tenantId,
    storeId: null,
    clientId: attempt.clientId,
    key: attempt.storeKey,
    fingerprint: attempt.fingerprint,
    expiresAt: claimExpiresAt,
  });
  if (claimed === "conflict") return lostClaim(attempt);
  const keyFp = attempt.keyFingerprint;
  // RT-1325: every degraded path below leaves the claim in place until it
  // expires (retries answer 425 until then); the log says when.
  const degraded = { route: attempt.route, key_fingerprint: keyFp, claim_expires_at: claimExpiresAt.toISOString() };
  return attempt.next.handle().pipe(
        catchError((err: unknown) => from(settleFailedClaim(attempt, claimExpiresAt, degraded, err)).pipe(
          map(() => {
            throw err;
          }),
        )),
        concatMap(async (responseBody: unknown) => {
            // Save the successful response for future replays.
            // T539a — preserve the handler's actual status (200, 201, 202, …)
            // rather than hard-coding CREATED. Handlers that use
            // `@Res({ passthrough: true })` to branch status (e.g.,
            // 005 unknown-items capture: 200 resolved / 201 unknown) rely on
            // this so replay returns the same status as the original response.
            // K3: a non-replayable route stores only the status plus an
            // allowlisted marker — the secret never reaches Redis or Postgres.
            // The client still receives the real `responseBody` below.
            const result: StoredResult = {
              status: attempt.execCtx.switchToHttp().getResponse<{ statusCode: number }>().statusCode,
              body: attempt.replayForbidden
                ? nonReplayableMarker(responseBody, attempt.replayMarkerFields)
                : responseBody,
            };
            await attempt.store.save(
              attempt.tenantId,
              null,
              attempt.clientId,
              attempt.storeKey,
              attempt.fingerprint,
              result,
              expiresAt,
              claimExpiresAt,
            ).catch((err: unknown) => {
              // ADR 0010 D1 (audit M-5): the replay-record save is best-effort, but
              // a SILENT failure hides that idempotency is degraded — a later retry
              // re-executes the handler (for settlement intents, which have no second
              // dedup layer, that means duplicate receivable rows). Log+swallow so the
              // degradation is observable; do NOT re-throw (the side effect already
              // happened — failing the request now would only hide it and is
              // incoherent with ADR 0009 D3 fail-open). The metric/alert counter is
              // AD-TOOL-003-phase-gated and lands separately; this is the warn-log half.
              // RT-1325: `claim_expires_at` says how long the leftover claim
              // still answers 425 before a retry may re-execute the handler.
              attempt.logger?.warn(
                { ...degraded, err },
                "IdempotencyInterceptor: replay-record save failed; idempotency degraded (response returned, retry may re-execute handler)",
              );
            });
            return responseBody;
          }),
        finalize(() => {
          // Best-effort marker cleanup on any exit (success or error).
          // Runs after concatMap's save promise settles, so a retry cannot
          // pass the marker while the completion write is still in flight.
          attempt.marker.del(attempt.tuple).catch(() => undefined);
        }),
      );
}

/** After a handler error: drop this request's claim so a retry can run, or keep it (RTV-76). Never throws. */
async function settleFailedClaim(
  attempt: FreshAttempt,
  claimExpiresAt: Date,
  degraded: Record<string, unknown>,
  err: unknown,
): Promise<void> {
  if (attempt.keepClaimOnUnknownCommit && isCommitOutcomeUnknown(err)) {
    attempt.logger?.warn(
      { ...degraded, err },
      "IdempotencyInterceptor: the outcome of COMMIT is unknown; the claim stays until claim_expires_at so a retry cannot apply the request twice",
    );
    return;
  }
  await attempt.store.releaseClaim({
    tenantId: attempt.tenantId,
    storeId: null,
    clientId: attempt.clientId,
    key: attempt.storeKey,
    claimExpiresAt,
  }).catch((releaseErr: unknown) => {
    // RT-1325 (R-03): a failed release must not replace the handler's
    // own error (a 4xx would become a 500), and must not be silent.
    attempt.logger?.warn(
      { ...degraded, err: releaseErr },
      "IdempotencyInterceptor: claim release failed after a handler error; the claim stays until claim_expires_at",
    );
  });
}

async function lostClaim(attempt: FreshAttempt): Promise<Observable<unknown>> {
  const again = await attempt.store.findOrCreate(
    attempt.tenantId,
    null,
    attempt.clientId,
    attempt.storeKey,
    attempt.fingerprint,
  );
  await attempt.marker.del(attempt.tuple);
  if (again.hit === true) {
    return replayOrRefuse(attempt.execCtx, attempt.route, attempt.replayForbidden, again.entry, attempt.replayBodyOverrides);
  }
  if (again.hit === "collision") {
    throw new ConflictException({
      code: "idempotency_key_conflict",
      message:
        "The provided Idempotency-Key has already been used for a different request body. Generate a new key.",
    });
  }
  // RT-1325: the lookup uses the app clock and the claim insert the database
  // clock. When the app runs ahead, a claim the lookup sees as lapsed is still
  // live for the insert: miss, conflict, miss, conflict… Retry the claim once
  // (the winner may have released it), then answer 425 like a live claim.
  if (again.hit === "in_progress" || attempt.claimRetried) {
    recordIdempotencyInProgress({ route: attempt.route });
    return replyInProgress(attempt.execCtx);
  }
  return runFresh({ ...attempt, hit: false, claimRetried: true });
}

/**
 * Replay a stored result, or refuse it (K3): a non-replayable route, or a
 * stored non-replayable marker, is never replayed as a 2xx — the secret was
 * never stored, so the only answer is 409.
 */
function replayOrRefuse(
  execCtx: ExecutionContext,
  route: string,
  replayForbidden: boolean,
  entry: IdempotencyEntry,
  overrides: Readonly<Record<string, unknown>> | null = null,
): Observable<never> {
  if (replayForbidden || isNonReplayableMarker(entry.result.body)) {
    recordIdempotencyConflict({ route });
    throw idempotencyConflict(NON_REPLAYABLE_MESSAGE);
  }
  recordIdempotencyReplay({ route });
  return replyReplay(execCtx, entry.result.status, withReplayOverrides(entry.result.body, overrides));
}

/** RT-1112: a replayed object body with the route's `replayBodyOverrides` applied. */
export function withReplayOverrides(body: unknown, overrides: Readonly<Record<string, unknown>> | null): unknown {
  if (overrides === null || typeof body !== "object" || body === null || Array.isArray(body)) return body;
  return { ...(body as Record<string, unknown>), ...overrides };
}

function replyInProgress(execCtx: ExecutionContext): Observable<never> {
  const rawRes = execCtx.switchToHttp().getResponse<{
    status(code: number): unknown;
    setHeader(name: string, value: string): void;
    json(body: unknown): void;
  }>();
  rawRes.setHeader("Retry-After", "2");
  rawRes.status(425 as unknown as number);
  rawRes.json({ error: "idempotency_in_progress", retryAfterSec: 2 });
  return EMPTY;
}

function replyReplay(
  execCtx: ExecutionContext,
  status: number,
  body: unknown,
): Observable<never> {
  const rawRes = execCtx.switchToHttp().getResponse<{
    status(code: number): unknown;
    setHeader(name: string, value: string): void;
    json(body: unknown): void;
  }>();
  rawRes.setHeader("Idempotent-Replayed", "true");
  rawRes.status(status);
  rawRes.json(body);
  return EMPTY;
}
