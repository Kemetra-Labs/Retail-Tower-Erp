/**
 * Support access signal (RTV-58). Same two-layer label policy as the other
 * metric files: `assertMetricLabels` at module load, and a helper parameter
 * type that admits only the declared label keys.
 */
import { assertMetricLabels, getMeter, type Attributes, type Counter } from "@data-pulse-2/shared";

/** The closed `class` values: the classes of `support-access.registry.ts` (the caller's types must match). */
type SupportAccessMetricClass =
  | "platform"
  | "view"
  | "repair:tills"
  | "repair:sync"
  | "repair:connection"
  | "never";

assertMetricLabels("support_access_request_total", ["class", "route"]);

const _supportAccessRequest: Counter = getMeter("api").createCounter("support_access_request_total", {
  description:
    "Platform staff requests admitted in a tenant, by support access class and route template (RTV-58). Emitted only when SUPPORT_ACCESS_MODE is report. Never refuses. No user, tenant or store label.",
});

interface SupportAccessRequestAttrs {
  class: SupportAccessMetricClass;
  /** Route template, never the concrete path. */
  route: string;
}

/** Increment support_access_request_total{class,route}. A SIGNAL: never changes the decision. */
export function recordSupportAccessRequest(attrs: SupportAccessRequestAttrs): void {
  _supportAccessRequest.add(1, attrs as unknown as Attributes);
}
