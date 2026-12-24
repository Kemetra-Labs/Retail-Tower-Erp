/** Validates a whole feed item against `PostingWorkItem` of the frozen `posting-feed.yaml` (JSON Schema 2020-12). */
import { resolve } from "node:path";

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";

import { loadOpenApiContracts } from "../../src/openapi/loader";

const CONNECTOR_DIR = resolve(__dirname, "..", "..", "..", "..", "packages", "contracts", "openapi", "erpnext-connector");

export function workItemValidator(): ValidateFunction {
  const contract = loadOpenApiContracts({ dir: CONNECTOR_DIR }).find((c) => c.id === "posting-feed");
  if (!contract) throw new Error("posting-feed.yaml not found");
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...(contract.document as object), $id: "posting-feed" });
  return ajv.compile({ $ref: "posting-feed#/components/schemas/PostingWorkItem" });
}
