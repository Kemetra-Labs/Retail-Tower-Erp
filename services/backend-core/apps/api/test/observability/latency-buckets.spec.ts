/**
 * RT-1765 (PERF-INF-01) — `http_request_duration_seconds` declares seconds-scale
 * buckets. Without explicit advice the OTel SDK uses millisecond-scale default
 * boundaries, so every request (recorded in seconds) lands in the first bucket
 * and every p50/p95/p99 reads "5". Name, unit and labels are unchanged.
 */
interface CreatedHistogram {
  readonly name: string;
  readonly unit: string | undefined;
  readonly buckets: readonly number[] | undefined;
}

const mockHistograms: CreatedHistogram[] = [];

jest.mock("@data-pulse-2/shared", () => {
  const actual = jest.requireActual("@data-pulse-2/shared");
  const instrument = {
    add: () => undefined,
    record: () => undefined,
    addCallback: () => undefined,
    removeCallback: () => undefined,
  };
  return {
    ...actual,
    getMeter: () => ({
      createCounter: () => instrument,
      createUpDownCounter: () => instrument,
      createGauge: () => instrument,
      createObservableGauge: () => instrument,
      createObservableCounter: () => instrument,
      createObservableUpDownCounter: () => instrument,
      createHistogram: (
        name: string,
        opts?: { unit?: string; advice?: { explicitBucketBoundaries?: number[] } },
      ) => {
        mockHistograms.push({
          name,
          unit: opts?.unit,
          buckets: opts?.advice?.explicitBucketBoundaries,
        });
        return instrument;
      },
    }),
  };
});

import { ALLOWED_METRIC_LABELS } from "@data-pulse-2/shared";

import { HTTP_REQUEST_DURATION_SECONDS_BUCKETS } from "../../src/observability/metrics/api.metrics";

describe("RT-1765 http_request_duration_seconds buckets", () => {
  it("is created in seconds with explicit 0.005 s to 10 s buckets", () => {
    const h = mockHistograms.find((x) => x.name === "http_request_duration_seconds");

    expect(h).toEqual({
      name: "http_request_duration_seconds",
      unit: "s",
      buckets: [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10],
    });
    expect(h?.buckets).toEqual([...HTTP_REQUEST_DURATION_SECONDS_BUCKETS]);
  });

  it("keeps its label allowlist unchanged (route, method)", () => {
    expect([...(ALLOWED_METRIC_LABELS["http_request_duration_seconds"] ?? [])].sort()).toEqual([
      "method",
      "route",
    ]);
  });
});
