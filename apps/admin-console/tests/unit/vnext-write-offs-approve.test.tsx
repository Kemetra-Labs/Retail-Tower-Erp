import { setLocale } from "@/i18n/locale";
import { resetRateLimit } from "@/lib/rate-limit";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CAIRO,
  ME,
  MILK,
  MOVE,
  R1,
  SAMI,
  listOf,
  requestLine,
  writeOff,
} from "./write-off-fixtures";
import { LIST, STORES, mount } from "./write-off-harness";

/** RTV-30 approve several: what can be ticked, the one confirm, and each row's result. */
let role: string | null = "owner";
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: ME, is_platform_admin: role === null },
      active_tenant: { id: "t1", name: "Delta" },
      active_store: null,
      active_role_code: role,
      memberships: [{ tenant_id: "t1", role_code: role, store_access_kind: "all" }],
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map([[SAMI, "Sami"]]) }));

const api = vi.hoisted(() => ({
  listWriteOffRequests: vi.fn(),
  approveWriteOffRequest: vi.fn(),
}));
vi.mock("@/lib/write-off-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/write-off-queries")>()),
  ...api,
}));
vi.mock("@/lib/rf2-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/rf2-queries")>()),
  listStores: async () => ({ status: 200, data: STORES }),
}));

const R2 = "0190f000-0000-7000-8000-00000000e002";
const R3 = "0190f000-0000-7000-8000-00000000e003";
const ok = <T,>(data: T, status = 200) => ({ status, data });
const refused = (status: number, code: string, retryAfter?: number) => ({
  status,
  retryAfter,
  error: { error: { code, message: "server words", request_id: "req-1" } },
});
const one = writeOff({ totalValue: "10.5000" });
const two = writeOff({
  id: R2,
  totalValue: "0.2500",
  lines: [requestLine({ tenantProductRef: MILK, productName: "Milk" })],
});
const rows = (...items: unknown[]) => api.listWriteOffRequests.mockResolvedValue(ok(listOf(items)));
const click = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }));
const inConfirm = () => within(screen.getByRole("alertdialog"));
/** The ids and request of every approve call, in order. */
const sent = () =>
  api.approveWriteOffRequest.mock.calls.map((c) => [c[0].requestId, c[1]] as const);
const results = () => within(screen.getByRole("region", { name: "Approval results" }));

/** An answer that arrives when the test says so. */
function held() {
  let release: (value: unknown) => void = () => {};
  const answer = new Promise((done) => {
    release = done;
  });
  return { answer, release: (value: unknown) => release(value) };
}

async function approveAll(n: number): Promise<void> {
  await click(`Select all shown (${n})`);
  await click(`Approve selected (${n})`);
  fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
}

beforeEach(() => {
  setLocale("en");
  resetRateLimit();
  role = "owner";
  for (const fn of Object.values(api)) fn.mockReset();
  api.approveWriteOffRequest.mockResolvedValue(ok(one));
  rows(one, two);
});
afterEach(cleanup);

describe("what can be ticked", () => {
  test("a blocked, refused or partly shown request cannot; show all lets it", async () => {
    const lines = [1, 2, 3, 4].map((lineNo) => requestLine({ lineNo }));
    rows(
      writeOff({ blocks: [{ lineNo: 1, cause: "moved" }] }),
      writeOff({ id: R2, callerMayApprove: false, callerRefusal: "own_request" }),
      writeOff({ id: R3, lines }),
    );
    mount(LIST);
    await screen.findByText("Show all its products to select it.");
    expect(screen.getAllByRole("checkbox", { name: /Cannot be approved|You cannot/ })).toHaveLength(
      2,
    );
    for (const box of screen.getAllByRole("checkbox").filter((b) => b.closest(".d-wo-pick"))) {
      expect((box as HTMLInputElement).disabled).toBe(true);
    }
    expect(screen.queryByRole("button", { name: /Select all shown/ })).toBeNull();
    await click("+1 product");
    expect(await screen.findByRole("button", { name: "Select all shown (1)" })).toBeTruthy();
  });

  test("no ticking for platform staff, who cannot approve", async () => {
    role = null;
    mount(LIST);
    await screen.findByText("Milk", { selector: "bdi" });
    expect(screen.queryByRole("button", { name: /Select all/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Select Cairo/ })).toBeNull();
  });
});

describe("the one confirm and the run", () => {
  test("adds the values exactly and approves one after another", async () => {
    mount(LIST);
    await click("Select all shown (2)");
    await click("Approve selected (2)");
    expect(inConfirm().getByText(/10\.75/)).toBeTruthy();
    expect(api.approveWriteOffRequest).not.toHaveBeenCalled();
    fireEvent.click(inConfirm().getByRole("button", { name: "Approve" }));
    expect(await results().findByText("2 of 2 approved.")).toBeTruthy();
    expect(sent()).toEqual([
      [R1, []],
      [R2, []],
    ]);
    const keys = api.approveWriteOffRequest.mock.calls.map((c) => c[2]);
    expect(new Set(keys).size).toBe(2);
  });

  test("two requests that together take more of a batch than recorded say so (RTV-77)", async () => {
    const line = requestLine({
      trackingIdentityId: "b1",
      trackingCode: "LOT-7",
      quantity: "2.0000",
      recordedBatchQuantity: "3.0000",
    });
    rows(writeOff({ lines: [line] }), writeOff({ id: R2, lines: [line] }));
    mount(LIST);
    await screen.findByRole("button", { name: "Select all shown (2)" });
    // Each row shows the record; each alone is within it, so neither row warns.
    expect(screen.getAllByText("3 kg")).toHaveLength(2);
    expect(screen.queryByText(/more of this batch than is recorded/)).toBeNull();
    await click("Select all shown (2)");
    await click("Approve selected (2)");
    expect(inConfirm().getByText(/more of this batch than is recorded/)).toBeTruthy();
    expect(inConfirm().getByText("LOT-7")).toBeTruthy();
    expect(inConfirm().getByText("3 kg")).toBeTruthy();
  });

  test("an unknown value is counted, not added as zero", async () => {
    rows(one, writeOff({ id: R2 }));
    mount(LIST);
    await click("Select all shown (2)");
    await click("Approve selected (2)");
    expect(inConfirm().getByText(/1 with unknown value/)).toBeTruthy();
    expect(inConfirm().queryByText(/10\.5/)).toBeNull();
  });

  test("each overlap needs its own tick, and only ticked ids are sent", async () => {
    const overlap = (id: string, committed: boolean) => ({
      lineNo: 1,
      id,
      kind: committed ? "move" : "write_off",
      committed,
      quantity: "2.5000",
      at: "2026-12-19T10:00:00Z",
    });
    rows(
      writeOff({ overlaps: [overlap(MOVE, true), overlap(R2, false)] }),
      writeOff({ id: R2, overlaps: [overlap(R1, false)] }),
    );
    mount(LIST);
    await click("Select all shown (2)");
    await click("Approve selected (2)");
    const confirm = inConfirm().getByRole("button", { name: "Approve" });
    const ticks = inConfirm().getAllByRole("checkbox");
    // The first for what already happened, the second for the first one in this run.
    expect(ticks).toHaveLength(2);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ticks[0] as HTMLElement);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(ticks[1] as HTMLElement);
    fireEvent.click(confirm);
    await results().findByText("2 of 2 approved.");
    expect(sent()).toEqual([
      [R1, [MOVE]],
      [R2, [R1]],
    ]);
  });

  test("one failure does not stop the rest; a changed overlap is not confirmed", async () => {
    rows(one, two, writeOff({ id: R3 }));
    api.approveWriteOffRequest
      .mockResolvedValueOnce(refused(409, "write_off_request_not_pending"))
      .mockResolvedValueOnce(refused(409, "adjustment_overlap_unconfirmed"));
    mount(LIST);
    await approveAll(3);
    expect(await results().findByText("1 of 3 approved.")).toBeTruthy();
    expect(results().getByText("No longer waiting")).toBeTruthy();
    expect(results().getByText("Something new to check")).toBeTruthy();
    expect(sent()).toHaveLength(3);
  });

  test("a lost answer is sent once more with the same key, then offered again", async () => {
    rows(one);
    api.approveWriteOffRequest.mockRejectedValue(new Error("offline"));
    mount(LIST);
    await approveAll(1);
    expect(await results().findByText("Not known")).toBeTruthy();
    const calls = api.approveWriteOffRequest.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[2]).toBe(calls[0]?.[2]);
    api.approveWriteOffRequest.mockResolvedValue(ok(one));
    fireEvent.click(results().getByRole("button", { name: "Send again" }));
    expect(await results().findByText("1 of 1 approved.")).toBeTruthy();
    expect(calls[2]?.[2]).toBe(calls[0]?.[2]);
  });

  test("a long 429 pauses; Continue sends the same key", async () => {
    api.approveWriteOffRequest.mockResolvedValueOnce(refused(429, "rate_limited", 300));
    mount(LIST);
    await approveAll(2);
    await click("Continue");
    expect(await results().findByText("2 of 2 approved.")).toBeTruthy();
    const calls = api.approveWriteOffRequest.mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[1]?.[2]).toBe(calls[0]?.[2]);
  });

  test("a 401 stops the run", async () => {
    api.approveWriteOffRequest.mockResolvedValue(refused(401, "unauthorized"));
    mount(LIST);
    await approveAll(2);
    expect(await results().findByText("0 of 2 approved.")).toBeTruthy();
    expect(results().getByText("Not sent")).toBeTruthy();
    expect(sent()).toHaveLength(1);
  });

  test("Stop ends after the current one", async () => {
    const first = held();
    api.approveWriteOffRequest.mockReturnValueOnce(first.answer);
    mount(LIST);
    await approveAll(2);
    await click("Stop after this one");
    first.release(ok(one));
    expect(await results().findByText("1 of 2 approved.")).toBeTruthy();
    expect(sent()).toHaveLength(1);
  });

  test.each(["leaving the page", "Stop"])(
    "%s during a wait sends nothing more, and the row was not looked at",
    async (how) => {
      api.approveWriteOffRequest.mockResolvedValueOnce(refused(429, "rate_limited", 60));
      const router = mount(LIST);
      await approveAll(2);
      await waitFor(() => expect(sent()).toHaveLength(1));
      if (how === "Stop") await click("Stop after this one");
      else await router.navigate("/next/elsewhere");
      await new Promise((done) => setTimeout(done, 500));
      expect(sent()).toHaveLength(1);
      if (how === "Stop") {
        expect(results().getByText("0 of 2 approved.")).toBeTruthy();
        expect(results().getAllByText("Not sent")).toHaveLength(2);
      }
    },
  );

  test.each([425, 429])("a short %s wait is sat out with the same key", async (status) => {
    rows(one);
    api.approveWriteOffRequest.mockResolvedValueOnce(refused(status, "busy", 0));
    mount(LIST);
    await approveAll(1);
    expect(await results().findByText("1 of 1 approved.", {}, { timeout: 5000 })).toBeTruthy();
    const calls = api.approveWriteOffRequest.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]?.[2]).toBe(calls[0]?.[2]);
  });

  test("a 401 on the resend stops the run", async () => {
    api.approveWriteOffRequest
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(refused(401, "unauthorized"));
    mount(LIST);
    await approveAll(2);
    expect(await results().findByText("0 of 2 approved.")).toBeTruthy();
    expect(results().getByText("Not known")).toBeTruthy();
    expect(results().getByText("Not sent")).toBeTruthy();
    expect(sent().map(([id]) => id)).toEqual([R1, R1]);
  });

  test("while paused only Continue is offered, and it sends the rows left", async () => {
    api.approveWriteOffRequest
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(refused(429, "rate_limited", 300));
    mount(LIST);
    await approveAll(2);
    await screen.findByRole("button", { name: "Continue" });
    expect(results().queryByRole("button", { name: "Send again" })).toBeNull();
    await click("Continue");
    expect(await results().findByText("1 of 2 approved.")).toBeTruthy();
    expect(results().getByRole("button", { name: "Send again" })).toBeTruthy();
    expect(sent().map(([id]) => id)).toEqual([R1, R1, R2, R2]);
  });

  test("the results take focus and keep it from a later filter change", async () => {
    mount(LIST);
    await approveAll(2);
    await results().findByText("2 of 2 approved.");
    const heading = screen.getByRole("heading", { name: "Approval results" });
    expect(document.activeElement).toBe(heading);
    const show = screen.getByRole("combobox");
    show.focus();
    api.listWriteOffRequests.mockResolvedValue(ok(listOf([])));
    fireEvent.change(show, { target: { value: "approved" } });
    await screen.findByText("No request matches.");
    expect(document.activeElement).toBe(screen.getByRole("combobox"));
    expect(screen.getByRole("heading", { name: "Approval results" })).toBe(heading);
  });

  test("leaving the page stops before the next call", async () => {
    const first = held();
    api.approveWriteOffRequest.mockReturnValueOnce(first.answer);
    const router = mount(LIST);
    await approveAll(2);
    await waitFor(() => expect(sent()).toHaveLength(1));
    await router.navigate("/next/elsewhere");
    await screen.findByText("elsewhere");
    first.release(ok(one));
    await new Promise((done) => setTimeout(done, 20));
    expect(sent()).toHaveLength(1);
  });

  test("Arabic names the bar and the confirm", async () => {
    setLocale("ar");
    mount(`${LIST}?store=${CAIRO}`);
    await click("تحديد كل المعروض (2)");
    await click("الموافقة على المحدد (2)");
    expect(inConfirm().getByText("الموافقة على طلبين؟")).toBeTruthy();
  });
});

describe("a row whose earlier send got no answer", () => {
  const lost = () => new Error("offline");

  test("Send again that must wait long stays not known, never 'not sent'", async () => {
    rows(one);
    api.approveWriteOffRequest
      .mockRejectedValueOnce(lost())
      .mockRejectedValueOnce(lost())
      .mockResolvedValueOnce(refused(429, "rate_limited", 300));
    mount(LIST);
    await approveAll(1);
    await results().findByText("Not known");
    fireEvent.click(results().getByRole("button", { name: "Send again" }));
    await waitFor(() => expect(sent()).toHaveLength(3));
    expect(await results().findByRole("button", { name: "Send again" })).toBeTruthy();
    expect(results().getByText("Not known")).toBeTruthy();
    expect(results().queryByText("Not sent")).toBeNull();
  });

  test("a long wait after a lost answer pauses before the next row", async () => {
    api.approveWriteOffRequest
      .mockRejectedValueOnce(lost())
      .mockResolvedValueOnce(refused(429, "rate_limited", 300));
    mount(LIST);
    await approveAll(2);
    await screen.findByRole("button", { name: "Continue" });
    expect(results().getByText("Not known")).toBeTruthy();
    expect(sent().map(([id]) => id)).toEqual([R1, R1]);
    await click("Continue");
    expect(await results().findByText("1 of 2 approved.")).toBeTruthy();
    expect(sent().map(([id]) => id)).toEqual([R1, R1, R2]);
  });
});
