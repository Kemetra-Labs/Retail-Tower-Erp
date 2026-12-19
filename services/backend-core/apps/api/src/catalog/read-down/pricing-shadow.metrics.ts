/**
 * Pricing shadow metrics — RTV-19 (spec 044 §5.1, PR-11).
 *
 * `assertMetricLabels` runs at module load and refuses any label outside the
 * `pricing-shadow.labels.ts` entry. Instruments are no-ops until an OTel
 * MetricReader is registered.
 */
import { assertMetricLabels, getMeter, type Counter } from "@data-pulse-2/shared";
import type { ShadowPairClass } from "../store-resolution/sell-path-pricing.port";

assertMetricLabels("pricing_shadow_mismatch_total", ["class"]);
assertMetricLabels("pricing_shadow_failure_total", []);

const meter = getMeter("api");

const _mismatch: Counter = meter.createCounter("pricing_shadow_mismatch_total", {
  description:
    "Read-down rows served by legacy whose Pricing resolution at the same instant was not equal, by equivalence class (spec 044 §5.1; RTV-19). Strict equivalence for cutover needs unexplained = 0.",
});

const _failure: Counter = meter.createCounter("pricing_shadow_failure_total", {
  description:
    "Read-down shadow comparisons that threw (spec 044 §5.1; RTV-19). The read itself is unaffected. Unlabeled.",
});

/** A SIGNAL: never changes what the read serves. */
export function recordPricingShadowMismatch(cls: Exclude<ShadowPairClass, "equal">, count: number): void {
  _mismatch.add(count, { class: cls });
}

export function recordPricingShadowFailure(): void {
  _failure.add(1);
}
