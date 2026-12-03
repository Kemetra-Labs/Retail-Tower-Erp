/**
 * RT-1667 — validators built from the `ai-manager-ops-explain.openapi` contract (the repo's `ajv`
 * and contract loader; no dependency added).
 */
import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import { allContracts, contractDocument } from "../../../_helpers/openapi-contract";

const CONTRACT = "ai-manager-ops-explain.openapi";
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
const SCHEMA_ID = `urn:mox:${CONTRACT}`;

function validatorFor(schema: "ManagerOpsExplainRequest" | "ManagerOpsExplainResponse"): ValidateFunction {
  if (!ajv.getSchema(SCHEMA_ID)) ajv.addSchema(contractDocument(allContracts(), CONTRACT) as object, SCHEMA_ID);
  const found = ajv.getSchema(`${SCHEMA_ID}#/components/schemas/${schema}`);
  if (!found) throw new Error(`ajv cannot resolve ${CONTRACT}#${schema}`);
  return found;
}

export interface Verdict {
  readonly valid: boolean;
  readonly errors: string;
}

function verdictOf(validate: ValidateFunction, value: unknown): Verdict {
  const valid = validate(value) as boolean;
  return { valid, errors: valid ? "" : JSON.stringify(validate.errors) };
}

export const validateOpsRequest = (body: unknown): Verdict => verdictOf(validatorFor("ManagerOpsExplainRequest"), body);
export const validateOpsResponse = (body: unknown): Verdict => verdictOf(validatorFor("ManagerOpsExplainResponse"), body);
