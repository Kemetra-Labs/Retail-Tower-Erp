import { formatDateTime } from "@/i18n";
import { setLocale } from "@/i18n/locale";
import { translate } from "@/i18n/translate";
import { createQueryClient } from "@/lib/query";
import { ShiftAskMount } from "@/shift-closes/ask/ShiftAskMount";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  SHIFT_ID,
  STORES,
  STORE_A,
  STORE_B,
  TENANT_ID,
  shiftAnswerBody,
  shiftRefusalBody,
} from "./ai-manager-shift-fixtures";

/**
 * RT-1849 panel: role and availability gating (the server's AI entitlements read), the request it
 * sends on the list and on a close's page, the rules it keeps (scope from the controls, a fresh
 * Idempotency-Key per submit), and how an answer is shown (amounts as recorded, null as Unknown).
 */
interface Ctx {
  user?: { is_platform_admin?: boolean };
  active_tenant?: { id: string } | null;
  active_role_code?: string | null;
  memberships?: Array<{ tenant_id: string; store_access_kind?: "all" | "specific" }>;
}
let ctx: Ctx = {};
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({ context: ctx }),
}));
vi.mock("@/shift-closes/useShiftCloses", () => ({
  useStoreDirectory: () => ({ stores: STORES, ready: true }),
}));

const explain = vi.fn();
vi.mock("@/lib/ai-manager-shift-queries", () => ({
  consoleExplainShift: (...a: unknown[]) => explain(...a),
}));
const entitlements = vi.fn();
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: (...a: unknown[]) => entitlements(...a),
}));
const view = (
  availability: "available" | "unavailable",
  featureId = "ai.manager_shift.ask_explain",
) => ({
  status: 200,
  data: {
    view: "minimal",
    evaluatedAt: "2026-12-15T08:00:00Z",
    features: [{ featureId, availability }],
  },
});

const t = (key: Parameters<typeof translate>[1]) => translate("en", key);
const ok = (data: unknown) => ({ status: 200, data });

function role(code: string, kind: "all" | "specific" = "all"): Ctx {
  return {
    active_tenant: { id: TENANT_ID },
    active_role_code: code,
    memberships: [{ tenant_id: TENANT_ID, store_access_kind: kind }],
  };
}

function mount(props: { shift?: { shiftId: string; storeId: string }; enabled?: boolean } = {}) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ShiftAskMount enabled={true} {...props} />
    </QueryClientProvider>,
  );
}

async function ask(chip: string) {
  fireEvent.click(await screen.findByRole("button", { name: chip }));
  fireEvent.click(screen.getByRole("button", { name: t("aiManagerShift.ask") }));
}

beforeEach(() => {
  ctx = role("owner");
  explain.mockReset();
  entitlements.mockReset();
  setLocale("en");
});
afterEach(() => cleanup());

describe("who gets the panel", () => {
  test("cashiers and platform admins get nothing and nothing is requested", async () => {
    for (const c of [role("cashier"), { ...role("owner"), user: { is_platform_admin: true } }]) {
      ctx = c;
      const { container } = render(
        <QueryClientProvider client={createQueryClient()}>
          <ShiftAskMount />
        </QueryClientProvider>,
      );
      await Promise.resolve();
      expect(container.innerHTML).toBe("");
      cleanup();
    }
    expect(entitlements).not.toHaveBeenCalled();
  });

  test("shown only when the server says the shift feature is available", async () => {
    entitlements.mockResolvedValue(view("available", "ai.manager_sales.ask_explain"));
    const off = render(
      <QueryClientProvider client={createQueryClient()}>
        <ShiftAskMount />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(entitlements).toHaveBeenCalledWith(TENANT_ID));
    expect(off.container.innerHTML).toBe("");
    cleanup();
    entitlements.mockResolvedValue(view("available"));
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ShiftAskMount />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: t("aiManagerShift.title") })).toBeTruthy();
  });

  test("a store manager is not offered the open-shift questions", async () => {
    ctx = role("store_manager", "specific");
    mount();
    await screen.findByRole("button", { name: t("aiManagerShift.chip.TS2") });
    expect(screen.queryByRole("button", { name: t("aiManagerShift.chip.TS5") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("aiManagerShift.chip.TS6") })).toBeNull();
  });

  test("the panel is in Arabic when the locale is Arabic", async () => {
    setLocale("ar");
    mount();
    expect(
      await screen.findByRole("heading", { name: translate("ar", "aiManagerShift.title") }),
    ).toBeTruthy();
  });
});

describe("on a close's page", () => {
  test("sends the close and its store with a fresh key each time, and shows the answer as recorded", async () => {
    explain.mockResolvedValue(ok(shiftAnswerBody()));
    mount({ shift: { shiftId: SHIFT_ID, storeId: STORE_A } });
    await ask(t("aiManagerShift.chip.TS1"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0]).toEqual({
      templateId: "T-S1",
      storeIds: [STORE_A],
      shiftId: SHIFT_ID,
      locale: "en",
    });

    expect(await screen.findByText(t("aiManagerShift.st.ts1Shortage"))).toBeTruthy();
    const table = screen.getByRole("table");
    const amount = within(table).getByText("-12.5000");
    expect(amount.getAttribute("dir")).toBe("ltr");
    expect(within(table).getByText(t("aiManagerShift.figure.unknown"))).toBeTruthy();
    expect(within(table).getByText(t("aiManagerShift.state.direction.shortage"))).toBeTruthy();
    expect(within(table).getByText("Maadi")).toBeTruthy();
    expect(within(table).queryByText("0")).toBeNull();
    expect(screen.getByText(t("aiManagerShift.decline.personNotNamed"))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: t("aiManagerShift.ask") }));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(2));
    expect(explain.mock.calls[1][1]).not.toBe(explain.mock.calls[0][1]);
  });

  test("a blame question gets the refusal copy, never an answer", async () => {
    explain.mockResolvedValue(ok(shiftRefusalBody("misconduct_attribution_not_supported")));
    mount({ shift: { shiftId: SHIFT_ID, storeId: STORE_A } });
    fireEvent.change(await screen.findByLabelText(t("aiManagerShift.question.label")), {
      target: { value: "did the cashier steal?" },
    });
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerShift.ask") }));
    expect(await screen.findByText(t("aiManagerShift.refusal.misconduct"))).toBeTruthy();
    expect(explain.mock.calls[0][0]).toMatchObject({
      question: "did the cashier steal?",
      shiftId: SHIFT_ID,
    });
  });
});

describe("on the list", () => {
  test("a closes question needs a store: nothing is sent until one is picked", async () => {
    explain.mockResolvedValue(ok(shiftAnswerBody({ templateId: "T-S2" })));
    mount();
    await ask(t("aiManagerShift.chip.TS2"));
    expect(await screen.findByText(t("aiManagerShift.error.noStore"))).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Nasr City" }));
    fireEvent.click(screen.getByRole("radio", { name: t("aiManagerShift.day.yesterday") }));
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerShift.ask") }));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0]).toEqual({
      templateId: "T-S2",
      storeIds: [STORE_B],
      dateRef: "yesterday",
      locale: "en",
    });
  });

  test("each close's instant is shown in its own store's time zone", async () => {
    const CLOSED = "2026-12-15T22:30:00Z";
    const cell = (field: string, value: string) => ({ ref: `shc:${STORE_B}:${field}`, value });
    explain.mockResolvedValue(
      ok(
        shiftAnswerBody({
          templateId: "T-S2",
          blocks: [
            {
              type: "table",
              columns: ["store", "closed_at"],
              rows: [[cell("storeId", STORE_B), cell("closedAt", CLOSED)]],
            },
          ],
          citations: [
            {
              ref: `shc:${STORE_B}:storeId`,
              operationId: "consoleListShiftCloses",
              fieldPath: "$.items[].storeId",
            },
            {
              ref: `shc:${STORE_B}:closedAt`,
              operationId: "consoleListShiftCloses",
              fieldPath: "$.items[].closedAt",
            },
          ],
        }),
      ),
    );
    mount();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Nasr City" }));
    await ask(t("aiManagerShift.chip.TS2"));
    const table = await screen.findByRole("table");
    const dubai = formatDateTime(CLOSED, { timeZone: "Asia/Dubai", locale: "en" });
    expect(dubai).not.toBe(formatDateTime(CLOSED, { timeZone: "UTC", locale: "en" }));
    expect(within(table).getByText(dubai)).toBeTruthy();
  });

  test("a 404 discloses nothing", async () => {
    explain.mockResolvedValue({ status: 404, error: { error: { code: "not_found" } } });
    mount();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Maadi" }));
    await ask(t("aiManagerShift.chip.TS4"));
    expect(await screen.findByText(t("aiManagerShift.denied"))).toBeTruthy();
  });
});
