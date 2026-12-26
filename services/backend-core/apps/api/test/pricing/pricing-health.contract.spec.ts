/** RTV-20 B5: `pricing/pricing-health.yaml` 1.0.0-draft (spec 043 §10.1). `[GATED]`. Structural; no app boot. */
import { resolve } from "node:path";

import { loadOpenApiContracts } from "../../src/openapi/loader";

const DIR = resolve(__dirname, "../../../../packages/contracts/openapi/pricing");
const PATH = "/api/v1/stores/{store_id}/pricing-health";

interface Doc {
  readonly paths: Record<string, Record<string, { operationId: string; security: unknown; responses: Record<string, unknown> }>>;
  readonly components: { readonly schemas: Record<string, { enum?: string[]; required?: string[]; properties?: object }> };
}
const doc = loadOpenApiContracts({ dir: DIR })
  .map((c) => c.document as Doc)
  .find((d) => PATH in (d.paths ?? {}))!;

describe("pricing-health.yaml", () => {
  it("is one cookie-only read with its documented statuses", () => {
    expect(Object.keys(doc.paths)).toEqual([PATH]);
    const get = doc.paths[PATH]!["get"]!;
    expect(get.operationId).toBe("consoleGetStorePricingHealth");
    expect(get.security).toEqual([{ cookieAuth: [] }]);
    expect(Object.keys(get.responses)).toEqual(["200", "400", "401", "404", "429", "500"]);
  });

  it("requires every property of its bodies", () => {
    for (const name of ["StorePricingHealth", "TillPricingHealth"]) {
      const schema = doc.components.schemas[name]!;
      expect(schema.required).toEqual(Object.keys(schema.properties!));
    }
  });
});
