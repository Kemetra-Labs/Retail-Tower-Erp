/**
 * Pricing projection metrics — RTV-20 B3 (spec 044 §14.5). `assertMetricLabels` runs at module
 * load and refuses any label outside the `pricing-projection.labels.ts` entry.
 */
import { assertMetricLabels, getMeter, type Counter } from "@data-pulse-2/shared";

assertMetricLabels("pricing_projection_error_total", ["reason"]);

const _errors: Counter = getMeter("api").createCounter("pricing_projection_error_total", {
  description:
    "Stretches of a store pricing projection the resolver answered with an error, by reason (spec 044 §14.5 B3; RTV-20). Each is served to tills as a gap: the product is not sellable there. Counted once per projection built.",
});

export function recordProjectionErrors(reason: string, count: number): void {
  _errors.add(count, { reason });
}
