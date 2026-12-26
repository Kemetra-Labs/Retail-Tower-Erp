/**
 * RTV-118: the held expired-batch sales panel. Only the owner releases, only once both dates cover
 * the sale, and an unconfirmed release keeps its idempotency key.
 */
import { booksCopyFor } from "@/next/books/copy";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const list = vi.fn();
const release = vi.fn();
vi.mock("@/lib/held-sales-queries", () => ({
  listExpiredHeldPostings: (...a: unknown[]) => list(...a),
  releaseHeldSale: (...a: unknown[]) => release(...a),
}));

import { createQueryClient } from "@/lib/query";
import { HeldSales } from "@/next/books/HeldSales";
import { OverlayRootProvider } from "@/next/ui";

const c = booksCopyFor("en");

function sale(nextStep: string) {
  return {
    workItemRef: "w1",
    saleRef: "s1",
    storeId: "st1",
    sourceSystem: "pos-pulse",
    externalId: "R-1001",
    nextStep,
    lines: [
      {
        saleLineRef: "l1",
        productName: "Panadol",
        batchCode: "B-7",
        businessDate: "2026-12-20",
        expiryDate: "2027-06-30",
        erpnextExpiryDate: null,
        erpnextExpiryKnown: false,
      },
    ],
  };
}
const page = (...items: unknown[]) => ({
  status: 200,
  data: { items, nextCursor: null },
});

function renderPanel(isOwner = true) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <OverlayRootProvider value={document.body}>
        <HeldSales
          c={c}
          query={{ tenantId: "t1", storeId: "", enabled: true }}
          stores={[]}
          isOwner={isOwner}
        />
      </OverlayRootProvider>
    </QueryClientProvider>,
  );
}

const button = () => screen.getByRole("button", { name: /R-1001.*to ERPNext/ });
const confirm = () =>
  within(screen.getByRole("alertdialog")).getByRole("button", {
    name: /^(Send to ERPNext|Confirm again)$/,
  });

beforeEach(() => {
  list.mockReset();
  release.mockReset();
});

describe("held expired-batch sales (Books › Sync)", () => {
  test("nothing held: nothing is shown", async () => {
    list.mockResolvedValue(page());
    const { container } = renderPanel();
    await waitFor(() => expect(container.textContent).toBe(""));
    expect(list).toHaveBeenCalled();
  });

  test("a sale not yet releasable says the next step and offers no button", async () => {
    list.mockResolvedValue(page(sale("await_erpnext_date")));
    renderPanel();
    expect(await screen.findByText(c.heldStep.await_erpnext_date)).toBeDefined();
    expect(screen.getByText(new RegExp(c.heldNotRead))).toBeDefined();
    expect(screen.queryByRole("button", { name: /to ERPNext/ })).toBeNull();
  });

  test("a tenant admin sees that the owner releases", async () => {
    list.mockResolvedValue(page(sale("release")));
    renderPanel(false);
    expect(await screen.findByText(c.heldOwnerOnly)).toBeDefined();
    expect(screen.queryByRole("button", { name: /to ERPNext/ })).toBeNull();
  });

  test("the owner confirms, and an unconfirmed release is retried with the same key", async () => {
    list.mockResolvedValue(page(sale("release")));
    release.mockResolvedValueOnce({ status: 425 }).mockResolvedValueOnce({ status: 201 });
    renderPanel();
    await waitFor(() => expect(button()).toBeDefined());
    fireEvent.click(button());
    expect(release).not.toHaveBeenCalled();
    fireEvent.click(confirm());
    expect(await screen.findByText(c.unconfirmed)).toBeDefined();
    fireEvent.click(confirm());
    expect(await screen.findByText(c.heldReleased)).toBeDefined();
    expect(release.mock.calls[0]).toEqual(release.mock.calls[1]);
    expect(release.mock.calls[0]?.[0]).toBe("w1");
  });

  test("a refusal shows why and reloads the list", async () => {
    list.mockResolvedValue(page(sale("release")));
    release.mockResolvedValue({
      status: 409,
      error: { error: { code: "batch_expired_in_erpnext" } },
    });
    renderPanel();
    await waitFor(() => expect(button()).toBeDefined());
    fireEvent.click(button());
    const reads = list.mock.calls.length;
    fireEvent.click(confirm());
    expect(await screen.findByText(c.heldStep.correct_in_erpnext)).toBeDefined();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(reads));
  });
});
