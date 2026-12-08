/**
 * RT-1694 slice 2 — the apply status of the latest VAT revision (`tenant-vat-setting.openapi.yaml` 1.0.0-draft,
 * "Apply status"), decided from the provisioning facts. Pure, no database.
 */
import type { VatCarrier } from "../../src/erp-provisioning";
import { vatApplyStatus, type VatSiteFacts } from "../../src/tenant-vat-setting/vat-apply-status";

const REV = "0190f0a0-0000-7000-8000-000000000001";
const T0 = new Date("2026-12-01T10:00:00.000Z");
const T1 = new Date("2026-12-02T10:00:00.000Z");
const T2 = new Date("2026-12-03T10:00:00.000Z");

const carrier = (status: string, over: Partial<VatCarrier> = {}): VatCarrier => ({
  status,
  terminalAt: null,
  lastErrorClass: null,
  createdAt: T0,
  ...over,
});

const facts = (over: Partial<VatSiteFacts> = {}): VatSiteFacts => ({
  provisioned: true,
  provisionedAt: T0,
  latestRevisionId: REV,
  carriers: [],
  ...over,
});

describe("RT-1694 vatApplyStatus", () => {
  it("is not_provisioned while the tenant has no site, whatever its revisions", () => {
    expect(vatApplyStatus(facts({ provisioned: false, provisionedAt: null }))).toEqual({
      status: "not_provisioned",
      appliedAt: null,
      failureCode: null,
    });
    expect(vatApplyStatus(facts({ provisioned: false, latestRevisionId: null }))).toEqual({
      status: "not_provisioned",
      appliedAt: null,
      failureCode: null,
    });
  });

  it("is applied at the provisioning time when the tenant never set the switch (the site holds the default)", () => {
    expect(vatApplyStatus(facts({ latestRevisionId: null }))).toEqual({
      status: "applied",
      appliedAt: T0.toISOString(),
      failureCode: null,
    });
    // An adopted site has no provisioning time.
    expect(vatApplyStatus(facts({ latestRevisionId: null, provisionedAt: null })).appliedAt).toBeNull();
  });

  it("is pending when no request carried the latest revision (a change to an existing site)", () => {
    expect(vatApplyStatus(facts())).toEqual({ status: "pending", appliedAt: null, failureCode: null });
  });

  it("is pending while a carrier is open, even after an earlier one failed", () => {
    expect(vatApplyStatus(facts({ carriers: [carrier("claimed")] })).status).toBe("pending");
    expect(
      vatApplyStatus(
        facts({ carriers: [carrier("failed_permanent", { lastErrorClass: "conflict" }), carrier("requested", { createdAt: T1 })] }),
      ).status,
    ).toBe("pending");
  });

  it("is applied at the newest succeeded carrier's terminal time", () => {
    const applied = vatApplyStatus(
      facts({
        carriers: [
          carrier("succeeded", { terminalAt: T1 }),
          carrier("succeeded", { terminalAt: T2 }),
          carrier("failed_permanent", { lastErrorClass: "conflict" }),
        ],
      }),
    );
    expect(applied).toEqual({ status: "applied", appliedAt: T2.toISOString(), failureCode: null });
  });

  it("is failed with the newest ended carrier's error class when none is open or succeeded", () => {
    expect(
      vatApplyStatus(
        facts({
          carriers: [
            carrier("failed_permanent", { lastErrorClass: "dependency", createdAt: T0 }),
            carrier("cancelled", { lastErrorClass: "capacity", createdAt: T1 }),
          ],
        }),
      ),
    ).toEqual({ status: "failed", appliedAt: null, failureCode: "capacity" });
  });

  it("names no failure code it does not know", () => {
    expect(vatApplyStatus(facts({ carriers: [carrier("compensated", { lastErrorClass: "something_else" })] }))).toEqual({
      status: "failed",
      appliedAt: null,
      failureCode: null,
    });
  });
});
