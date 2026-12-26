/**
 * HeartbeatReportSchema — backlogIndicator is a Postgres int4.
 * 2147483648 must fail here (400), not reach the UPSERT as 22003/500.
 */
import { HeartbeatReportSchema } from "../../src/connector-health/dto/connector-heartbeat.dto";

const INT4_MAX = 2147483647;

describe("HeartbeatReportSchema backlogIndicator int4 bound", () => {
  it("accepts the int4 maximum", () => {
    const parsed = HeartbeatReportSchema.parse({ backlogIndicator: INT4_MAX });
    expect(parsed.backlogIndicator).toBe(INT4_MAX);
  });

  it("rejects one past the int4 maximum", () => {
    const result = HeartbeatReportSchema.safeParse({ backlogIndicator: INT4_MAX + 1 });
    expect(result.success).toBe(false);
  });
});

describe("HeartbeatReportSchema count activation evidence (RT-1427)", () => {
  const checkedAt = "2026-11-16T10:00:00.000Z";

  it("accepts the kinds and a back-dated role report", () => {
    const parsed = HeartbeatReportSchema.parse({
      acceptedWorkItemKinds: ["sale_post", "reversal", "inventory_count"],
      backDatedRole: { status: "verified", checkedAt },
    });
    expect(parsed.acceptedWorkItemKinds).toContain("inventory_count");
    expect(parsed.backDatedRole?.status).toBe("verified");
  });

  it.each(["verified", "missing", "unknown"])("accepts role status %s", (status) => {
    expect(
      HeartbeatReportSchema.safeParse({ backDatedRole: { status, checkedAt } }).success,
    ).toBe(true);
  });

  it("rejects an unknown role status, a missing checkedAt and extra role keys", () => {
    for (const backDatedRole of [
      { status: "granted", checkedAt },
      { status: "verified" },
      { status: "verified", checkedAt, reportedAt: checkedAt },
    ]) {
      expect(HeartbeatReportSchema.safeParse({ backDatedRole }).success).toBe(false);
    }
  });

  it("takes the site's time zone as text of 1 to 64 characters, and does without it (RTV-44)", () => {
    expect(HeartbeatReportSchema.parse({ siteTimezone: "Africa/Cairo" }).siteTimezone).toBe("Africa/Cairo");
    expect(HeartbeatReportSchema.parse({}).siteTimezone).toBeUndefined();
    // An odd name must not cost the Connector its heartbeat; the count judges it.
    expect(HeartbeatReportSchema.safeParse({ siteTimezone: "Cairo Time" }).success).toBe(true);
    for (const siteTimezone of ["", "x".repeat(65), null, 2]) {
      expect(HeartbeatReportSchema.safeParse({ siteTimezone }).success).toBe(false);
    }
  });

  it("rejects duplicate work-item kinds (contract uniqueItems)", () => {
    expect(
      HeartbeatReportSchema.safeParse({ acceptedWorkItemKinds: ["reversal", "reversal"] }).success,
    ).toBe(false);
  });

  it("accepts the shipment-transfer kinds (RT-1519)", () => {
    const parsed = HeartbeatReportSchema.parse({
      acceptedWorkItemKinds: ["sale_post", "inventory_count", "transfer_dispatch", "transfer_receive"],
    });
    expect(parsed.acceptedWorkItemKinds).toEqual(
      expect.arrayContaining(["transfer_dispatch", "transfer_receive"]),
    );
  });

  it("still rejects a transfer-like kind that is not in the contract", () => {
    for (const kind of ["transfer", "transfer_out", "transfer_dispatch "]) {
      expect(HeartbeatReportSchema.safeParse({ acceptedWorkItemKinds: [kind] }).success).toBe(
        false,
      );
    }
  });

  it("accepts the four purchase kinds (RT-1691)", () => {
    const purchase = ["purchase_receipt", "purchase_invoice", "supplier_payment", "purchase_return"];
    const parsed = HeartbeatReportSchema.parse({ acceptedWorkItemKinds: ["sale_post", ...purchase] });
    expect(parsed.acceptedWorkItemKinds).toEqual(expect.arrayContaining(purchase));
  });

  it("accepts the two opening kinds (RT-1703)", () => {
    const opening = ["opening_stock", "opening_ledger"];
    const parsed = HeartbeatReportSchema.parse({ acceptedWorkItemKinds: ["sale_post", ...opening] });
    expect(parsed.acceptedWorkItemKinds).toEqual(expect.arrayContaining(opening));
  });

  it("still rejects an opening-like kind that is not in the contract", () => {
    for (const kind of ["opening", "opening_balance", "opening_invoice", "opening_stock "]) {
      expect(HeartbeatReportSchema.safeParse({ acceptedWorkItemKinds: [kind] }).success).toBe(
        false,
      );
    }
  });

  it("still rejects a purchase-like kind that is not in the contract", () => {
    for (const kind of ["purchase", "supplier_invoice", "goods_receipt", "purchase_receipt "]) {
      expect(HeartbeatReportSchema.safeParse({ acceptedWorkItemKinds: [kind] }).success).toBe(
        false,
      );
    }
  });

  it("accepts the drawer cash and hand write-off kinds (RTV-172)", () => {
    const parsed = HeartbeatReportSchema.parse({ acceptedWorkItemKinds: ["drawer_cash", "stock_write_off"] });
    expect(parsed.acceptedWorkItemKinds).toEqual(["drawer_cash", "stock_write_off"]);
  });

  it("rejects an unknown work-item kind", () => {
    expect(HeartbeatReportSchema.safeParse({ acceptedWorkItemKinds: ["refund"] }).success).toBe(
      false,
    );
  });
});
