/** RTV-20 B5: `pricing/pricing-health.yaml` 1.1.0-draft (spec 043 §6.4, §9.3, §10.1). `[GATED]`. Structural; no app boot. */
import { resolve } from "node:path";

import { loadOpenApiContracts } from "../../src/openapi/loader";

const DIR = resolve(__dirname, "../../../../packages/contracts/openapi/pricing");
const HEALTH_PATH = "/api/v1/stores/{store_id}/pricing-health";
const FINDINGS_PATH = "/api/v1/stores/{store_id}/pricing-health/findings";

interface Doc {
  readonly info: { readonly version: string };
  readonly paths: Record<string, Record<string, { operationId: string; security: unknown; responses: Record<string, unknown> }>>;
  readonly components: { readonly schemas: Record<string, { enum?: string[]; required?: string[]; properties?: object }> };
}
const doc = loadOpenApiContracts({ dir: DIR })
  .map((c) => c.document as Doc)
  .find((d) => HEALTH_PATH in (d.paths ?? {}))!;

describe("pricing-health.yaml", () => {
  it("is version 1.1.0-draft with two cookie-only reads and documented statuses", () => {
    expect(doc.info.version).toBe("1.1.0-draft");
    expect(Object.keys(doc.paths).sort()).toEqual([HEALTH_PATH, FINDINGS_PATH].sort());

    const healthGet = doc.paths[HEALTH_PATH]!["get"]!;
    expect(healthGet.operationId).toBe("consoleGetStorePricingHealth");
    expect(healthGet.security).toEqual([{ cookieAuth: [] }]);
    expect(Object.keys(healthGet.responses)).toEqual(["200", "400", "401", "404", "429", "500"]);

    const findingsGet = doc.paths[FINDINGS_PATH]!["get"]!;
    expect(findingsGet.operationId).toBe("consoleListStorePricingFindings");
    expect(findingsGet.security).toEqual([{ cookieAuth: [] }]);
    expect(Object.keys(findingsGet.responses)).toEqual(["200", "400", "401", "404", "429", "500"]);
  });

  it("lists all 11 DeviceHealthState values and all 6 PricingSaleFindingKind values", () => {
    expect(doc.components.schemas["DeviceHealthState"]!.enum).toEqual([
      "never_applied",
      "pending",
      "received",
      "applied",
      "failed",
      "stale",
      "clock_suspect",
      "clock_rolled_back",
      "critical_not_applied",
      "missed_pre_delivery",
      "pre_delivery_at_risk",
    ]);
    expect(doc.components.schemas["PricingSaleFindingKind"]!.enum).toEqual([
      "price_mismatch",
      "sold_before_correction",
      "possible_sold_before_correction",
      "early_activation",
      "possible_early_activation",
      "device_clock_ahead",
    ]);
  });

  it("requires every property of its bodies", () => {
    for (const name of ["StorePricingHealth", "TillPricingHealth", "PricingSaleLineFinding", "StorePricingFindingsPage"]) {
      const schema = doc.components.schemas[name]!;
      expect(schema.required).toEqual(Object.keys(schema.properties!));
    }
  });
});
