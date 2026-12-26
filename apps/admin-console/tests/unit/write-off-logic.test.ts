import type { WriteOffRequest } from "@/lib/write-off-queries";
import {
  EMPTY_DRAFT,
  type WriteOffDraft,
  type WriteOffLineDraft,
  actionsOf,
  batchShortfalls,
  buildCreate,
  daysBetween,
  draftFrom,
  listStateOf,
  localInput,
  notTickable,
  onePersonWay,
  validateDraft,
} from "@/stock-core/writeOffLogic";
import { describe, expect, test } from "vitest";
import {
  CAIRO,
  ME,
  OIL,
  SAMI,
  requestLine,
  returnRequest,
  shortCloseRequest,
  writeOff,
} from "./write-off-fixtures";

/** RTV-30 the pure rules of the write-off screens. */
const NOW = new Date("2026-12-24T12:00:00").getTime();
const UNITS = new Map([[OIL, "kg"]]);
const request = (over: Record<string, unknown> = {}) => writeOff(over) as WriteOffRequest;
const supplierReturn = (over: Record<string, unknown> = {}) =>
  returnRequest(over) as WriteOffRequest;
const shortClose = (over: Record<string, unknown> = {}) =>
  shortCloseRequest(over) as WriteOffRequest;

function line(over: Partial<WriteOffLineDraft> = {}): WriteOffLineDraft {
  return {
    id: 1,
    productId: OIL,
    name: "Olive oil",
    trackingMode: "none",
    identityId: null,
    quantity: "2",
    status: "sellable",
    locationId: "",
    kind: "event",
    reason: null,
    at: null,
    ...over,
  };
}
const draft = (over: Partial<WriteOffDraft> = {}): WriteOffDraft => ({
  ...EMPTY_DRAFT,
  storeId: CAIRO,
  reason: "Broken",
  at: "2026-12-24T09:30",
  lines: [line()],
  nextId: 2,
  ...over,
});
const check = (d: WriteOffDraft, units = UNITS) => validateDraft(d, d.storeId, units, NOW);

describe("the record form's checks", () => {
  test("a complete draft has none", () => {
    expect(check(draft())).toEqual({ perLine: {} });
  });

  test("store, products and note", () => {
    expect(check(draft({ storeId: "", lines: [], note: "x".repeat(501) }))).toEqual({
      store: true,
      lines: "none",
      note: "tooLong",
      perLine: {},
    });
  });

  test("a line with nothing to send", () => {
    const found = check(
      draft({ reason: " ", at: "", lines: [line({ quantity: "", trackingMode: "batch" })] }),
      new Map(),
    );
    expect(found.perLine[1]).toEqual({
      quantity: "required",
      unit: true,
      identity: true,
      reason: "required",
      at: "required",
    });
  });

  test("zero, the future and more than 365 days ago are refused", () => {
    expect(check(draft({ lines: [line({ quantity: "0" })] })).perLine[1]?.quantity).toBe("invalid");
    expect(check(draft({ at: "2026-12-24T12:01" })).perLine[1]?.at).toBe("future");
    expect(check(draft({ at: "2025-12-01T12:00" })).perLine[1]?.at).toBe("tooOld");
  });

  test("the same stock twice is a duplicate; another status is not", () => {
    const twice = check(draft({ lines: [line(), line({ id: 2 })] }));
    expect(twice.perLine[1]?.duplicate).toBe(true);
    expect(twice.perLine[2]?.duplicate).toBe(true);
    expect(check(draft({ lines: [line(), line({ id: 2, status: "damaged" })] }))).toEqual({
      perLine: {},
    });
  });
});

describe("the command", () => {
  test("the common reason and time apply, optional fields are left out", () => {
    expect(buildCreate(draft({ lines: [line({ quantity: "٢" })] }), UNITS)).toEqual({
      lines: [
        {
          kind: "event",
          tenantProductRef: OIL,
          quantity: "2",
          stockingUnit: "kg",
          reason: "Broken",
          occurredAt: new Date("2026-12-24T09:30").toISOString(),
          inventoryStatus: "sellable",
        },
      ],
    });
  });

  test("a line's own reason, time, place and batch, with the note", () => {
    const command = buildCreate(
      draft({
        note: " shelf 3 ",
        lines: [
          line({ reason: "Expired", at: "2026-12-01T08:00", locationId: "L", identityId: "B" }),
        ],
      }),
      UNITS,
    );
    expect(command.note).toBe("shelf 3");
    expect(command.lines[0]).toMatchObject({
      reason: "Expired",
      occurredAt: new Date("2026-12-01T08:00").toISOString(),
      stockLocationId: "L",
      trackingIdentityId: "B",
    });
  });

  test("a copy keeps each line's exact time and reason; only an expired one is replaced", () => {
    const old = request({
      note: "shelf",
      lines: [requestLine({ occurredAt: "2026-12-20T09:00:41.123Z" })],
    });
    const copy = draftFrom(old, null);
    expect(copy.lines[0]).toMatchObject({ quantity: "2.5", reason: "Broken bottles" });
    const command = buildCreate(copy, UNITS);
    expect(command.lines[0]?.occurredAt).toBe("2026-12-20T09:00:41.123Z");
    expect(command).not.toHaveProperty("replacesRequestId");
    expect(buildCreate(draftFrom(old, old.id), UNITS).replacesRequestId).toBe(old.id);
    const typed = { ...copy, lines: [{ ...copy.lines[0], at: "2026-12-21T10:00" }] };
    expect(buildCreate(typed as WriteOffDraft, UNITS).lines[0]?.occurredAt).toBe(
      new Date("2026-12-21T10:00").toISOString(),
    );
  });
});

describe("a copied quantity", () => {
  test.each([
    ["10", "10"],
    ["100.0000", "100"],
    ["3.0000", "3"],
    ["2.5000", "2.5"],
  ])("%s is offered again as %s", (sent, shown) => {
    const old = request({ lines: [requestLine({ quantity: sent })] });
    expect(draftFrom(old, null).lines[0]?.quantity).toBe(shown);
  });
});

describe("what a request lets this person do", () => {
  const caller = { userId: ME, role: "owner" };
  const can = (over: Record<string, unknown>, deleted = false, who = caller) =>
    actionsOf(request(over), who, deleted);

  test("a waiting request: the server's answer decides approve and reject", () => {
    expect(can({})).toMatchObject({ approve: true, reject: true, cancel: null });
    expect(can({ callerMayApprove: false, callerMayReject: false, createdBy: ME })).toMatchObject({
      approve: false,
      reject: false,
      cancel: "cancel",
    });
    expect(can({ blocks: [{ lineNo: 1, cause: "moved" }] })).toMatchObject({
      approve: false,
      reject: true,
    });
    expect(can({}, true)).toMatchObject({ approve: false, reject: true });
  });

  test("an expired request: the recorder sends it again, the recorder or an owner closes it", () => {
    expect(can({ state: "expired", createdBy: ME })).toMatchObject({
      cancel: "close",
      sendAgain: true,
    });
    expect(can({ state: "expired" })).toMatchObject({ cancel: "close", sendAgain: false });
    expect(
      can({ state: "expired" }, false, { userId: ME, role: "store_manager" }).cancel,
    ).toBeNull();
  });

  test("only the recorder records a refused or cancelled one again", () => {
    expect(can({ state: "rejected", createdBy: ME }).recordAgain).toBe(true);
    expect(can({ state: "cancelled", createdBy: SAMI }).recordAgain).toBe(false);
    expect(can({ state: "approved", createdBy: ME })).toEqual({
      approve: false,
      reject: false,
      cancel: null,
      sendAgain: false,
      recordAgain: false,
    });
  });

  test("RTV-46: whoever dispatched a transfer may reject its short close, not approve it", () => {
    const over = { callerMayApprove: false, callerRefusal: "dispatched_transfer" };
    expect(actionsOf(shortClose(over), caller, false)).toMatchObject({
      approve: false,
      reject: true,
    });
  });

  test("RTV-46: a deleted store stops a return, not the closing of a transfer to it", () => {
    expect(actionsOf(supplierReturn(), caller, true).approve).toBe(false);
    expect(actionsOf(shortClose(), caller, true).approve).toBe(true);
    expect(notTickable(supplierReturn(), true, true)).toBe("deleted");
    expect(notTickable(shortClose(), true, true)).toBeNull();
  });

  test("RTV-46: a return and a short close are never copied into the write-off form", () => {
    for (const state of ["expired", "rejected", "cancelled"]) {
      for (const old of [
        supplierReturn({ state, createdBy: ME }),
        shortClose({ state, createdBy: ME }),
      ]) {
        expect(actionsOf(old, caller, false)).toMatchObject({
          sendAgain: false,
          recordAgain: false,
        });
        expect(draftFrom(old, null).lines).toEqual([]);
      }
    }
  });

  test("the way out of a one-person shop", () => {
    const way = (over: Record<string, unknown>, role = "store_manager") =>
      onePersonWay(request(over), role);
    const priced = requestLine({ unknownValueCause: null });
    expect(way({ approvalCause: "over_limit", lines: [priced] })).toBe("limit");
    expect(way({})).toBe("noLimit");
    expect(way({ approvalCause: "held_stock" })).toBe("person");
    expect(way({ lines: [requestLine({ inventoryStatus: "recall_hold" })] })).toBe("person");
    // An owner's own held goods follow the shop's limit like any other.
    const heldLine = requestLine({ inventoryStatus: "quality_hold" });
    expect(way({ lines: [heldLine] }, "owner")).toBe("noLimit");
    // No limit lets a store manager close short alone; an owner's own follows the limit.
    expect(onePersonWay(shortClose(), "store_manager")).toBe("person");
    expect(onePersonWay(shortClose(), "owner")).toBe("noLimit");
  });
});

test("small readers", () => {
  expect(listStateOf("approved")).toBe("approved");
  expect(listStateOf("nonsense")).toBe("pending");
  expect(daysBetween(0, 2.9 * 86_400_000)).toBe(2);
  expect(daysBetween(5, 0)).toBe(0);
  expect(localInput(new Date("2026-01-02T03:04:59"))).toBe("2026-01-02T03:04");
});

describe("what a batch approval takes out against what is recorded (RTV-77)", () => {
  const batchLine = (over: Record<string, unknown> = {}) =>
    requestLine({
      trackingIdentityId: "b1",
      trackingCode: "LOT-7",
      quantity: "2.0000",
      recordedBatchQuantity: "3.0000",
      ...over,
    });
  const short = (...requests: unknown[]) => [...batchShortfalls(requests as WriteOffRequest[])];

  test("exactly what is recorded is not short; more is, and so is anything below zero", () => {
    expect(short(writeOff({ lines: [batchLine({ quantity: "3.0000" })] }))).toEqual([]);
    expect(short(writeOff({ lines: [batchLine({ quantity: "3.0001" })] }))).toHaveLength(1);
    expect(
      short(writeOff({ lines: [batchLine({ recordedBatchQuantity: "-1.0000" })] })),
    ).toHaveLength(1);
  });

  test("lines and requests of one batch position add up; another status or store does not", () => {
    const two = [batchLine(), batchLine({ lineNo: 2 })];
    expect(short(writeOff({ lines: two }))).toHaveLength(2);
    const other = writeOff({ id: "r2", lines: [batchLine()] });
    expect(short(writeOff({ lines: [batchLine()] }), other)).toHaveLength(2);
    expect(
      short(
        writeOff({ lines: [batchLine()] }),
        writeOff({ id: "r2", lines: [batchLine({ inventoryStatus: "damaged" })] }),
      ),
    ).toEqual([]);
    expect(
      short(
        writeOff({ lines: [batchLine()] }),
        writeOff({ id: "r2", storeId: "s2", lines: [batchLine()] }),
      ),
    ).toEqual([]);
  });

  test("a line with no batch figure, or a saved answer without the field, is left alone", () => {
    expect(short(writeOff())).toEqual([]);
    expect(short(writeOff({ lines: [batchLine({ recordedBatchQuantity: undefined })] }))).toEqual(
      [],
    );
  });
});
