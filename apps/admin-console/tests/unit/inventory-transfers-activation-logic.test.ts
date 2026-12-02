import {
  boundaryKey,
  canManageTransfersSwitch,
  classifySwitch,
} from "@/inventory/transfers/transfersActivationLogic";
import { describe, expect, test } from "vitest";

const refused = (status: number, code?: string) => ({
  status,
  error: code ? { error: { code, message: "server words" } } : undefined,
});

describe("shipment transfers switch logic (RT-1550 follow-up)", () => {
  test("only owner and tenant_admin manage the switch", () => {
    expect(canManageTransfersSwitch("owner")).toBe(true);
    expect(canManageTransfersSwitch("tenant_admin")).toBe(true);
    for (const role of ["store_manager", "store_staff", "cashier", null, undefined]) {
      expect(canManageTransfersSwitch(role)).toBe(false);
    }
  });

  test("each contract boundary has its own wording; an unknown code reads generically", () => {
    expect(boundaryKey("transit_warehouse_unmapped")).toBe(
      "transfers.activation.unmet.transit_warehouse_unmapped",
    );
    expect(boundaryKey("connector_not_seen")).toBe("transfers.activation.unmet.connector_not_seen");
    expect(boundaryKey("something_new")).toBe("transfers.activation.unmet.unknown");
  });

  test("a PUT answer is classified by its typed 409 code, then by status", () => {
    expect(classifySwitch({ status: 200 })).toEqual({ kind: "ok" });
    expect(classifySwitch(refused(409, "shipment_transfers_readiness_unmet"))).toMatchObject({
      kind: "rejected",
      messageKey: "transfers.activation.refused.notReady",
    });
    expect(classifySwitch(refused(409, "shipment_transfers_in_flight"))).toMatchObject({
      messageKey: "transfers.activation.refused.inFlight",
    });
    expect(classifySwitch(refused(403))).toMatchObject({
      messageKey: "transfers.activation.refused.forbidden",
    });
    expect(classifySwitch(refused(500))).toMatchObject({
      messageKey: "transfers.activation.refused.generic",
    });
  });
});
