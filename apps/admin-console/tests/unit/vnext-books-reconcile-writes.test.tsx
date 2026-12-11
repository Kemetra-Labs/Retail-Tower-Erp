import { setLocale, translate } from "@/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAPPING_B,
  PRODUCT_A,
  PRODUCT_B,
  RESULT_A,
  RUN_A,
  backlogItem,
  failure,
  ok,
  repair,
  result,
  run,
  suggestionItem,
} from "./product-recon-fixtures";

const recon = vi.hoisted(() => ({
  listProductReconciliationBacklog: vi.fn(),
  listProductReconciliationRuns: vi.fn(),
  triggerProductReconciliationRun: vi.fn(),
  getProductReconciliationRunResults: vi.fn(),
  repairProductMapping: vi.fn(),
}));
vi.mock("@/lib/product-reconciliation-queries", () =>
  Object.fromEntries(
    Object.keys(recon).map((n) => [n, (...a: unknown[]) => recon[n as keyof typeof recon](...a)]),
  ),
);
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));

import { createQueryClient } from "@/lib/query";
import { Reconcile, RunResults } from "@/next/books/Reconcile";
import { booksCopyFor } from "@/next/books/copy";
import { OverlayRootProvider } from "@/next/ui";

/**
 * RT-1791 (Books W3) the Reconcile writes on the classic hooks, API mocked: start a run asks first
 * and says it reads ERPNext for the whole tenant; each confirmed click sends its own key, and one
 * confirm sends one request; a started run re-reads the history; `confirm` and `re_point` name the
 * mapping and the version the row was read with; a 409 re-reads and offers only Close; an answer
 * that may have applied is final and never re-sent; an outcome this build does not know is named
 * unknown; `suggest_confirm` never sends a reference outside 1 to 180 characters.
 */
const c = () => booksCopyFor("en");
const tr = (k: Parameters<typeof translate>[1], p?: Parameters<typeof translate>[2]) =>
  translate("en", k, p);
const scope = { tenantId: "t1", tenantName: "Delta", role: "owner" };
const set = vi.fn();

let search = "";
function Where() {
  search = useLocation().search;
  return null;
}

function mount(node: React.ReactNode, path = "/next/books/reconcile") {
  const qc = createQueryClient();
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <OverlayRootProvider value={document.body}>
          <Routes>
            <Route
              path="*"
              element={
                <>
                  {node}
                  <Where />
                </>
              }
            />
          </Routes>
        </OverlayRootProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return qc;
}

const mountReconcile = () =>
  mount(<Reconcile c={c()} scope={scope} params={new URLSearchParams()} set={set} />);

const dialog = () => screen.getByRole("alertdialog");
const sheet = () => screen.getByRole("dialog");
const keyOf = (call: unknown[] | undefined) => call?.[call.length - 1] as string;

beforeAll(() => setLocale("en"));
beforeEach(() => {
  for (const f of Object.values(recon)) f.mockReset();
  set.mockReset();
  recon.listProductReconciliationBacklog.mockResolvedValue(
    ok({ items: [backlogItem(), suggestionItem()], nextCursor: null }),
  );
  recon.listProductReconciliationRuns.mockResolvedValue(ok({ items: [run()], nextCursor: null }));
  recon.getProductReconciliationRunResults.mockResolvedValue(
    ok({ items: [result()], nextCursor: null }),
  );
});
afterEach(cleanup);

async function openStart() {
  fireEvent.click(await screen.findByRole("button", { name: tr("productRecon.trigger.start") }));
  return dialog();
}
const confirmStart = () =>
  fireEvent.click(
    within(dialog()).getByRole("button", { name: tr("productRecon.trigger.confirm") }),
  );

describe("Books > Reconcile > start a run", () => {
  test("asks first, says it reads ERPNext only, and a started run re-reads the history", async () => {
    mountReconcile();
    await screen.findByText(tr("productRecon.runs.viewResults"));
    const d = await openStart();
    expect(within(d).getByText(c().runReadsOnly)).toBeTruthy();
    expect(recon.triggerProductReconciliationRun).not.toHaveBeenCalled();
    recon.triggerProductReconciliationRun.mockResolvedValue(ok(run({ status: "running" }), 201));
    const before = recon.listProductReconciliationRuns.mock.calls.length;
    confirmStart();
    await within(dialog()).findByText(/Run started/);
    expect(recon.triggerProductReconciliationRun).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(recon.listProductReconciliationRuns.mock.calls.length).toBeGreaterThan(before),
    );
    // Final: only Close remains.
    expect(
      within(dialog()).queryByRole("button", { name: tr("productRecon.trigger.confirm") }),
    ).toBeNull();
    fireEvent.click(within(dialog()).getByRole("button", { name: c().close }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("a double click sends once; each new ask sends its own key", async () => {
    mountReconcile();
    recon.triggerProductReconciliationRun.mockResolvedValue(ok(run(), 201));
    await openStart();
    confirmStart();
    confirmStart();
    await within(dialog()).findByText(/Run started/);
    expect(recon.triggerProductReconciliationRun).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog()).getByRole("button", { name: c().close }));
    await openStart();
    confirmStart();
    await waitFor(() => expect(recon.triggerProductReconciliationRun).toHaveBeenCalledTimes(2));
    const [first, second] = recon.triggerProductReconciliationRun.mock.calls;
    expect(keyOf(first)).toBeTruthy();
    expect(keyOf(first)).not.toBe(keyOf(second));
  });

  test("an answer that may have applied is final and never re-sent", async () => {
    mountReconcile();
    recon.triggerProductReconciliationRun.mockResolvedValue(failure(503));
    await openStart();
    confirmStart();
    expect(await within(dialog()).findByText(c().reconUnconfirmed, { exact: false })).toBeTruthy();
    expect(
      within(dialog()).queryByRole("button", { name: tr("productRecon.trigger.confirm") }),
    ).toBeNull();
    expect(recon.triggerProductReconciliationRun).toHaveBeenCalledTimes(1);
  });

  test("a thrown request reads the same as an unconfirmed answer", async () => {
    mountReconcile();
    recon.triggerProductReconciliationRun.mockRejectedValue(new Error("offline"));
    await openStart();
    confirmStart();
    expect(await within(dialog()).findByText(c().reconUnconfirmed, { exact: false })).toBeTruthy();
  });

  test("a 429 may be sent again, with a new key", async () => {
    mountReconcile();
    recon.triggerProductReconciliationRun.mockResolvedValueOnce(failure(429, "x", 1));
    await openStart();
    confirmStart();
    expect(
      await within(dialog()).findByText(tr("productRecon.refusal.rateLimited"), { exact: false }),
    ).toBeTruthy();
    recon.triggerProductReconciliationRun.mockResolvedValueOnce(ok(run(), 201));
    confirmStart();
    await within(dialog()).findByText(/Run started/);
    const [first, second] = recon.triggerProductReconciliationRun.mock.calls;
    expect(keyOf(first)).not.toBe(keyOf(second));
  });
});

const confirmOpen = () => tr("productRecon.repair.confirmOpen");

describe("Books > Reconcile > repair a mapping", () => {
  test("confirm names the mapping and its version and sends them with one key", async () => {
    mountReconcile();
    fireEvent.click(await screen.findByRole("button", { name: confirmOpen() }));
    const d = dialog();
    expect(within(d).getByText(MAPPING_B)).toBeTruthy();
    expect(within(d).getByText("3")).toBeTruthy();
    expect(within(d).getByText(PRODUCT_B)).toBeTruthy();
    recon.repairProductMapping.mockResolvedValue(
      ok(repair({ repairKind: "confirm", targetRef: PRODUCT_B }), 201),
    );
    fireEvent.click(
      within(d).getByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    );
    fireEvent.click(
      within(d).getByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    );
    expect(
      await within(dialog()).findByText(tr("productRecon.repair.outcome.mapped")),
    ).toBeTruthy();
    expect(recon.repairProductMapping).toHaveBeenCalledTimes(1);
    const [body, key] = recon.repairProductMapping.mock.calls[0] as [
      Record<string, unknown>,
      string,
    ];
    expect(body).toMatchObject({
      repairKind: "confirm",
      tenantProductId: PRODUCT_B,
      mappingId: MAPPING_B,
      version: 3,
    });
    expect(body).not.toHaveProperty("runId");
    expect(key).toBeTruthy();
  });

  test("a 409 names the stale version, re-reads the backlog and offers only Close", async () => {
    mountReconcile();
    fireEvent.click(await screen.findByRole("button", { name: confirmOpen() }));
    recon.repairProductMapping.mockResolvedValue(failure(409));
    const before = recon.listProductReconciliationBacklog.mock.calls.length;
    fireEvent.click(
      within(dialog()).getByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    );
    expect(
      await within(dialog()).findByText(tr("productRecon.refusal.staleVersion", { version: 3 }), {
        exact: false,
      }),
    ).toBeTruthy();
    expect(
      within(dialog()).queryByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    ).toBeNull();
    await waitFor(() =>
      expect(recon.listProductReconciliationBacklog.mock.calls.length).toBeGreaterThan(before),
    );
  });

  test("an outcome this build does not know is named unknown", async () => {
    mountReconcile();
    fireEvent.click(await screen.findByRole("button", { name: confirmOpen() }));
    recon.repairProductMapping.mockResolvedValue(
      ok(repair({ repairKind: "confirm", outcome: "brand_new" as never }), 201),
    );
    fireEvent.click(
      within(dialog()).getByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    );
    expect(
      await within(dialog()).findByText(`${tr("productRecon.repair.outcome.unknown")} (brand_new)`),
    ).toBeTruthy();
  });

  test("a 404 is final; a repaired row that is gone hands focus to the backlog heading", async () => {
    mountReconcile();
    fireEvent.click(await screen.findByRole("button", { name: confirmOpen() }));
    recon.repairProductMapping.mockResolvedValueOnce(failure(404));
    fireEvent.click(
      within(dialog()).getByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    );
    expect(
      await within(dialog()).findByText(tr("productRecon.refusal.notFound"), { exact: false }),
    ).toBeTruthy();
    expect(
      within(dialog()).queryByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    ).toBeNull();
    fireEvent.click(within(dialog()).getByRole("button", { name: c().close }));

    // A recorded confirm; the re-read no longer lists the product.
    const open = screen.getByRole("button", { name: confirmOpen() });
    open.focus();
    fireEvent.click(open);
    recon.repairProductMapping.mockResolvedValueOnce(ok(repair({ repairKind: "confirm" }), 201));
    recon.listProductReconciliationBacklog.mockResolvedValue(
      ok({ items: [backlogItem()], nextCursor: null }),
    );
    fireEvent.click(
      within(dialog()).getByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    );
    await within(dialog()).findByText(tr("productRecon.repair.outcome.mapped"));
    await waitFor(() => expect(screen.queryByRole("button", { name: confirmOpen() })).toBeNull());
    fireEvent.click(within(dialog()).getByRole("button", { name: c().close }));
    await waitFor(() =>
      expect(document.activeElement?.id).toBe(
        screen.getByRole("heading", { name: tr("productRecon.backlog.title") }).id,
      ),
    );
  });

  test("an outcome recorded for another kind is read with the server's kind", async () => {
    mountReconcile();
    fireEvent.click(await screen.findByRole("button", { name: confirmOpen() }));
    recon.repairProductMapping.mockResolvedValue(
      ok(repair({ repairKind: "confirm", outcome: "no_op_echo" }), 201),
    );
    fireEvent.click(
      within(dialog()).getByRole("button", { name: tr("productRecon.repair.mapping.confirm") }),
    );
    expect(
      await within(dialog()).findByText(tr("productRecon.repair.outcome.no_op_echo_mapping")),
    ).toBeTruthy();
  });

  test("re_point on a run's result names the mapping and sends the result as its target", async () => {
    recon.getProductReconciliationRunResults.mockResolvedValue(
      ok({
        items: [
          result({
            mismatchClass: "attribute_drift",
            erpnextItemRef: "ITEM-GONE",
            mappingId: MAPPING_B,
            mappingVersion: 7,
          }),
        ],
        nextCursor: null,
      }),
    );
    mount(
      <RunResults c={c()} scope={scope} params={new URLSearchParams()} set={set} runId={RUN_A} />,
    );
    const open = await screen.findByRole("button", { name: tr("productRecon.repair.repointOpen") });
    // A real click focuses the button; jsdom's does not.
    open.focus();
    fireEvent.click(open);
    expect(within(dialog()).getByText(MAPPING_B)).toBeTruthy();
    expect(within(dialog()).getByText("7")).toBeTruthy();
    recon.repairProductMapping.mockResolvedValue(
      ok(repair({ targetKind: "result", targetRef: RESULT_A, repairKind: "re_point" }), 201),
    );
    fireEvent.click(
      within(dialog()).getByRole("button", { name: tr("productRecon.repair.mapping.repoint") }),
    );
    await within(dialog()).findByText(tr("productRecon.repair.outcome.mapped"));
    expect(recon.repairProductMapping.mock.calls[0]?.[0]).toMatchObject({
      repairKind: "re_point",
      tenantProductId: PRODUCT_A,
      mappingId: MAPPING_B,
      version: 7,
      runId: RUN_A,
      resultId: RESULT_A,
    });
    fireEvent.click(within(dialog()).getByRole("button", { name: c().close }));
    await waitFor(() => expect(document.activeElement).toBe(open));
  });
});

describe("Books > Reconcile > map a product to an item", () => {
  const openSheet = async () => {
    const [first] = await screen.findAllByRole("button", { name: tr("productRecon.repair.open") });
    fireEvent.click(first as HTMLElement);
    await waitFor(() => expect(search).toContain("panel=link-product"));
    return sheet();
  };
  const submit = () =>
    fireEvent.click(
      within(sheet()).getByRole("button", { name: tr("productRecon.repair.confirm") }),
    );
  const field = () => within(sheet()).getByLabelText(new RegExp(tr("productRecon.repair.ref")));

  test("an empty or too long reference is never sent", async () => {
    mountReconcile();
    await openSheet();
    submit();
    expect(await within(sheet()).findByText(tr("productRecon.repair.refInvalid"))).toBeTruthy();
    fireEvent.change(field(), { target: { value: "x".repeat(181) } });
    submit();
    await waitFor(() => expect(document.activeElement).toBe(field()));
    expect(recon.repairProductMapping).not.toHaveBeenCalled();
  });

  test("sends the trimmed reference once, then offers only Close", async () => {
    mountReconcile();
    await openSheet();
    expect(within(sheet()).getByText(PRODUCT_A)).toBeTruthy();
    fireEvent.change(field(), { target: { value: "  ITEM-COLA-330 " } });
    let answer: (v: unknown) => void = () => {};
    recon.repairProductMapping.mockReturnValue(
      new Promise((r) => {
        answer = r;
      }),
    );
    submit();
    submit();
    answer(ok(repair(), 201));
    expect(await within(sheet()).findByText(tr("productRecon.repair.outcome.mapped"))).toBeTruthy();
    expect(recon.repairProductMapping).toHaveBeenCalledTimes(1);
    expect(recon.repairProductMapping.mock.calls[0]?.[0]).toMatchObject({
      repairKind: "suggest_confirm",
      tenantProductId: PRODUCT_A,
      erpnextItemRef: "ITEM-COLA-330",
    });
    expect(
      within(sheet()).queryByRole("button", { name: tr("productRecon.repair.confirm") }),
    ).toBeNull();
  });

  test("a 400 keeps what was typed and may be sent again with a new key", async () => {
    mountReconcile();
    await openSheet();
    fireEvent.change(field(), { target: { value: "ITEM-X" } });
    recon.repairProductMapping.mockResolvedValueOnce(failure(400));
    submit();
    expect(
      await within(sheet()).findByText(tr("productRecon.refusal.rejected"), { exact: false }),
    ).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe("ITEM-X");
    recon.repairProductMapping.mockResolvedValueOnce(
      ok(repair({ outcome: "still_unmapped" }), 201),
    );
    submit();
    expect(
      await within(sheet()).findByText(tr("productRecon.repair.outcome.still_unmapped")),
    ).toBeTruthy();
    const [first, second] = recon.repairProductMapping.mock.calls;
    expect(keyOf(first)).not.toBe(keyOf(second));
  });
  test("a final answer is not shown again: a new ask opens a fresh form", async () => {
    mountReconcile();
    await openSheet();
    fireEvent.change(field(), { target: { value: "ITEM-X" } });
    recon.repairProductMapping.mockResolvedValue(failure(503));
    const before = recon.listProductReconciliationBacklog.mock.calls.length;
    submit();
    expect(await within(sheet()).findByText(c().repairUnconfirmed, { exact: false })).toBeTruthy();
    // It may have been recorded: the backlog is read again.
    await waitFor(() =>
      expect(recon.listProductReconciliationBacklog.mock.calls.length).toBeGreaterThan(before),
    );
    fireEvent.click(sheet().querySelector("[data-books-sheet-close]") as HTMLElement);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await openSheet();
    expect(within(sheet()).queryByText(c().repairUnconfirmed, { exact: false })).toBeNull();
    expect((field() as HTMLInputElement).value).toBe("ITEM-X");
    expect(recon.repairProductMapping).toHaveBeenCalledTimes(1);
  });

  test("another product opens with an empty reference", async () => {
    recon.listProductReconciliationBacklog.mockResolvedValue(
      ok({
        items: [backlogItem(), backlogItem({ tenantProductId: PRODUCT_B })],
        nextCursor: null,
      }),
    );
    mountReconcile();
    await openSheet();
    fireEvent.change(field(), { target: { value: "ITEM-X" } });
    fireEvent.click(within(sheet()).getByRole("button", { name: tr("common.cancel") }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(
      screen.getAllByRole("button", { name: tr("productRecon.repair.open") })[1] as HTMLElement,
    );
    await waitFor(() => expect(search).toContain("panel=link-product"));
    expect(within(sheet()).getByText(PRODUCT_B)).toBeTruthy();
    expect((field() as HTMLInputElement).value).toBe("");
  });

  test("a reloaded or pasted link to the Sheet has no target: the panel is dropped", async () => {
    mount(
      <Reconcile c={c()} scope={scope} params={new URLSearchParams()} set={set} />,
      "/next/books/reconcile?panel=link-product",
    );
    await waitFor(() => expect(search).not.toContain("panel="));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
