import {
  METRICS,
  METRIC_IDS,
  SALES_SUMMARY_SOURCE,
  deltaTone,
  isSystemMetric,
  metricDefinition,
} from "@/lib/metricRegistry";
import * as metricStub from "@/metrics/metricRegistry";
import { describe, expect, it } from "vitest";

// RT-1780 (Insights I0): each moved module's old path re-exports the same values, so no importer changes.
// RT-1750: the posting-health and sales-daily stubs went with their retired classic screens.
// Named imports only: a namespace walk of the moved modules would hide their unused types from knip.
describe("Insights shared parts keep their old paths", () => {
  it("metrics/metricRegistry re-exports lib/metricRegistry", () => {
    expect(metricStub.METRICS).toBe(METRICS);
    expect(metricStub.METRIC_IDS).toBe(METRIC_IDS);
    expect(metricStub.SALES_SUMMARY_SOURCE).toBe(SALES_SUMMARY_SOURCE);
    expect(metricStub.deltaTone).toBe(deltaTone);
    expect(metricStub.isSystemMetric).toBe(isSystemMetric);
    expect(metricStub.metricDefinition).toBe(metricDefinition);
  });
});
