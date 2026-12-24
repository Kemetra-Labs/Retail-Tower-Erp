import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { Features } from "@/next/org/Features";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { apiError, dayMeter, fullActive, fullNone, notInPlanFeature } from "./ai-plan-fixtures";

/**
 * RTV-69 Organization > Features, the AI plan: what an owner and a tenant admin see, when nothing is
 * shown at all, and the owner's switch per Ask (one keyed PUT that names the version last read, the
 * same key after no answer, a new read after any refusal).
 */
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map() }));
const api = vi.hoisted(() => ({ read: vi.fn(), put: vi.fn() }));
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: api.read,
  consolePutTenantAiFeatureOptOut: api.put,
}));
// The other rows of the view are not under test: they stay in their loading state.
const never = vi.hoisted(() => () => new Promise(() => {}));
vi.mock("@/lib/tracked-selling-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/tracked-selling-queries")>()),
  getTrackedSellingSetting: never,
}));
vi.mock("@/lib/inventory-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/inventory-queries")>()),
  getShipmentTransfersSetting: never,
}));
vi.mock("@/lib/count-session-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/count-session-queries")>()),
  getCountSessionsSetting: never,
  getCountSelfApprovalSetting: never,
}));

const SALES = "ai.manager_sales.ask_explain";
const SHIFT = "ai.manager_shift.ask_explain";
const STOCK = "ai.manager_stock.ask_explain";
const ask = (featureId: string, over: object = {}) => ({
  featureId,
  availability: "available",
  unavailableReason: null,
  entitled: true,
  optOut: { optedOut: false, changedAt: null },
  meters: [{ ...dayMeter, window: "month", limit: 500, used: 88, reserved: 0, remaining: 412 }],
  ...over,
});
const OFF = {
  availability: "unavailable",
  unavailableReason: "feature_disabled_tenant",
  optOut: { optedOut: true, changedAt: "2026-10-12T08:15:00Z" },
};
const plan = (over: object = {}) => ({
  ...fullActive,
  state: "trial",
  features: [ask(SALES), ask(SHIFT, OFF)],
  ...over,
});
const ok = (data: unknown) => ({ status: 200, data });

const adapter = { useStores: () => ({ rows: [], state: "ready", retry: () => {} }) };
function mount(role = "owner", path = "/f") {
  const access = {
    tenantId: "t1",
    tenantName: "Nile Demo Retail",
    role,
    owner: role === "owner",
    limited: false,
    ownerMember: role === "owner",
    activeStoreId: null,
  };
  const client = createQueryClient();
  const router = createMemoryRouter([{ path: "/f", element: <Features access={access} /> }], {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={client}>
      <ShellProvider
        value={{
          adapter: adapter as unknown as VNextAdapter,
          workspaces: [],
          pickScope: async () => true,
        }}
      >
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return client;
}
const panel = () => screen.findByRole("region", { name: "AI plan" });
const settled = () =>
  waitFor(() => expect(api.read).toHaveBeenCalled()).then(() => act(async () => {}));
async function openSwitch(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog");
}
function send(dialog: HTMLElement, name: string, reason = "Not needed now") {
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: reason } });
  fireEvent.click(within(dialog).getByRole("button", { name }));
}
const OFF_SALES = "Switch off “Ask about sales”";
const ON_SHIFT = "Switch on “Ask about shifts and cash”";

beforeEach(() => {
  setLocale("en");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  api.read.mockReset().mockResolvedValue(ok(plan()));
  api.put.mockReset();
});
afterEach(() => cleanup());

describe("what is shown", () => {
  test("the state, the start, the end date, each Ask by name and what is left this month", async () => {
    mount();
    const p = within(await panel());
    expect(p.getByText("Trial")).toBeTruthy();
    const region = await panel();
    expect(region.querySelector(`time[datetime='${fullActive.effectiveFrom}']`)).not.toBeNull();
    expect(region.querySelector(`time[datetime='${fullActive.effectiveUntil}']`)).not.toBeNull();
    expect(p.getByRole("heading", { name: "Ask about sales" })).toBeTruthy();
    expect(p.getByRole("heading", { name: "Ask about shifts and cash" })).toBeTruthy();
    expect(p.getByText("Available")).toBeTruthy();
    expect(p.getByText("Switched off by your account owner")).toBeTruthy();
    // Only a usable Ask shows its allowance.
    expect(p.getAllByText(/412 of 500 requests left/)).toHaveLength(1);
    expect(region.querySelector("time[datetime='2026-10-12T08:15:00Z']")).not.toBeNull();
    expect(api.read).toHaveBeenCalledTimes(1);
  });

  test("a plan without an end date says so", async () => {
    api.read.mockResolvedValue(ok(plan({ effectiveUntil: null })));
    mount();
    expect(within(await panel()).getByText("No end date")).toBeTruthy();
  });

  test("the stock Ask has its name; an Ask this Console does not know shows its id", async () => {
    api.read.mockResolvedValue(ok(plan({ features: [ask(STOCK), ask("ai.new_thing.ask")] })));
    mount();
    const p = within(await panel());
    expect(p.getByRole("heading", { name: "Ask about stock" })).toBeTruthy();
    const id = p.getByText("ai.new_thing.ask");
    expect(id.tagName).toBe("BDI");
    expect(id.getAttribute("dir")).toBe("ltr");
    expect(p.getByRole("button", { name: "Switch off “ai.new_thing.ask”" })).toBeTruthy();
  });

  test("a plan past its end date says it has ended and offers no switch", async () => {
    const ended = {
      availability: "unavailable",
      unavailableReason: "trial_expired",
    };
    api.read.mockResolvedValue(
      ok(plan({ effectiveUntil: "2026-10-01T00:00:00Z", features: [ask(SALES, ended)] })),
    );
    mount("owner", `/f?panel=feature:ai:${SALES}`);
    const p = within(await panel());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(p.getByText("Ended")).toBeTruthy();
    expect(p.queryByText("Trial")).toBeNull();
    expect(
      p.getByText("The plan has ended, so these questions are no longer answered."),
    ).toBeTruthy();
    expect(p.queryByRole("button")).toBeNull();
  });

  test("an Ask outside the plan is not listed", async () => {
    const stock = { ...notInPlanFeature, featureId: STOCK };
    api.read.mockResolvedValue(ok(plan({ features: [ask(SALES), stock] })));
    mount();
    const p = within(await panel());
    expect(p.getByRole("heading", { name: "Ask about sales" })).toBeTruthy();
    expect(p.queryByText("Ask about stock")).toBeNull();
    expect(p.queryByText("Not in your plan")).toBeNull();
  });

  test("a cancelled plan says so, with no list, no switch and no invented end date", async () => {
    const none = { ...notInPlanFeature, featureId: SALES };
    api.read.mockResolvedValue(
      ok(plan({ state: "cancelled", effectiveUntil: null, features: [none] })),
    );
    mount();
    const p = within(await panel());
    expect(p.getByText("Cancelled")).toBeTruthy();
    expect(p.queryByText("No end date")).toBeNull();
    expect(p.queryByText("What this plan includes")).toBeNull();
    expect(p.queryByRole("button")).toBeNull();
  });

  test("in the grace period an Ask can be switched off, but not on (it would not answer)", async () => {
    api.read.mockResolvedValue(ok(plan({ state: "grace" })));
    mount("owner", `/f?panel=feature:ai:${SHIFT}`);
    const p = within(await panel());
    expect(p.getByRole("button", { name: OFF_SALES })).toBeTruthy();
    expect(p.queryByRole("button", { name: ON_SHIFT })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("in Arabic", async () => {
    setLocale("ar");
    mount();
    const region = await screen.findByRole("region", { name: "خطة الذكاء الاصطناعي" });
    expect(within(region).getByRole("button", { name: "أوقف «اسأل عن المبيعات»" })).toBeTruthy();
  });
});

describe("when nothing is shown", () => {
  test("a shop that never had a plan", async () => {
    api.read.mockResolvedValue(ok(fullNone));
    mount();
    await settled();
    expect(screen.queryByText("AI plan")).toBeNull();
  });

  test.each([404, 501])("a server without this read (%s)", async (status) => {
    api.read.mockResolvedValue({ status, error: apiError("not_found") });
    mount();
    await settled();
    expect(screen.queryByText("AI plan")).toBeNull();
  });

  test("while the first read is running", async () => {
    api.read.mockReturnValue(new Promise(() => {}));
    mount();
    await settled();
    expect(screen.queryByText("AI plan")).toBeNull();
  });

  test("a role the server answers with less than the full view is never asked for", async () => {
    mount("store_manager");
    await screen.findByRole("heading", { name: "Batch selling" });
    expect(api.read).not.toHaveBeenCalled();
  });
});

test("a failed read says so with its request id, and Try again reads it again", async () => {
  api.read.mockResolvedValueOnce({ status: 503, error: apiError("entitlement_unavailable") });
  mount();
  const p = within(await panel());
  expect(p.getByText(/Couldn't load AI plan/)).toBeTruthy();
  expect(p.getByText("req-ai-1")).toBeTruthy();
  fireEvent.click(p.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("heading", { name: "Ask about sales" })).toBeTruthy();
});

describe("the owner's switch", () => {
  test("a tenant admin sees the plan, no switch, and who can change it", async () => {
    mount("tenant_admin", `/f?panel=feature:ai:${SALES}`);
    const p = within(await panel());
    expect(p.getByText("Only the owner can switch these off or on.")).toBeTruthy();
    expect(p.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("switching off needs a reason, then sends one PUT with the version read; the answer is shown", async () => {
    const after = plan({ optOutVersion: 3, features: [ask(SALES, OFF), ask(SHIFT, OFF)] });
    api.put.mockResolvedValue(ok(after));
    mount();
    const dialog = await openSwitch(OFF_SALES);
    expect(
      within(dialog).getByText(/stops answering everyone, from the next question/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: OFF_SALES }));
    expect(await within(dialog).findByText("Write the reason for this change.")).toBeTruthy();
    expect(api.put).not.toHaveBeenCalled();

    api.read.mockResolvedValue(ok(after));
    send(dialog, OFF_SALES, "  Not needed now ");
    expect(await screen.findByText("“Ask about sales” is switched off.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Switch on “Ask about sales”" })).toBeTruthy();
    expect(api.put).toHaveBeenCalledTimes(1);
    expect(api.put).toHaveBeenCalledWith(
      "t1",
      SALES,
      { expectedOptOutVersion: 2, optedOut: true, reason: "Not needed now" },
      expect.stringMatching(/^[\x21-\x7E]{16,128}$/),
    );
  });

  test("switching on sends optedOut false", async () => {
    api.put.mockResolvedValue(ok(plan({ optOutVersion: 3, features: [ask(SALES), ask(SHIFT)] })));
    mount();
    send(await openSwitch(ON_SHIFT), ON_SHIFT);
    expect(await screen.findByText("“Ask about shifts and cash” is switched on.")).toBeTruthy();
    expect(api.put.mock.calls[0]?.[1]).toBe(SHIFT);
    expect(api.put.mock.calls[0]?.[2]).toMatchObject({ optedOut: false });
  });

  test("a saved change makes every Ask panel's availability stale", async () => {
    api.put.mockResolvedValue(ok(plan({ optOutVersion: 3 })));
    const client = mount();
    client.setQueryData(["ai-entitlements", "t1", "manager-sales"], true);
    send(await openSwitch(OFF_SALES), OFF_SALES);
    await screen.findByText("“Ask about sales” is switched off.");
    expect(client.getQueryState(["ai-entitlements", "t1", "manager-sales"])?.isInvalidated).toBe(
      true,
    );
  });

  test("no answer: the plan is read again, and a repeat sends the same key", async () => {
    api.put.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(ok(plan()));
    mount();
    const dialog = await openSwitch(OFF_SALES);
    send(dialog, OFF_SALES);
    expect(await within(dialog).findByText(/couldn't confirm the change/)).toBeTruthy();
    expect(api.read.mock.calls.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(within(dialog).getByRole("button", { name: OFF_SALES }));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
    expect(api.put.mock.calls[1]?.[3]).toBe(api.put.mock.calls[0]?.[3]);
  });

  test("no answer but the change was saved: nothing more is sent", async () => {
    api.put.mockResolvedValue({ status: 503, error: apiError("unavailable") });
    mount();
    const dialog = await openSwitch(OFF_SALES);
    api.read.mockResolvedValue(ok(plan({ optOutVersion: 3, features: [ask(SALES, OFF)] })));
    send(dialog, OFF_SALES);
    expect(await within(dialog).findByText(/already in this state/)).toBeTruthy();
    const button = within(dialog).getByRole("button", { name: OFF_SALES });
    expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  test("changed by someone else: said, read again, and the next try names the new version with a new key", async () => {
    api.put.mockResolvedValue({ status: 409, error: apiError("ai_opt_out_changed_concurrently") });
    mount();
    const dialog = await openSwitch(OFF_SALES);
    api.read.mockResolvedValue(ok(plan({ optOutVersion: 5 })));
    send(dialog, OFF_SALES);
    expect(await within(dialog).findByText(/One of these switches changed since/)).toBeTruthy();
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
    await act(async () => {});
    fireEvent.click(within(dialog).getByRole("button", { name: OFF_SALES }));
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
    expect(api.put.mock.calls[1]?.[2]).toMatchObject({ expectedOptOutVersion: 5 });
    expect(api.put.mock.calls[1]?.[3]).not.toBe(api.put.mock.calls[0]?.[3]);
  });

  test.each([
    [422, "not_entitled", /not in the plan now/, false],
    [404, "not_found", /can't be changed now/, false],
    [403, "origin_rejected", /You can't change this/, false],
    [401, "unauthenticated", /session ended/, false],
    [409, "idempotency_key_conflict", /refused \(status 409\)/, false],
    [425, "idempotency_in_flight", /still being saved/, true],
    [429, "rate_limited", /Too many requests/, true],
  ])(
    "%s %s is said in words; the key is kept only when the change may repeat",
    async (status, code, words, kept) => {
      api.put.mockResolvedValue({ status, error: apiError(code) });
      mount();
      const dialog = await openSwitch(OFF_SALES);
      send(dialog, OFF_SALES);
      expect(await within(dialog).findByText(words)).toBeTruthy();
      expect(within(dialog).getByText("req-ai-1")).toBeTruthy();
      await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
      await act(async () => {});
      fireEvent.click(within(dialog).getByRole("button", { name: OFF_SALES }));
      await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
      expect(api.put.mock.calls[1]?.[3] === api.put.mock.calls[0]?.[3]).toBe(kept);
    },
  );

  test.each([
    ["a known Ask", SALES, OFF_SALES],
    ["an Ask this Console does not know", "ai.new_thing.ask", "Switch off “ai.new_thing.ask”"],
  ])("a re-read that fails keeps the sheet and blocks sending: %s", async (_name, id, off) => {
    api.read.mockResolvedValue(ok(plan({ features: [ask(id)] })));
    api.put.mockResolvedValue({ status: 409, error: apiError("ai_opt_out_changed_concurrently") });
    mount();
    const dialog = await openSwitch(off);
    api.read.mockResolvedValue({ status: 503, error: apiError("entitlement_unavailable") });
    send(dialog, off);
    expect(await within(dialog).findByText(/could not be read/)).toBeTruthy();
    const button = within(dialog).getByRole("button", { name: off });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(api.put).toHaveBeenCalledTimes(1);
  });

  test("the plan lost the Ask meanwhile: the sheet stays and says nothing changed", async () => {
    api.put.mockResolvedValue({ status: 422, error: apiError("not_entitled") });
    mount();
    const dialog = await openSwitch(ON_SHIFT);
    api.read.mockResolvedValue(
      ok(plan({ features: [ask(SALES), { ...notInPlanFeature, featureId: SHIFT }] })),
    );
    send(dialog, ON_SHIFT);
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(within(dialog).getByText(/not in the plan now/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  });
});
