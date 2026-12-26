/**
 * RT-1312 Phase 3(b), slice C: the repair's decisions without a database
 * (`SaleQuarantineRepairService`). The behaviour over real Postgres is
 * `sale-quarantine-repair.integration.spec.ts`; this pins what it cannot reach
 * cheaply: a Postgres refusal of a body value is a 400 outcome, and anything
 * unexpected is rethrown with nothing recorded on the item (the transaction
 * rolls back as a whole).
 */
import "reflect-metadata";

import { ForbiddenException, InternalServerErrorException } from "@nestjs/common";

import { sha256CanonicalHex } from "../../../src/common/hashing/payload-hash";
import { CAPTURE_HASH_EXCLUDED_FIELDS, saleFactsDigest } from "../../../src/sales/quarantine/quarantine-facts";
import { SaleQuarantineRepairService } from "../../../src/sales/sale-sync-ops/sale-quarantine-repair.service";
import { RepairConflictError } from "../../../src/sales/sale-sync-ops/sale-sync-ops.read-model.service";
import { captureSaleInTransaction } from "../../../src/sales/sales.service";
import { claimedTimeAfterAuthorizationBoundary } from "../../../src/pos-cashier-admissions";
import type { SaleErpPort } from "../../../src/sales/sale-erp.port";

/** RT-1463: the ERP port with no posting row and no edge map (this spec's client is scripted). */
const NO_ERP: SaleErpPort = {
  postingStatesBySource: async () => new Map(),
  identitiesWithEdgeMap: async () => new Set(),
};

// Only the capture step is replaced; the error classes the controller's mapper tests with `instanceof` stay real.
jest.mock("../../../src/sales/sales.service", () => ({
  ...jest.requireActual("../../../src/sales/sales.service"),
  captureSaleInTransaction: jest.fn(),
}));
jest.mock("../../../src/memberships", () => ({ wasTenantMemberAt: jest.fn().mockResolvedValue(true) }));
// RT-1619 (R4): the claimed-time boundary port; its SQL is proven in the integration spec.
jest.mock("../../../src/pos-cashier-admissions", () => ({ claimedTimeAfterAuthorizationBoundary: jest.fn().mockResolvedValue(false) }));

const capture = captureSaleInTransaction as jest.MockedFunction<typeof captureSaleInTransaction>;

const TENANT = "0a000000-0000-7000-8000-0000000000a1";
const STORE = "0a000000-0000-7000-8000-0000000000b1";
const REF = "0190f0f0-0000-7000-8000-00000000c001";
const REPAIRER = "0a000000-0000-7000-8000-0000000000c1";
const SALE = "0a000000-0000-7000-8000-0000000000d1";
const BODY = {
  sourceSystem: "pos-pulse",
  externalId: "ext-1",
  currencyCode: "USD",
  posTotal: "5.0000",
  occurredAt: "2026-11-11T09:00:00.000Z",
  lines: [{ lineName: "Widget", unitPrice: "5.0000", currencyCode: "USD", quantity: "1", lineAmount: "5.0000", unit: "ea" }],
};

function item(state = "open"): Record<string, unknown> {
  return { id: REF, store_id: STORE, device_id: "dev-1", previous_terminal_id: null, source_system: "pos-pulse", external_id: "ext-1", state };
}

/** A scripted client: the stored body, the savepoint statements, and the final UPDATE row. */
function scripted(body: unknown) {
  const calls: string[] = [];
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      calls.push(sql.trim().split(/\s+/).slice(0, 3).join(" "));
      if (sql.includes("SELECT sale_body")) return { rows: [{ sale_body: body }] };
      if (sql.includes("UPDATE sale_quarantine_items")) {
        const p = params ?? [];
        return {
          rows: [
            {
              ...item(),
              state: p[2],
              received_at: new Date(),
              till_recorded_at: new Date(),
              repair_count: 1,
              last_repair_at: new Date(),
              last_repair_outcome: p[5],
              last_repair_http_status: p[6],
              last_repair_error_code: p[7],
              upload_conflict_count: 0,
              sale_id: p[4],
              reason_kind: "refused",
              summary_occurred_at: null,
              summary_pos_total: null,
              summary_currency_code: null,
              summary_line_count: null,
              resolved_at: null,
              write_off_note: null,
              previous_terminal_id: null,
            },
          ],
        };
      }
      return { rows: [] };
    }),
  };
  return { client, calls };
}

function serviceOver(rowItem: Record<string, unknown>, client: unknown): SaleQuarantineRepairService {
  const items = { withLockedItem: async (_i: unknown, _r: string, fn: (c: unknown, row: unknown) => unknown) => fn(client, rowItem) };
  return new SaleQuarantineRepairService(items as never, NO_ERP);
}

const input = { tenantId: TENANT, repairerUserId: REPAIRER, context: {} } as never;

beforeEach(() => capture.mockReset());

describe("SaleQuarantineRepairService", () => {
  it("an item that is not open is a conflict before anything runs", async () => {
    const { client } = scripted(BODY);
    await expect(serviceOver(item("captured"), client).repair(input, REF)).rejects.toBeInstanceOf(RepairConflictError);
    expect(client.query).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });

  it("captures as the repairer on the envelope path with the uploading device, and records the sale", async () => {
    capture.mockResolvedValue({ saleId: SALE, created: true });
    const { client, calls } = scripted(BODY);
    await serviceOver(item(), client).repair(input, REF);
    expect(capture).toHaveBeenCalledWith(
      client,
      expect.objectContaining({ tenantId: TENANT, storeId: STORE, actorUserId: REPAIRER, deviceId: "dev-1", authPath: "envelope" }),
      NO_ERP,
    );
    expect(calls).toEqual(expect.arrayContaining(["SAVEPOINT quarantine_repair_capture", "RELEASE SAVEPOINT quarantine_repair_capture", "UPDATE sale_quarantine_items SET"]));
  });

  it("a Postgres refusal of a body value (a date out of range, here under a wrapper) is a 400 validation_error outcome", async () => {
    // A node-postgres DatabaseError carries a severity; the shared classifier needs it (and walks `cause`).
    capture.mockRejectedValue(Object.assign(new Error("wrapped"), { cause: { code: "22008", severity: "ERROR" } }));
    const { client, calls } = scripted(BODY);
    await serviceOver(item(), client).repair(input, REF);
    expect(calls).toContain("ROLLBACK TO SAVEPOINT");
    const update = client.query.mock.calls.find(([sql]) => String(sql).includes("UPDATE sale_quarantine_items"))!;
    expect(update[1]).toEqual(expect.arrayContaining(["open", "refused", 400, "validation_error"]));
  });

  it("a capture refusal keeps its status and code on the item, which stays open", async () => {
    capture.mockRejectedValue(new ForbiddenException({ code: "sale_responsibility_role_refused", message: "x" }));
    const { client } = scripted(BODY);
    await serviceOver(item(), client).repair(input, REF);
    const update = client.query.mock.calls.find(([sql]) => String(sql).includes("UPDATE sale_quarantine_items"))!;
    expect(update[1]).toEqual(expect.arrayContaining(["open", "refused", 403, "sale_responsibility_role_refused"]));
  });

  it("an unexpected failure (5xx or unknown) is rethrown after the savepoint rollback and records nothing", async () => {
    capture.mockRejectedValue(new InternalServerErrorException());
    const { client } = scripted(BODY);
    await expect(serviceOver(item(), client).repair(input, REF)).rejects.toBeInstanceOf(InternalServerErrorException);
    const sqls = client.query.mock.calls.map(([sql]) => String(sql));
    expect(sqls.some((sql) => sql.includes("UPDATE sale_quarantine_items"))).toBe(false);
  });

  it("a body whose provenance is not the item's, or that is not a capture, is refused 400 without capturing", async () => {
    for (const body of [{ ...BODY, externalId: "another" }, { nope: true }, null]) {
      const { client } = scripted(body);
      await serviceOver(item(), client).repair(input, REF);
      const update = client.query.mock.calls.find(([sql]) => String(sql).includes("UPDATE sale_quarantine_items"))!;
      expect(update[1]).toEqual(expect.arrayContaining(["refused", 400, "validation_error"]));
    }
    expect(capture).not.toHaveBeenCalled();
  });

  // RT-1619 (R4): a sale naming a cashier whose claimed time lies past the boundary of their `authorization_revoked`
  // admission is not attributed on client time alone: refused `repair_operator_unproven`, never captured, item stays open.
  it("RT-1619: a cashier named past their authorization boundary is refused and never captured", async () => {
    const boundary = claimedTimeAfterAuthorizationBoundary as jest.MockedFunction<typeof claimedTimeAfterAuthorizationBoundary>;
    boundary.mockResolvedValueOnce(true);
    const { client } = scripted({ ...BODY, operatorUserId: "0a000000-0000-7000-8000-0000000000e1" });
    await serviceOver(item(), client).repair(input, REF);
    expect(boundary).toHaveBeenCalledWith(
      client,
      { tenantId: TENANT, userId: "0a000000-0000-7000-8000-0000000000e1", storeId: STORE },
      new Date(BODY.occurredAt),
    );
    expect(capture).not.toHaveBeenCalled();
    const update = client.query.mock.calls.find(([sql]) => String(sql).includes("UPDATE sale_quarantine_items"))!;
    expect(update[1]).toEqual(expect.arrayContaining(["open", "refused", "repair_operator_unproven"]));
  });

  it("RT-1619: a cashier inside their window (the boundary port says no) is captured as before", async () => {
    capture.mockResolvedValue({ created: true, saleId: SALE } as never);
    const { client } = scripted({ ...BODY, operatorUserId: "0a000000-0000-7000-8000-0000000000e1" });
    await serviceOver(item(), client).repair(input, REF);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  // RTV-22: capture hashes the body it is handed, so a repair must hand over exactly the facts the till's own
  // capture hashes; otherwise a later resend of the repaired sale is refused as a different payload (409).
  describe("hands capture a body that hashes like the till's own capture", () => {
    // Every field capture leaves out of its hash, so a field added to that list must be added here too.
    const EXCLUDED: Record<(typeof CAPTURE_HASH_EXCLUDED_FIELDS)[number], unknown> = {
      operatorUserId: "0a000000-0000-7000-8000-0000000000e1",
      admissionCheckAt: BODY.occurredAt,
      receipt: {
        saleNumber: "S-1",
        terminalLabel: "Till 1",
        operatorDisplayName: "Cashier",
        settledAt: BODY.occurredAt,
        branchName: "Branch",
        branchAddress: "Street 1",
        taxRegistrationId: "TRN-1",
      },
      safetyRevision: 3,
      safetySyncedAt: BODY.occurredAt,
      deviceSeq: 7,
      pricingContext: { appliedRevision: null, stale: false, clockState: "anchored", offlineMode: "allow_cached", lastPricingCheckAt: null },
    };

    it.each<[string, Record<string, unknown>]>([
      ["without deviceSeq", BODY],
      ["with deviceSeq", { ...BODY, deviceSeq: 7 }],
      ["with every field capture leaves out", { ...BODY, ...EXCLUDED }],
      // RTV-20 B5: the per-line evidence is left out like the other per-line field.
      [
        "with a line's pricing capture",
        {
          ...BODY,
          lines: (BODY["lines"] as object[]).map((line) => ({
            ...line,
            pricingCapture: {
              pricedAt: BODY.occurredAt,
              timeBasisEpoch: 1,
              stale: false,
              clockState: "anchored",
              untrustedEpisode: null,
              pricedAtUpper: BODY.occurredAt,
            },
          })),
        },
      ],
    ])("%s", async (_label, stored) => {
      capture.mockResolvedValue({ saleId: SALE, created: true });
      const { client } = scripted(stored);
      await serviceOver(item(), client).repair(input, REF);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(sha256CanonicalHex(capture.mock.calls[0]![1].body)).toBe(saleFactsDigest(stored));
      // RTV-20 B5: what the body carried as evidence reaches capture, to be stored with the repaired sale.
      expect(capture.mock.calls[0]![1].pricing).toEqual({
        lines: (stored["lines"] as Array<{ pricingCapture?: unknown }>).map((line) => line.pricingCapture ?? null),
        context: stored["pricingContext"] ?? null,
      });
    });
  });
});
