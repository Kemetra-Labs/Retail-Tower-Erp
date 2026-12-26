import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1694: the tenant's VAT registration switch, against mocked contract
 * answers (`tenant-vat-setting.openapi.yaml` 1.0.0-draft).
 *
 * - owner: value, last change with name and reason, apply status, a change
 *   step with the accountant warning that sends only with a reason and the
 *   accountant confirmation (`accountantConfirmed: true`, the read's
 *   `expectedRevisionId`); 409 / 422 explained; a retry after no answer reuses
 *   the Idempotency-Key;
 * - tenant_admin: the read, no change step;
 * - another role, another tenant, the 404: nothing rendered.
 */
const getSetting = vi.fn();
const publish = vi.fn();
vi.mock("@/lib/vat-setting-queries", () => ({
  consoleGetTenantVatSetting: (...a: unknown[]) => getSetting(...a),
  consolePublishTenantVatSetting: (...a: unknown[]) => publish(...a),
}));
const listPeopleNames = vi.fn();
vi.mock("@/lib/people-queries", () => ({
  consoleListPeopleNames: (...a: unknown[]) => listPeopleNames(...a),
}));
const activeContext = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => activeContext(),
}));

import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { resetRateLimit } from "@/lib/rate-limit";
import { TenantVatSettingSection } from "@/vat-setting/TenantVatSettingSection";

const TENANT = "0190f000-0000-7000-8000-0000000000a1";
const OMAR = "0190f000-0000-7000-8000-0000000000c1";
const REV = "0190f000-0000-7000-8000-0000000000d1";

function ctx(role: string | null, tenantId = TENANT) {
  return { context: { active_tenant: { id: tenantId }, active_role_code: role } };
}

const neverChanged = {
  tenantId: TENANT,
  vatRegistered: false,
  latestRevisionId: null,
  latestRevision: null,
  apply: { status: "applied", appliedAt: null, failureCode: null },
};
const registered = {
  tenantId: TENANT,
  vatRegistered: true,
  latestRevisionId: REV,
  latestRevision: {
    revisionId: REV,
    vatRegistered: true,
    reason: "Registered with the tax authority",
    createdAt: "2026-12-04T08:00:00Z",
    createdByUserId: OMAR,
  },
  apply: { status: "pending", appliedAt: null, failureCode: null },
};

function renderSection(tenantId = TENANT): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <TenantVatSettingSection tenantId={tenantId} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openChange(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Register the tenant…" }));
  await screen.findByTestId("vat-setting-change");
}

function fillAndConfirm(reason = "Accountant approved"): void {
  fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: reason } });
  fireEvent.click(screen.getByTestId("vat-setting-accountant"));
}

beforeEach(() => {
  getSetting.mockReset();
  publish.mockReset();
  listPeopleNames.mockReset();
  activeContext.mockReset();
  resetRateLimit();
  activeContext.mockReturnValue(ctx("owner"));
  listPeopleNames.mockResolvedValue({
    status: 200,
    data: { items: [{ user_id: OMAR, display_name: "Omar Nabil" }] },
  });
});

afterEach(cleanup);

describe("who sees the section", () => {
  test.each(["store_manager", "cashier", null])("%s: nothing rendered, nothing asked", (role) => {
    activeContext.mockReturnValue(ctx(role));
    renderSection();
    expect(screen.queryByTestId("vat-setting-section")).toBeNull();
    expect(getSetting).not.toHaveBeenCalled();
  });

  test("another tenant than the session's: nothing rendered, nothing asked", () => {
    renderSection("0190f000-0000-7000-8000-0000000000a2");
    expect(screen.queryByTestId("vat-setting-section")).toBeNull();
    expect(getSetting).not.toHaveBeenCalled();
  });

  test("the non-disclosing 404 hides the section", async () => {
    getSetting.mockResolvedValue({ status: 404, error: { error: { code: "not_found" } } });
    renderSection();
    await waitFor(() => expect(getSetting).toHaveBeenCalledWith(TENANT));
    await waitFor(() => expect(screen.queryByTestId("vat-setting-section")).toBeNull());
  });

  test("tenant_admin: the read with name and reason, no change step", async () => {
    activeContext.mockReturnValue(ctx("tenant_admin"));
    getSetting.mockResolvedValue({ status: 200, data: registered });
    renderSection();
    expect((await screen.findByTestId("vat-setting-state")).textContent).toBe("Registered");
    expect(screen.getByText("View only. The tenant owner changes it.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("vat-setting-changed").textContent).toContain("Omar Nabil"),
    );
    expect(screen.getByTestId("vat-setting-changed").textContent).toContain(
      "Registered with the tax authority",
    );
    expect(screen.getByTestId("vat-setting-apply").textContent).toBe(
      "Waiting to be applied in the accounting system.",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("read states", () => {
  test("VAT per product (RTV-135): the open products and waiting sales, each under its heading", async () => {
    const lineTreatment = {
      productsWithoutCategory: { undecided: 2, otherRate: 0 },
      waitingSales: { total: 1, needCategory: 1, beforeBooksStart: 0, creditHeld: 0 },
    };
    activeContext.mockReturnValue(ctx("owner"));
    getSetting.mockResolvedValue({ status: 200, data: { ...neverChanged, lineTreatment } });
    renderSection();
    expect(await screen.findByRole("heading", { name: "Product VAT categories" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sales waiting to post" })).toBeTruthy();
    const open = screen.getByRole("link", { name: /2 products have no VAT category/ });
    expect(open.getAttribute("href")).toBe("/next/products?tax=unclassified");
    expect(screen.getByText(/VAT can be turned on once each/)).toBeTruthy();
  });

  test("a failed read shows the request id and retries", async () => {
    getSetting.mockResolvedValueOnce({
      status: 500,
      error: { error: { code: "internal", request_id: "req_vat_1" } },
    });
    renderSection();
    expect(await screen.findByText("The VAT setting could not be loaded.")).toBeTruthy();
    getSetting.mockResolvedValueOnce({ status: 200, data: neverChanged });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((await screen.findByTestId("vat-setting-state")).textContent).toBe("Not registered");
  });

  test("a 200 without the contract's shape is a failed read, never 'not registered'", async () => {
    getSetting.mockResolvedValue({ status: 200, data: { vatRegistered: false } });
    renderSection();
    expect(await screen.findByText("The VAT setting could not be loaded.")).toBeTruthy();
    expect(screen.queryByTestId("vat-setting-state")).toBeNull();
  });

  test("the default: never changed, not registered", async () => {
    getSetting.mockResolvedValue({ status: 200, data: neverChanged });
    renderSection();
    expect((await screen.findByTestId("vat-setting-state")).textContent).toBe("Not registered");
    expect(screen.getByTestId("vat-setting-changed").textContent).toContain(
      "not registered by default",
    );
  });
});

describe("owner change step", () => {
  test("opens on Cancel with the accountant warning, and sends nothing without reason and confirmation", async () => {
    getSetting.mockResolvedValue({ status: 200, data: neverChanged });
    renderSection();
    await openChange();
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(screen.getByText("Review this change with your accountant first")).toBeTruthy();
    expect(screen.getByText("The tenant will be VAT registered.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));
    expect(await screen.findByText("Write a reason for the change.")).toBeTruthy();
    expect(
      screen.getByText("Confirm that the accountant reviewed the change before sending."),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("vat-setting-accountant"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));
    expect(publish).not.toHaveBeenCalled();
  });

  test("Cancel closes the step without sending", async () => {
    getSetting.mockResolvedValue({ status: 200, data: neverChanged });
    renderSection();
    await openChange();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("vat-setting-change")).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });

  test("sends the new value, the trimmed reason, the token and accountantConfirmed: true", async () => {
    getSetting.mockResolvedValue({ status: 200, data: neverChanged });
    publish.mockResolvedValue({ status: 201, data: registered });
    renderSection();
    await openChange();
    fillAndConfirm("  Accountant approved  ");
    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));

    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    const [tenantId, body, key] = publish.mock.calls[0] as [string, unknown, string];
    expect(tenantId).toBe(TENANT);
    expect(body).toEqual({
      expectedRevisionId: null,
      vatRegistered: true,
      reason: "Accountant approved",
      accountantConfirmed: true,
    });
    expect(key).toMatch(/^[\x21-\x7E]{16,128}$/);
    expect(
      await screen.findByText(
        "The tenant is now VAT registered. It is applied in the accounting system shortly.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("vat-setting-state").textContent).toBe("Registered");
    expect(screen.queryByTestId("vat-setting-change")).toBeNull();
  });

  test("turning off sends the read's revision id as the token", async () => {
    getSetting.mockResolvedValue({ status: 200, data: registered });
    publish.mockResolvedValue({ status: 201, data: { ...registered, vatRegistered: false } });
    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel the registration…" }));
    fillAndConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Confirm cancelling the registration" }));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(publish.mock.calls[0]?.[1]).toMatchObject({
      expectedRevisionId: REV,
      vatRegistered: false,
    });
  });

  test("409 changed meanwhile: explained, the read fetched again", async () => {
    getSetting.mockResolvedValueOnce({ status: 200, data: neverChanged });
    getSetting.mockResolvedValue({ status: 200, data: registered });
    publish.mockResolvedValue({
      status: 409,
      error: { error: { code: "vat_setting_changed_concurrently", request_id: "req_vat_2" } },
    });
    renderSection();
    await openChange();
    fillAndConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));
    expect(await screen.findByText(/Someone else changed this setting just now/)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("vat-setting-state").textContent).toBe("Registered"),
    );
    expect(getSetting).toHaveBeenCalledTimes(2);
  });

  test("422 unchanged and 403 owner_required are explained", async () => {
    getSetting.mockResolvedValue({ status: 200, data: neverChanged });
    publish.mockResolvedValueOnce({
      status: 422,
      error: { error: { code: "vat_setting_unchanged" } },
    });
    renderSection();
    await openChange();
    fillAndConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));
    expect(
      await screen.findByText("The setting already has this value. Nothing was recorded."),
    ).toBeTruthy();

    publish.mockResolvedValueOnce({ status: 403, error: { error: { code: "owner_required" } } });
    await openChange();
    fillAndConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));
    expect(
      await screen.findByText("Only the tenant owner changes this setting. Nothing was recorded."),
    ).toBeTruthy();
  });

  test("no answer: the step stays open, and the retry reuses the key", async () => {
    getSetting.mockResolvedValue({ status: 200, data: neverChanged });
    publish.mockRejectedValueOnce(new TypeError("network"));
    publish.mockResolvedValueOnce({ status: 201, data: registered });
    renderSection();
    await openChange();
    fillAndConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));
    expect(await screen.findByText(/No answer arrived/)).toBeTruthy();
    expect(screen.getByTestId("vat-setting-change")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Confirm registration" }));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(publish.mock.calls[1]?.[2]).toBe(publish.mock.calls[0]?.[2]);
  });
});

describe("Arabic (RTL default copy)", () => {
  test("the section and the accountant warning read in Arabic", async () => {
    setLocale("ar");
    try {
      getSetting.mockResolvedValue({ status: 200, data: neverChanged });
      renderSection();
      expect((await screen.findByTestId("vat-setting-state")).textContent).toBe("غير مسجَّلة");
      expect(screen.getByRole("heading", { name: "التسجيل في ضريبة القيمة المضافة" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "تسجيل المؤسسة…" }));
      expect(await screen.findByText("راجِع هذا التغيير مع محاسبك أولًا")).toBeTruthy();
      expect(screen.getByText("راجع محاسب المؤسسة هذا التغيير.")).toBeTruthy();
    } finally {
      setLocale("en");
    }
  });
});
