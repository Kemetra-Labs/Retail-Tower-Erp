/** RTV-58 — the owner recovery contract (`owner-recovery.openapi.yaml`): AJV fixtures only; no app and no database. */
import "reflect-metadata";

import Ajv, { type ValidateFunction } from "ajv";
import addFormats from "ajv-formats";

import { loadOpenApiContracts } from "../../src/openapi/loader";

const ID = "00580000-0000-4000-8000-00000000d001";
const T0 = "2026-12-24T10:00:00Z";
interface Doc {
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
}
let doc: Doc;
let schema: (name: string) => ValidateFunction;

beforeAll(() => {
  doc = loadOpenApiContracts().find((c) => c.id === "owner-recovery.openapi")!.document as unknown as Doc;
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(doc, "or");
  schema = (name) => ajv.compile({ $ref: `or#/components/schemas/${name}` });
});

describe("owner recovery contract", () => {
  it.each([
    [{ number_on_file: true, called_back: true, documents: ["tax_card"] }, true],
    [{ number_on_file: true, called_back: true, documents: [] }, false],
    [{ number_on_file: true, called_back: false, documents: ["tax_card", "lease"] }, false],
    [{ number_on_file: false, called_back: false, documents: ["tax_card", "lease"] }, true],
    [{ number_on_file: false, called_back: false, documents: ["tax_card"] }, false],
    [{ number_on_file: false, called_back: false, documents: ["lease", "lease"] }, false],
    [{ number_on_file: false, called_back: true, documents: ["tax_card", "lease"] }, false],
    [{ called_back: true, documents: ["tax_card"] }, false],
    [{ number_on_file: true, called_back: true, documents: ["tax_card"], number: "0100" }, false],
  ])("proof %j is enough: %s", (proof, valid) => {
    const body = { lost_owner_user_id: ID, new_owner_email: "new@example.com", reason: "Phone and mailbox lost", proof };
    expect(schema("OwnerRecoveryStart")(body)).toBe(valid);
  });

  it("the shop never sees the new address, the reason or the proof", () => {
    const fields = Object.keys(doc.components.schemas["ShopOwnerRecovery"]?.properties ?? {});
    expect(fields.filter((field) => /email|reason|proof|user|ticket/.test(field))).toEqual(["end_reason"]);
    const row = {
      id: ID, status: "waiting", wait_hours: 72, started_at: T0, ready_at: null, completed_at: null, accepted_at: null,
      ended_at: null, end_reason: null, lost_owner_name: "Olive", started_by_name: "Sam",
    };
    expect(schema("ShopOwnerRecovery")(row)).toBe(true);
    expect(schema("ShopOwnerRecovery")({ ...row, new_owner_email: "new@example.com" })).toBe(false);
  });

  it("audit metadata is closed: no address and no reason", () => {
    const valid = schema("OwnerRecoveryAuditMetadata");
    expect(valid({ recovery_id: ID, wait_hours: 24, called_back: true, documents: ["tax_card"] })).toBe(true);
    expect(valid({ recovery_id: ID, reason: "text" })).toBe(false);
    expect(valid({ recovery_id: ID, email: "new@example.com" })).toBe(false);
  });
});
