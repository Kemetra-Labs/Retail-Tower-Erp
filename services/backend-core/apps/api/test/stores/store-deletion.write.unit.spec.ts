/**
 * RT-1619 (D1, D2) - the store deletion write ends every live cashier admission of the store in the SAME
 * transaction as the soft delete: after `markDeleted` and the offers' rebuild, before the audit row, on the
 * caller's client, so a rollback keeps all of them. Docker-free: the port and the offers rebuild are mocked; the
 * SQL of the end is proven in `cashier-authorization-end.integration.spec.ts`.
 */
import type { PoolClient } from "pg";

jest.mock("../../src/pos-cashier-admissions", () => ({
  endAdmissionsForStore: jest.fn(async () => []),
}));
jest.mock("../../src/offers", () => ({
  rebuildOfferPackForStoreChange: jest.fn(async () => ({ revision: null, changedStoreIds: [] })),
}));

import { rebuildOfferPackForStoreChange } from "../../src/offers";
import { endAdmissionsForStore } from "../../src/pos-cashier-admissions";
import { deleteStoreWithAudit } from "../../src/stores/deletion/store-deletion.write";
import type { StoreDeletionFacts } from "../../src/stores/deletion/store-deletion.facts";
import type { StoresRepository } from "../../src/stores/stores.repository";

const TENANT = "0190f5a2-3b4c-7d8e-9f01-00000000a001";
const STORE = "0190f5a2-3b4c-7d8e-9f01-00000000b001";
const ACTOR = "0190f5a2-3b4c-7d8e-9f01-00000000f001";
const REQUEST = "0190f5a2-3b4c-7d8e-9f01-0000000000aa";
const DELETED_AT = new Date("2026-11-28T10:00:00.000Z");

const facts = {
  store: { storeId: STORE, name: "Cairo", code: "CAI", isActive: true },
  counts: { totalDevices: 1, openShifts: 0 },
} as unknown as StoreDeletionFacts;

const audit = {
  channel: "console" as const,
  actorUserId: ACTOR,
  actorRole: "owner",
  requestId: REQUEST,
  reason: "closed for good",
  previewFingerprint: "fp",
};

function build(markDeleted: Date | null) {
  const order: string[] = [];
  const client = {
    query: jest.fn(async (sql: string) => {
      order.push(String(sql).includes("audit_events") ? "audit" : "query");
      return { rows: [], rowCount: 1 };
    }),
  } as unknown as PoolClient;
  const repo = {
    markDeleted: jest.fn(async () => {
      order.push("markDeleted");
      return markDeleted;
    }),
  } as unknown as StoresRepository;
  (rebuildOfferPackForStoreChange as jest.Mock).mockImplementation(async () => {
    order.push("rebuild");
    return { revision: null, changedStoreIds: [] };
  });
  (endAdmissionsForStore as jest.Mock).mockImplementation(async () => {
    order.push("endAdmissions");
    return [];
  });
  return { client, repo, order };
}

describe("deleteStoreWithAudit - RT-1619", () => {
  beforeEach(() => jest.clearAllMocks());

  it("soft deletes, rebuilds the packs, ends the store's admissions, then audits, all on the caller's client", async () => {
    const { client, repo, order } = build(DELETED_AT);
    await expect(deleteStoreWithAudit(client, repo, TENANT, facts, audit)).resolves.toBe(DELETED_AT);
    expect(order).toEqual(["markDeleted", "rebuild", "endAdmissions", "audit"]);
    expect(endAdmissionsForStore).toHaveBeenCalledWith(client, {
      tenantId: TENANT,
      storeId: STORE,
      actorUserId: ACTOR,
      requestId: REQUEST,
    });
  });

  it("a store that was not live (nothing deleted) ends nothing and throws", async () => {
    const { client, repo } = build(null);
    await expect(deleteStoreWithAudit(client, repo, TENANT, facts, audit)).rejects.toBeDefined();
    expect(endAdmissionsForStore).not.toHaveBeenCalled();
  });

  it("a failure of the end propagates before the audit row is written, so the deletion rolls back", async () => {
    const { client, repo, order } = build(DELETED_AT);
    (endAdmissionsForStore as jest.Mock).mockRejectedValueOnce(new Error("end failed"));
    await expect(deleteStoreWithAudit(client, repo, TENANT, facts, audit)).rejects.toThrow("end failed");
    expect(order).not.toContain("audit");
  });
});
