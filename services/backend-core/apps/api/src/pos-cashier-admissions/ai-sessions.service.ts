/**
 * CashierAiSessionsService — the cashier AI operator session (RT-1700, RT-1645 slice d; Confluence 104988673 §3, §7;
 * contract `pos-cashier-ai-sessions.openapi.yaml`).
 *
 * The admission stays the authority. An AI session is bound to one LIVE admission on one device and lives at most
 * `min(now + TTL, admission.expires_at)`. This module owns the session rows and every admission read; the AI layer
 * (the kill switch and the tenant entitlement) is reached only through the `MintGate` the caller passes, so nothing
 * here imports an AI module (`pos-isolation.spec.ts`).
 *
 * `mint` runs in ONE tenant-scoped transaction and decides in the contract's outcome order (401 is the device
 * guard's, 400 the DTO pipe's):
 *
 *   1. lock the mint key, then the admission's authorization locks SHARED and the cashier lock (the order admissions
 *      use, so a concurrent authorization end either commits first or waits for this mint), then read the clock once
 *   2. same key, different body → 409
 *   3. a live session minted with this key and body is a replay candidate
 *   4. not a replay and over the per-device mint limit → 429
 *   5. system kill switch → `unavailable feature_disabled_system`, before any admission read
 *   6. admission (exists, this device, this user, live), eligibility, suspension → generic 403 `refused`
 *   7. tenant entitlement → `unavailable <code>`
 *   8. replay → re-issue the token of the SAME session (only its digest is stored, so the original cannot be
 *      returned); otherwise end the admission's live session (`superseded`) and insert a new one
 *
 * `verify` is the per-call live check of `AiOperatorAuthGuard` (§7 step 2): the session, its admission, the cashier's
 * eligibility and suspension, all read live. A failure ends the session with the matching `end_reason` and answers
 * `ended` (or `expired` when only its own TTL passed). A token presented by another device never ends the session.
 */
import { createHash, randomBytes } from "node:crypto";

import type { Logger } from "@data-pulse-2/shared";
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import type { CashierAiSessionPolicy } from "./ai-sessions.config";
import type { AdmissionState, AiSessionEndReason, AiSessionRow, AiSessionStore } from "./ai-sessions.repository";
import { ADMISSION_AUDIT_ACTIONS, type AdmissionAuditEvent, type AdmissionAuditWriter } from "./cashier-admissions.audit";
import type { AdmissionStore } from "./cashier-admissions.repository";
import type { TenantTransaction } from "./cashier-admissions.service";
import type { CashierEligibilityReader } from "./cashier-eligibility";
import type { DeviceScope } from "./device-scope";
import type { TakeoverLimit } from "./takeover-rate-limit";

const AI_SESSION_AUDIENCE = "rt.pos.cashier_ai";

/** The `X-RT-AI-Session` token: 256 random bits, base64url without padding. */
const AI_SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The AI Gateway's own `unavailable` codes (contract `PosCashierAiSessionUnavailable`). */
export type AiUnavailableCode =
  | "feature_disabled_system"
  | "not_entitled"
  | "feature_disabled_tenant"
  | "tenant_inactive"
  | "entitlement_unavailable";

/** The cashier a session acts for, as the device and the admission prove it. */
export interface AiOperatorIdentity {
  readonly tenantId: string;
  readonly storeId: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly admissionId: string;
}

/** A live, verified AI session. */
interface VerifiedAiOperator extends AiOperatorIdentity {
  readonly aiSessionId: string;
}

/** The AI-side checks of a mint, supplied by the caller (the AI layer). */
export interface MintGate {
  /** The system kill switch, read before any admission read. */
  systemUnavailable(): AiUnavailableCode | null;
  /** The tenant entitlement for the cashier AI features, after the admission checks. */
  entitlement(cashier: AiOperatorIdentity): Promise<AiUnavailableCode | null>;
}

interface MintRequest {
  readonly admission_id: string;
  readonly user_id: string;
  readonly idempotency_key: string;
}

interface MintedBody {
  readonly kind: "minted";
  readonly ai_session_id: string;
  readonly ai_session_token: string;
  readonly audience: typeof AI_SESSION_AUDIENCE;
  readonly expires_at: string;
  readonly ttl_seconds: number;
  readonly server_time: string;
}

export type MintOutcome =
  | { readonly kind: "minted"; readonly body: MintedBody }
  | { readonly kind: "unavailable"; readonly code: AiUnavailableCode }
  | { readonly kind: "refused"; readonly admissionEnded?: "authorization_revoked" }
  | { readonly kind: "idempotency_conflict" }
  | { readonly kind: "rate_limited" };

export type VerifyOutcome =
  | { readonly kind: "valid"; readonly operator: VerifiedAiOperator }
  | { readonly kind: "invalid"; readonly state: "expired" | "ended" };

/** Server-side mint refusal categories (contract `Refused`): logged and audited, never returned. */
export type AiMintRefusal =
  | "admission_not_found"
  | "admission_not_on_device"
  | "admission_not_live"
  | "user_mismatch"
  | "cashier_ineligible"
  | "cashier_suspended";

export interface AiSessionPorts {
  readonly tx: TenantTransaction;
  readonly sessions: AiSessionStore;
  readonly admissions: Pick<AdmissionStore, "clock" | "lockAuthorizationShared" | "lockCashier" | "endedByAuthorizationLoss">;
  readonly eligibility: Pick<CashierEligibilityReader, "check" | "isSuspended">;
  readonly mintLimit: TakeoverLimit;
  readonly audit: AdmissionAuditWriter;
  readonly logger: Pick<Logger, "warn">;
  readonly policy: () => CashierAiSessionPolicy;
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** sha256 of an `X-RT-AI-Session` token; the only form the server stores or compares. */
export function aiSessionTokenDigest(token: string): Buffer {
  return sha256(token);
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

const INVALID_ENDED: VerifyOutcome = { kind: "invalid", state: "ended" };
const INVALID_EXPIRED: VerifyOutcome = { kind: "invalid", state: "expired" };

interface MintContext {
  readonly client: PoolClient;
  readonly at: Date;
  readonly scope: DeviceScope;
  readonly body: MintRequest;
  readonly keyHash: Buffer;
  readonly policy: CashierAiSessionPolicy;
  readonly requestId: string | null;
}

/** The admission's state, judged at `at` against the session it should carry. */
function admissionCause(admission: AdmissionState | null, owner: { deviceId: string; userId: string }, at: Date): AiSessionEndReason | null {
  if (admission === null || admission.deviceId !== owner.deviceId || admission.userId !== owner.userId) return "admission_ended";
  if (admission.endedAt !== null) return admission.endReason === "authorization_revoked" ? "authorization_revoked" : "admission_ended";
  return admission.expiresAt.getTime() > at.getTime() ? null : "admission_ended";
}

/** Why the claimed admission cannot carry a new session, or null when it can. */
function mintAdmissionRefusal(admission: AdmissionState | null, ctx: MintContext): AiMintRefusal | null {
  if (admission === null || admission.storeId !== ctx.scope.storeId) return "admission_not_found";
  if (admission.deviceId !== ctx.scope.deviceId) return "admission_not_on_device";
  if (admission.userId !== ctx.body.user_id) return "user_mismatch";
  const live = admission.endedAt === null && admission.expiresAt.getTime() > ctx.at.getTime();
  return live ? null : "admission_not_live";
}

function isLive(session: AiSessionRow, at: Date): boolean {
  return session.endedAt === null && session.expiresAt.getTime() > at.getTime();
}

/** Whole seconds the session has left, at least 1 (`ttl_seconds` minimum). */
function remainingSeconds(expiresAt: Date, at: Date): number {
  return Math.max(1, Math.floor((expiresAt.getTime() - at.getTime()) / 1000));
}

export class CashierAiSessionsService {
  constructor(private readonly ports: AiSessionPorts) {}

  // -------------------------------------------------------------------------
  // mint
  // -------------------------------------------------------------------------

  async mint(scope: DeviceScope, body: MintRequest, gate: MintGate, requestId: string | null): Promise<MintOutcome> {
    const keyHash = sha256(body.idempotency_key);
    const policy = this.ports.policy();
    // Read BEFORE the transaction: the entitlement checker takes its own PG_POOL connection, and asking for a second
    // connection while this mint holds one (and the tenant's authorization lock) can exhaust the pool. The answer
    // is applied inside, in the contract's order (after the admission and cashier checks).
    const cashier: AiOperatorIdentity = { ...scope, userId: body.user_id, admissionId: body.admission_id };
    const entitlement = gate.systemUnavailable() === null ? await gate.entitlement(cashier) : null;
    return await this.ports.tx(scope.tenantId, async (client) => {
      await this.ports.sessions.lockMintKey(client, scope, keyHash);
      await this.ports.admissions.lockAuthorizationShared(client, scope, body.user_id);
      await this.ports.admissions.lockCashier(client, scope, body.user_id);
      const at = await this.ports.admissions.clock(client);
      return this.mintInTx({ client, at, scope, body, keyHash, policy, requestId }, gate, entitlement);
    });
  }

  private async mintInTx(ctx: MintContext, gate: MintGate, entitlement: AiUnavailableCode | null): Promise<MintOutcome> {
    const prior = await this.ports.sessions.findByMintKey(ctx.client, ctx.scope, ctx.keyHash);
    if (prior && (prior.admissionId !== ctx.body.admission_id || prior.userId !== ctx.body.user_id)) {
      return { kind: "idempotency_conflict" };
    }
    const replay = prior !== null && isLive(prior, ctx.at) ? prior : null;
    if (replay === null && !(await this.ports.mintLimit.allow(ctx.scope.deviceId, ctx.policy.mintLimit))) {
      return { kind: "rate_limited" };
    }

    const system = gate.systemUnavailable();
    if (system !== null) return { kind: "unavailable", code: system };

    const admission = await this.ports.sessions.readAdmission(ctx.client, ctx.scope.tenantId, ctx.body.admission_id);
    const refusal = mintAdmissionRefusal(admission, ctx) ?? (await this.cashierRefusal(ctx));
    if (refusal !== null) return this.refuse(ctx, refusal);

    if (entitlement !== null) return { kind: "unavailable", code: entitlement };

    // A replay whose session was ended meanwhile (an `end` or a per-call check takes none of the mint locks) mints a
    // new session instead of answering with a token that was never stored.
    if (replay !== null) {
      const reissued = await this.reissue(ctx, replay);
      if (reissued !== null) return reissued;
      // The replay fell back to a new session: it skipped the mint budget above, so charge it now.
      if (!(await this.ports.mintLimit.allow(ctx.scope.deviceId, ctx.policy.mintLimit))) return { kind: "rate_limited" };
    }
    return this.mintNew(ctx, admission!);
  }

  private async cashierRefusal(ctx: MintContext): Promise<AiMintRefusal | null> {
    const eligibility = await this.ports.eligibility.check(ctx.client, ctx.scope, ctx.body.user_id);
    if (!eligibility.eligible) return "cashier_ineligible";
    const suspended = await this.ports.eligibility.isSuspended(ctx.client, ctx.scope, ctx.body.user_id);
    return suspended ? "cashier_suspended" : null;
  }

  private async refuse(ctx: MintContext, refusal: AiMintRefusal): Promise<MintOutcome> {
    this.ports.logger.warn({ request_id: ctx.requestId, refusal }, "cashier AI session mint refused");
    await this.record(ctx.client, {
      scope: ctx.scope,
      action: ADMISSION_AUDIT_ACTIONS.aiSessionRefused,
      actorUserId: null,
      targetId: null,
      requestId: ctx.requestId,
      metadata: {
        device_id: ctx.scope.deviceId,
        user_id: ctx.body.user_id,
        admission_id: ctx.body.admission_id,
        category: refusal,
      },
    });
    // The pos-cashier-admissions 1.3.0-draft rule (RT-1619 D5): only this device's own latest admission of the
    // claimed cashier, ended by authorization loss, and never for a suspension.
    if (
      refusal !== "cashier_suspended" &&
      (await this.ports.admissions.endedByAuthorizationLoss(ctx.client, ctx.scope, ctx.body.user_id))
    ) {
      return { kind: "refused", admissionEnded: "authorization_revoked" };
    }
    return { kind: "refused" };
  }

  /** A fresh token for the live session `session`, or null when it is no longer live (nothing written). */
  private async reissue(ctx: MintContext, session: AiSessionRow): Promise<MintOutcome | null> {
    const token = newToken();
    if (!(await this.ports.sessions.reissue(ctx.client, ctx.scope.tenantId, session.id, aiSessionTokenDigest(token)))) {
      return null;
    }
    await this.recordSession(ctx, ADMISSION_AUDIT_ACTIONS.aiSessionReissued, session.id, {});
    return { kind: "minted", body: mintedBody(session.id, token, session.expiresAt, ctx.at) };
  }

  private async mintNew(ctx: MintContext, admission: AdmissionState): Promise<MintOutcome> {
    const superseded = await this.ports.sessions.supersede(ctx.client, ctx.scope.tenantId, ctx.body.admission_id, ctx.at);
    // sequential: the audit rows share the transaction's one PoolClient.
    for (const prior of superseded) {
      await this.recordSession(ctx, ADMISSION_AUDIT_ACTIONS.aiSessionEnded, prior.id, { end_reason: prior.reason });
    }
    const id = newId();
    const token = newToken();
    const expiresAt = new Date(Math.min(ctx.at.getTime() + ctx.policy.ttlSeconds * 1000, admission.expiresAt.getTime()));
    await this.ports.sessions.insert(ctx.client, {
      id,
      scope: ctx.scope,
      userId: ctx.body.user_id,
      admissionId: ctx.body.admission_id,
      tokenHash: aiSessionTokenDigest(token),
      mintKeyHash: ctx.keyHash,
      at: ctx.at,
      expiresAt,
    });
    await this.recordSession(ctx, ADMISSION_AUDIT_ACTIONS.aiSessionMinted, id, { expires_at: expiresAt.toISOString() });
    return { kind: "minted", body: mintedBody(id, token, expiresAt, ctx.at) };
  }

  private async recordSession(ctx: MintContext, action: AdmissionAuditEvent["action"], sessionId: string, extra: Record<string, unknown>): Promise<void> {
    await this.record(ctx.client, {
      scope: ctx.scope,
      action,
      actorUserId: ctx.body.user_id,
      targetId: sessionId,
      targetType: "cashier_ai_session",
      requestId: ctx.requestId,
      metadata: {
        device_id: ctx.scope.deviceId,
        user_id: ctx.body.user_id,
        admission_id: ctx.body.admission_id,
        ai_session_id: sessionId,
        ...extra,
      },
    });
  }

  // -------------------------------------------------------------------------
  // end
  // -------------------------------------------------------------------------

  /** Idempotent and non-disclosing: only this device's live session changes; the answer never differs. */
  async end(scope: DeviceScope, aiSessionId: string, requestId: string | null): Promise<{ readonly kind: "ended" }> {
    await this.ports.tx(scope.tenantId, async (client) => {
      const at = await this.ports.admissions.clock(client);
      const ended = await this.ports.sessions.endOwned(client, scope, aiSessionId, at);
      const metadata =
        ended === null
          ? { device_id: scope.deviceId, ai_session_id: aiSessionId, changed: false }
          : {
              device_id: scope.deviceId,
              user_id: ended.userId,
              admission_id: ended.admissionId,
              ai_session_id: aiSessionId,
              end_reason: ended.endReason,
              changed: true,
            };
      await this.record(client, {
        scope,
        action: ADMISSION_AUDIT_ACTIONS.aiSessionEnded,
        actorUserId: ended?.userId ?? null,
        targetId: ended === null ? null : aiSessionId,
        targetType: "cashier_ai_session",
        requestId,
        metadata,
      });
    });
    return { kind: "ended" };
  }

  // -------------------------------------------------------------------------
  // verify (the per-call live check)
  // -------------------------------------------------------------------------

  async verify(scope: DeviceScope, token: string, requestId: string | null): Promise<VerifyOutcome> {
    if (!AI_SESSION_TOKEN_PATTERN.test(token)) return INVALID_ENDED;
    return await this.ports.tx(scope.tenantId, async (client) => {
      const session = await this.ports.sessions.findByToken(client, scope.tenantId, aiSessionTokenDigest(token));
      if (session === null) return INVALID_ENDED;
      // Case F-7 #3: another device's bearer. Refused, and the session is NOT ended, so a forged pairing cannot end it.
      if (session.deviceId !== scope.deviceId || session.storeId !== scope.storeId) {
        this.ports.logger.warn({ request_id: requestId, ai_session_id: session.id }, "cashier AI session presented by another device");
        return INVALID_ENDED;
      }
      if (session.endedAt !== null) return session.endReason === "expired" ? INVALID_EXPIRED : INVALID_ENDED;
      const at = await this.ports.admissions.clock(client);
      const cause = await this.liveCause(client, scope, session, at);
      if (cause !== null) {
        await this.endOnCheck(client, scope, session, { at, reason: cause, requestId });
        return INVALID_ENDED;
      }
      if (session.expiresAt.getTime() <= at.getTime()) {
        await this.endOnCheck(client, scope, session, { at, reason: "expired", requestId });
        return INVALID_EXPIRED;
      }
      return { kind: "valid", operator: { ...scope, userId: session.userId, admissionId: session.admissionId, aiSessionId: session.id } };
    });
  }

  /** §7 step 2: the admission, then the cashier's eligibility and suspension, all read live. */
  private async liveCause(client: PoolClient, scope: DeviceScope, session: AiSessionRow, at: Date): Promise<AiSessionEndReason | null> {
    const admission = await this.ports.sessions.readAdmission(client, scope.tenantId, session.admissionId);
    const cause = admissionCause(admission, session, at);
    if (cause !== null) return cause;
    const eligibility = await this.ports.eligibility.check(client, scope, session.userId);
    if (!eligibility.eligible) return "cashier_ineligible";
    return (await this.ports.eligibility.isSuspended(client, scope, session.userId)) ? "cashier_suspended" : null;
  }

  private async endOnCheck(
    client: PoolClient,
    scope: DeviceScope,
    session: AiSessionRow,
    end: { readonly at: Date; readonly reason: AiSessionEndReason; readonly requestId: string | null },
  ): Promise<void> {
    const changed = await this.ports.sessions.end(client, scope.tenantId, { id: session.id, at: end.at, reason: end.reason });
    if (!changed) return;
    this.ports.logger.warn({ request_id: end.requestId, ai_session_id: session.id, end_reason: end.reason }, "cashier AI session ended");
    await this.record(client, {
      scope,
      action: ADMISSION_AUDIT_ACTIONS.aiSessionEnded,
      actorUserId: session.userId,
      targetId: session.id,
      targetType: "cashier_ai_session",
      requestId: end.requestId,
      metadata: {
        device_id: scope.deviceId,
        user_id: session.userId,
        admission_id: session.admissionId,
        ai_session_id: session.id,
        end_reason: end.reason,
      },
    });
  }

  private async record(client: PoolClient, event: AdmissionAuditEvent): Promise<void> {
    await this.ports.audit.record(client, event);
  }
}

function mintedBody(id: string, token: string, expiresAt: Date, at: Date): MintedBody {
  return {
    kind: "minted",
    ai_session_id: id,
    ai_session_token: token,
    audience: AI_SESSION_AUDIENCE,
    expires_at: expiresAt.toISOString(),
    ttl_seconds: remainingSeconds(expiresAt, at),
    server_time: at.toISOString(),
  };
}
