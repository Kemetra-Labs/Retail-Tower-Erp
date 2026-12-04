/**
 * The AI-side checks of a cashier AI session mint (RT-1700, RT-1645 §3.1): the system kill switch (layer 0) and the
 * tenant entitlement (layer 6) for the POS cashier AI features. Both answer with the AI Gateway's own `unavailable`
 * codes, so the terminal hides AI exactly when the Gateway would refuse every cashier feature.
 */
import { Injectable } from "@nestjs/common";

import { AiEntitlementChecker, POS_CASHIER_AI_FEATURES, type AiCheckDenyReason } from "../../ai-entitlements";
import type { ResolvedContext } from "../../context";
import type { AiOperatorIdentity, AiUnavailableCode, MintGate } from "../../pos-cashier-admissions";
import { readAiGatewayRuntime } from "../gateway/ai-gateway.runtime";

/** Entitlement refusals the contract names as themselves; every other refusal is `not_entitled` or fails closed. */
const AS_IS: ReadonlySet<string> = new Set<AiUnavailableCode>(["not_entitled", "feature_disabled_tenant", "tenant_inactive"]);
const NOT_ENTITLED: ReadonlySet<string> = new Set(["trial_expired", "grace_read_only"]);

export function unavailableCode(reason: AiCheckDenyReason): AiUnavailableCode {
  if (AS_IS.has(reason)) return reason as AiUnavailableCode;
  return NOT_ENTITLED.has(reason) ? "not_entitled" : "entitlement_unavailable";
}

/** The cashier as the `ai_operator` principal the checker accepts: one tenant, one store (the device's). */
export function aiOperatorContext(cashier: AiOperatorIdentity, aiSessionId: string | null): ResolvedContext {
  return {
    userId: cashier.userId,
    tenantId: cashier.tenantId,
    storeId: cashier.storeId,
    isPlatformAdmin: false,
    source: "ai_operator",
    storeAccess: { kind: "specific", storeIds: [cashier.storeId] },
    ...(aiSessionId === null
      ? {}
      : { aiOperator: { aiSessionId, admissionId: cashier.admissionId, deviceId: cashier.deviceId } }),
  };
}

@Injectable()
export class CashierAiMintGate implements MintGate {
  constructor(private readonly checker: AiEntitlementChecker) {}

  systemUnavailable(): AiUnavailableCode | null {
    return readAiGatewayRuntime().isEnabled() ? null : "feature_disabled_system";
  }

  /** Allowed when ANY cashier feature is entitled for this store; otherwise the first feature's reason. */
  async entitlement(cashier: AiOperatorIdentity): Promise<AiUnavailableCode | null> {
    const ctx = aiOperatorContext(cashier, null);
    let first: AiUnavailableCode | null = null;
    // sequential: stop at the first entitled feature (one read for today's single feature).
    for (const featureId of POS_CASHIER_AI_FEATURES) {
      const outcome = await this.checker.evaluate(ctx, featureId, [cashier.storeId]);
      if (outcome.allowed) return null;
      first ??= unavailableCode(outcome.reason);
    }
    return first ?? "not_entitled";
  }
}
