/**
 * `sale_discount_approver_unverified_total` (owner decision 2026-12-09, security audit, "accept and flag").
 *
 * One increment per discounted line of a FIRST capture whose approver failed the standing check
 * (`sale-discount-approver-check.ts`): a closed `reason` and the till's closed `authority_source` claim only.
 * The tenant, store, sale, line and users are on the `sale_lines` row, never metric labels (Constitution §XIV).
 * `assertMetricLabels` runs at module load, so a label outside the allowlist fragment throws before any record.
 * Instruments are no-ops until an OTel MetricReader is registered.
 */
import { assertMetricLabels, getMeter, type Attributes, type Counter } from "@data-pulse-2/shared";

import type { CaptureSaleLineDiscountDto } from "./dto/capture-sale-request.dto";

assertMetricLabels("sale_discount_approver_unverified_total", ["reason", "authority_source"]);

/** The standing findings that are counted (never `verified`, never `approver_not_sent`). */
export type DiscountApproverFinding = "inactive_membership" | "not_manager" | "no_store_access";

/** Attributes of `sale_discount_approver_unverified_total`: two closed sets, nothing else. */
export interface SaleDiscountApproverUnverifiedAttrs {
  readonly reason: DiscountApproverFinding;
  readonly authority_source: CaptureSaleLineDiscountDto["authoritySource"];
}

const _unverified: Counter = getMeter("api").createCounter("sale_discount_approver_unverified_total", {
  description:
    "Discounted sale lines first captured with an approver that failed the server's standing check (owner decision 2026-12-09, accept and flag): no active membership, no owner / tenant_admin / store_manager role, or no access to the sale's store. The sale is captured regardless and the verdict is stored on the line. Labeled by the closed `reason` and the till's `authority_source` claim only; no tenant, store, sale or user label.",
});

/** Increment once per unverified discounted line. A SIGNAL: the caller never lets it change the capture. */
export function recordSaleDiscountApproverUnverified(attrs: SaleDiscountApproverUnverifiedAttrs): void {
  _unverified.add(1, attrs as unknown as Attributes);
}
