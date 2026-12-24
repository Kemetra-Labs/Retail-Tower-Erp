/**
 * RTV-119 — structural conformance of `packages/contracts/openapi/erpnext-connector/credential-renewal.yaml` (loaded
 * with an explicit `dir`: the production loader is non-recursive): one connectorBearer operation with an empty strict
 * request, the secret in the 201 only, and an answer the controller's own body satisfies. No app boot, no Docker.
 */
import "reflect-metadata";

import { resolve } from "node:path";

import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

import { loadOpenApiContracts } from "../../../src/openapi/loader";
import { CONTRACTS_DIR } from "../../_helpers/openapi-routes";

type Node = Record<string, unknown>;
const asNode = (value: unknown): Node => (value ?? {}) as Node;
const PATH = "/api/connector/v1/erpnext/credential/renew";

describe("RTV-119 credential renewal contract", () => {
  const found = loadOpenApiContracts({ dir: resolve(CONTRACTS_DIR, "erpnext-connector") }).find((c) => c.id === "credential-renewal");
  const doc = asNode(found?.document);
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...doc, $id: "renewal" });
  const schema = (name: string) => ajv.compile({ $ref: `renewal#/components/schemas/${name}` });

  it("is a 3.1 draft with one connectorBearer operation", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(asNode(doc.info).version).toBe("1.0.0-draft");
    expect(Object.keys(asNode(doc.paths))).toEqual([PATH]);
    const operation = asNode(asNode(asNode(doc.paths)[PATH]).post);
    expect(operation.operationId).toBe("connectorRenewCredential");
    expect(operation.security).toEqual([{ connectorBearer: [] }]);
    expect(Object.keys(asNode(operation.responses))).toEqual(["201", "400", "401", "403", "409", "500"]);
  });

  it("takes nothing and returns the five fields", () => {
    const request = schema("CredentialRenewalRequest");
    expect([request({}), request({ registrationId: "x" })]).toEqual([true, false]);
    const answer = {
      credentialId: "0190f5a4-1111-7aaa-8bbb-000000000001",
      registrationId: "0190f5a4-1111-7aaa-8bbb-000000000002",
      secret: "s".repeat(43),
      issuedAt: "2026-12-24T18:00:00.000Z",
      expiresAt: "2027-03-24T18:00:00.000Z",
    };
    const renewed = schema("RenewedCredential");
    expect(renewed(answer)).toBe(true);
    expect(renewed({ ...answer, tenantId: "x" })).toBe(false);
    for (const field of Object.keys(answer)) expect(renewed({ ...answer, [field]: undefined })).toBe(false);
  });
});
