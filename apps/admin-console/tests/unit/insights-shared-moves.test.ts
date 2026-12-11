import * as dayRowLib from "@/lib/dayRowId";
import * as metricLib from "@/lib/metricRegistry";
import * as metricStub from "@/metrics/metricRegistry";
import * as postingStub from "@/posting-health/postingHealthLogic";
import * as postingCore from "@/sales-core/postingHealthLogic";
import * as dayRowStub from "@/sales-daily/dayRowId";
import { describe, expect, it } from "vitest";

// RT-1780 (Insights I0): each moved module's old path re-exports the same symbols, so no importer changes.
describe("Insights shared parts keep their old paths", () => {
  it.each([
    ["metrics/metricRegistry", metricStub, metricLib],
    ["posting-health/postingHealthLogic", postingStub, postingCore],
    ["sales-daily/dayRowId", dayRowStub, dayRowLib],
  ] as const)("%s re-exports the moved module", (_path, stub, moved) => {
    expect(Object.keys(stub).sort()).toEqual(Object.keys(moved).sort());
    for (const [name, value] of Object.entries(moved)) {
      expect((stub as Record<string, unknown>)[name]).toBe(value);
    }
  });
});
