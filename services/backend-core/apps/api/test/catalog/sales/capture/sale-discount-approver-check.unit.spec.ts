/**
 * Owner decision 2026-12-09 (security audit, "accept and flag"; migration 0161, sales.yaml 1.32.0-draft) — the
 * manual discount approver check of a first capture. Docker-free.
 *
 *   - `manager_session`: the Transaction Operator's standing decides: `verified`, or each finding;
 *   - `cashier_approval` without `approverUserId`: `approver_not_sent`, with no lookup;
 *   - `cashier_approval` with `approverUserId`: THAT user's standing is read, not the operator's;
 *   - a line without a discount: null; one standing read per distinct user per sale;
 *   - only a real finding is signalled (never `verified` or `approver_not_sent`), with allowlisted fields and
 *     no id, and a throwing metric or log sink never throws out of the report;
 *   - the metric's label fragment is `reason` + `authority_source` only.
 */
jest.mock("../../../../src/catalog/sales/sale-discount-approver.metrics", () => {
  const actual = jest.requireActual<typeof import("../../../../src/catalog/sales/sale-discount-approver.metrics")>(
    "../../../../src/catalog/sales/sale-discount-approver.metrics",
  );
  return { ...actual, recordSaleDiscountApproverUnverified: jest.fn() };
});

import { ALLOWED_METRIC_LABELS } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

import type { CaptureSaleLineDiscountDto } from "../../../../src/catalog/sales/dto/capture-sale-request.dto";
import {
  DISCOUNT_APPROVER_UNVERIFIED_EVENT,
  checkLineDiscountApprovers,
  reportDiscountApproverFindings,
  type ApproverStandingReader,
} from "../../../../src/catalog/sales/sale-discount-approver-check";
import { recordSaleDiscountApproverUnverified } from "../../../../src/catalog/sales/sale-discount-approver.metrics";
import type { ApproverStanding } from "../../../../src/pos-shifts";

const record = recordSaleDiscountApproverUnverified as jest.MockedFunction<typeof recordSaleDiscountApproverUnverified>;

const OPERATOR = "0d000000-0000-7000-8000-000000016101";
const SENT_APPROVER = "0a000000-0000-7000-8000-000000016102";
const SCOPE = { tenantId: "0a000000-0000-7000-8000-000000016103", storeId: "0a000000-0000-7000-8000-000000016104" };
const client = {} as PoolClient;

const MANAGER: ApproverStanding = { active: true, roleCode: "store_manager", storeAccess: true };

function discount(
  authoritySource: CaptureSaleLineDiscountDto["authoritySource"],
  approverUserId?: string,
): { discount: CaptureSaleLineDiscountDto } {
  return {
    discount: {
      kind: "amount",
      value: "5.00",
      amount: "5.00",
      reasonCode: "price_correction",
      authoritySource,
      approverRole: "manager",
      ...(approverUserId === undefined ? {} : { approverUserId }),
    },
  };
}

/** A reader double answering `standings[userId]` (null: no membership row). */
function readerOf(standings: Record<string, ApproverStanding | null>): ApproverStandingReader & { approverStanding: jest.Mock } {
  return {
    approverStanding: jest.fn(async (_c: PoolClient, user: { userId: string }) => standings[user.userId] ?? null),
  };
}

const check = (
  lines: ReadonlyArray<{ discount?: CaptureSaleLineDiscountDto }>,
  reader: ApproverStandingReader,
) => checkLineDiscountApprovers(client, { scope: SCOPE, operatorUserId: OPERATOR, lines }, reader);

describe("checkLineDiscountApprovers — manager_session: the Transaction Operator", () => {
  it.each([
    ["verified", MANAGER],
    ["inactive_membership", { ...MANAGER, active: false }],
    ["inactive_membership", null],
    ["not_manager", { ...MANAGER, roleCode: "store_staff" }],
    ["no_store_access", { ...MANAGER, storeAccess: false }],
  ] as const)("reads %s from the operator's standing", async (verdict, standing) => {
    const reader = readerOf({ [OPERATOR]: standing });
    const result = await check([discount("manager_session", SENT_APPROVER)], reader);
    expect(result.checks).toEqual([verdict]);
    expect(reader.approverStanding).toHaveBeenCalledTimes(1);
    expect(reader.approverStanding).toHaveBeenCalledWith(client, { scope: SCOPE, userId: OPERATOR });
    expect(result.findings).toEqual(
      verdict === "verified" ? [] : [{ reason: verdict, authoritySource: "manager_session" }],
    );
  });
});

describe("checkLineDiscountApprovers — an unknown till operator (Console repair)", () => {
  it("reads manager_session as approver_not_sent with no lookup, and still checks a sent approver", async () => {
    const reader = readerOf({ [SENT_APPROVER]: MANAGER });
    const result = await checkLineDiscountApprovers(
      client,
      {
        scope: SCOPE,
        operatorUserId: undefined,
        lines: [discount("manager_session"), discount("cashier_approval", SENT_APPROVER)],
      },
      reader,
    );
    expect(result).toEqual({ checks: ["approver_not_sent", "verified"], findings: [] });
    expect(reader.approverStanding).toHaveBeenCalledTimes(1);
    expect(reader.approverStanding).toHaveBeenCalledWith(client, { scope: SCOPE, userId: SENT_APPROVER });
  });
});

describe("checkLineDiscountApprovers — cashier_approval", () => {
  it("without approverUserId is approver_not_sent, with no lookup and no finding", async () => {
    const reader = readerOf({ [OPERATOR]: MANAGER });
    const result = await check([discount("cashier_approval")], reader);
    expect(result).toEqual({ checks: ["approver_not_sent"], findings: [] });
    expect(reader.approverStanding).not.toHaveBeenCalled();
  });

  it("with approverUserId checks THAT user, not the operator", async () => {
    const reader = readerOf({ [OPERATOR]: MANAGER, [SENT_APPROVER]: { ...MANAGER, roleCode: "store_staff" } });
    const result = await check([discount("cashier_approval", SENT_APPROVER)], reader);
    expect(result).toEqual({
      checks: ["not_manager"],
      findings: [{ reason: "not_manager", authoritySource: "cashier_approval" }],
    });
    expect(reader.approverStanding.mock.calls.map((c) => (c[1] as { userId: string }).userId)).toEqual([SENT_APPROVER]);
  });
});

describe("checkLineDiscountApprovers — lines and lookups", () => {
  it("is null on a line without a discount, and reads nothing for a sale without one", async () => {
    const reader = readerOf({});
    expect(await check([{}, {}], reader)).toEqual({ checks: [null, null], findings: [] });
    expect(reader.approverStanding).not.toHaveBeenCalled();
  });

  it("reads each distinct user once per sale, in line order", async () => {
    const reader = readerOf({ [OPERATOR]: null, [SENT_APPROVER]: MANAGER });
    const result = await check(
      [
        discount("manager_session"),
        {},
        discount("cashier_approval", SENT_APPROVER),
        discount("manager_session"),
        discount("cashier_approval"),
        discount("cashier_approval", SENT_APPROVER),
      ],
      reader,
    );
    expect(result.checks).toEqual([
      "inactive_membership",
      null,
      "verified",
      "inactive_membership",
      "approver_not_sent",
      "verified",
    ]);
    expect(reader.approverStanding.mock.calls.map((c) => (c[1] as { userId: string }).userId)).toEqual([
      OPERATOR,
      SENT_APPROVER,
    ]);
    expect(result.findings).toEqual([
      { reason: "inactive_membership", authoritySource: "manager_session" },
      { reason: "inactive_membership", authoritySource: "manager_session" },
    ]);
  });

  it("lets a failing standing read propagate (the capture transaction is aborted anyway)", async () => {
    const reader: ApproverStandingReader = { approverStanding: jest.fn().mockRejectedValue(new Error("57014")) };
    await expect(check([discount("manager_session")], reader)).rejects.toThrow("57014");
  });
});

describe("reportDiscountApproverFindings — the signal", () => {
  beforeEach(() => record.mockReset());

  it("counts and warns once per finding, with allowlisted fields only and no id", () => {
    const warn = jest.fn();
    reportDiscountApproverFindings(
      [
        { reason: "not_manager", authoritySource: "manager_session" },
        { reason: "no_store_access", authoritySource: "cashier_approval" },
      ],
      { warn },
    );
    expect(record.mock.calls).toEqual([
      [{ reason: "not_manager", authority_source: "manager_session" }],
      [{ reason: "no_store_access", authority_source: "cashier_approval" }],
    ]);
    expect(warn).toHaveBeenCalledTimes(2);
    const [fields, message] = warn.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toEqual({
      event: DISCOUNT_APPROVER_UNVERIFIED_EVENT,
      reason: "not_manager",
      authority_source: "manager_session",
      outcome: "recorded",
    });
    expect(Object.keys(fields).sort()).toEqual(["authority_source", "event", "outcome", "reason"]);
    expect(message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/);
  });

  it("emits nothing without findings (verified and approver_not_sent are never findings)", () => {
    const warn = jest.fn();
    reportDiscountApproverFindings([], { warn });
    expect(record).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("never throws when the metric or the log sink throws, and still logs after a failing metric", () => {
    record.mockImplementation(() => {
      throw new Error("meter down");
    });
    const warn = jest.fn(() => {
      throw new Error("sink down");
    });
    expect(() => reportDiscountApproverFindings([{ reason: "inactive_membership", authoritySource: "manager_session" }], { warn })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("the warning's event name is fixed (dashboards and alerts key on it)", () => {
    expect(DISCOUNT_APPROVER_UNVERIFIED_EVENT).toBe("sale.discount.approver_unverified");
  });
});

describe("sale_discount_approver_unverified_total — registration", () => {
  it("is in the label allowlist with `reason` and `authority_source` only", () => {
    expect(ALLOWED_METRIC_LABELS["sale_discount_approver_unverified_total"]).toEqual(["reason", "authority_source"]);
  });

  it("the real helper accepts every reason and authority source without a live SDK", () => {
    const actual = jest.requireActual<typeof import("../../../../src/catalog/sales/sale-discount-approver.metrics")>(
      "../../../../src/catalog/sales/sale-discount-approver.metrics",
    );
    for (const reason of ["inactive_membership", "not_manager", "no_store_access"] as const) {
      for (const authority_source of ["cashier_approval", "manager_session"] as const) {
        expect(() => actual.recordSaleDiscountApproverUnverified({ reason, authority_source })).not.toThrow();
      }
    }
  });
});
