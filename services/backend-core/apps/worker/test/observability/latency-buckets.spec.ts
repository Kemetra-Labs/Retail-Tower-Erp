/**
 * RT-1765 (PERF-INF-01) — worker latency histograms declare seconds-scale buckets.
 *
 * Without explicit advice the OTel SDK uses millisecond-scale default boundaries,
 * so every value recorded in seconds lands in the first bucket and every quantile
 * reads "5". This pins the advice each worker histogram is created with, and that
 * names and units are unchanged.
 */
interface CreatedHistogram {
  readonly name: string;
  readonly unit: string | undefined;
  readonly buckets: readonly number[] | undefined;
}

function loadWorkerMetrics(): CreatedHistogram[] {
  const histograms: CreatedHistogram[] = [];
  const instrument = {
    add: () => undefined,
    record: () => undefined,
    addCallback: () => undefined,
    removeCallback: () => undefined,
  };
  const meter = {
    createCounter: () => instrument,
    createObservableGauge: () => instrument,
    createHistogram: (
      name: string,
      opts?: { unit?: string; advice?: { explicitBucketBoundaries?: number[] } },
    ) => {
      histograms.push({ name, unit: opts?.unit, buckets: opts?.advice?.explicitBucketBoundaries });
      return instrument;
    },
  };
  jest.isolateModules(() => {
    jest.doMock("@data-pulse-2/shared", () => ({
      ...jest.requireActual("@data-pulse-2/shared"),
      getMeter: () => meter,
    }));
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("../../src/observability/metrics/worker.metrics");
  });
  return histograms;
}

const SHORT = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];
const LONG = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

describe("RT-1765 worker latency histogram buckets", () => {
  afterEach(() => {
    jest.dontMock("@data-pulse-2/shared");
  });

  it("creates exactly the three latency histograms, in seconds, with explicit buckets", () => {
    const byName = Object.fromEntries(loadWorkerMetrics().map((h) => [h.name, h]));

    expect(Object.keys(byName).sort()).toEqual([
      "outbox_drain_duration_seconds",
      "redis_command_duration_seconds",
      "worker_job_duration_seconds",
    ]);
    expect(byName["redis_command_duration_seconds"]).toEqual({
      name: "redis_command_duration_seconds",
      unit: "s",
      buckets: SHORT,
    });
    expect(byName["worker_job_duration_seconds"]?.buckets).toEqual(LONG);
    expect(byName["outbox_drain_duration_seconds"]?.buckets).toEqual(LONG);
    expect(byName["worker_job_duration_seconds"]?.unit).toBe("s");
    expect(byName["outbox_drain_duration_seconds"]?.unit).toBe("s");
  });

  it("every bucket list is strictly increasing and seconds-scale (0.005 s to at most 60 s)", () => {
    for (const h of loadWorkerMetrics()) {
      const b = h.buckets ?? [];
      expect(b.length).toBeGreaterThan(0);
      expect(b[0]).toBe(0.005);
      expect(b[b.length - 1]).toBeLessThanOrEqual(60);
      b.forEach((v, i) => i > 0 && expect(v).toBeGreaterThan(b[i - 1] as number));
    }
  });
});
