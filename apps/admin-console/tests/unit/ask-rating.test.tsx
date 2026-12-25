import { setLocale } from "@/i18n/locale";
import { translate } from "@/i18n/translate";
import { createQueryClient } from "@/lib/query";
import { reportRateLimited, resetRateLimit } from "@/lib/rate-limit";
import { AskAnywhere } from "@/shell/AskAnywhere";
import type { LineId } from "@/shell/briefing/briefingLines";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { catalogAnswerBody } from "./ai-manager-catalog-fixtures";
import { opsAnswerBody } from "./ai-manager-ops-fixtures";
import { answerBody } from "./ai-manager-sales-fixtures";
import { shiftAnswerBody } from "./ai-manager-shift-fixtures";
import { STORE_A, TENANT_ID, stockAnswerBody } from "./ai-manager-stock-fixtures";

/**
 * RTV-85 "was this answer right?": what each Ask sends, that one answer gets one rating, and that a
 * rating that was not saved says so.
 */
const confirmTenant = vi.fn();
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "u1" },
      active_tenant: { id: TENANT_ID },
      active_store: null,
      active_role_code: "owner",
      memberships: [{ tenant_id: TENANT_ID, store_access_kind: "all", accessible_store_ids: [] }],
    },
    confirmTenant,
  }),
}));
vi.mock("@/stores/useStoreQueries", async (orig) => ({
  ...(await orig<typeof import("@/stores/useStoreQueries")>()),
  useStoreList: () => ({
    result: { kind: "rows", rows: [{ id: STORE_A, name: "Maadi", timezone: "Africa/Cairo" }] },
    isLoading: false,
  }),
}));
const api = vi.hoisted(() => ({ explain: vi.fn(), rate: vi.fn() }));
vi.mock("@/lib/ai-manager-sales-queries", () => ({ consoleExplainSales: api.explain }));
vi.mock("@/lib/ai-manager-shift-queries", () => ({ consoleExplainShift: api.explain }));
vi.mock("@/lib/ai-manager-ops-queries", () => ({ consoleExplainOps: api.explain }));
vi.mock("@/lib/ai-manager-stock-queries", () => ({ consoleExplainStock: api.explain }));
vi.mock("@/lib/ai-manager-catalog-queries", () => ({ consoleExplainCatalogQuality: api.explain }));
vi.mock("@/lib/ai-answer-feedback-queries", () => ({ consoleRateAiAnswer: api.rate }));

const t = (key: Parameters<typeof translate>[1]) => translate("en", key);
const press = (key: Parameters<typeof translate>[1]) =>
  fireEvent.click(screen.getByRole("button", { name: t(key) }));

/** Opens the Ask sheet's body on one area and gets an answer there. */
async function answered(area: LineId, body: unknown) {
  api.explain.mockResolvedValue({ status: 200, data: body });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <AskAnywhere areas={[area]} workspace="today" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const box = screen.getAllByRole("textbox").at(-1) as HTMLInputElement;
  fireEvent.change(box, { target: { value: "sales today" } });
  fireEvent.submit(box.form as HTMLFormElement);
  await screen.findByRole("region", { name: t("askRating.ask") });
}

beforeEach(() => {
  api.explain.mockReset();
  api.rate.mockReset().mockResolvedValue({ status: 204 });
  confirmTenant.mockReset().mockResolvedValue(true);
  setLocale("en");
});
afterEach(cleanup);

describe("rating an answer", () => {
  test.each([
    ["sales", "sales", answerBody()],
    ["shifts", "shift", shiftAnswerBody()],
    ["sync", "ops", opsAnswerBody()],
    ["stock", "stock", stockAnswerBody()],
    ["catalog", "catalog", catalogAnswerBody()],
  ] as const)(
    "%s: yes sends that Ask, its template and nothing else, once",
    async (area, ask, body) => {
      await answered(area, body);
      expect(api.rate).not.toHaveBeenCalled();
      press("askRating.yes");
      const thanks = await screen.findByRole("region", { name: t("askRating.thanks") });
      expect(document.activeElement).toBe(thanks);
      expect(api.rate).toHaveBeenCalledTimes(1);
      expect(api.rate.mock.calls[0]?.[0]).toEqual({
        featureId: `ai.manager_${ask}.ask_explain`,
        templateId: (body as { templateId: string }).templateId,
        verdict: "right",
      });
      expect(api.rate.mock.calls[0]?.[1]).toMatch(/^[\x21-\x7E]{16,128}$/);
      expect(screen.queryByRole("button", { name: t("askRating.yes") })).toBeNull();
    },
  );

  test.each([
    ["askRating.reason.figure", { reason: "figure_wrong" }],
    ["askRating.reason.other", { reason: "other_question" }],
    ["askRating.reason.unclear", { reason: "not_clear" }],
    ["askRating.reason.none", {}],
  ] as const)("no asks what was wrong, then sends one rating: %s", async (label, reason) => {
    await answered("stock", stockAnswerBody());
    press("askRating.no");
    expect(document.activeElement).toBe(screen.getByRole("region", { name: t("askRating.why") }));
    expect(api.rate).not.toHaveBeenCalled();
    press(label);
    await screen.findByRole("region", { name: t("askRating.thanks") });
    const { templateId } = stockAnswerBody();
    const featureId = "ai.manager_stock.ask_explain";
    expect(api.rate.mock.calls.map(([sent]) => sent)).toEqual([
      { featureId, templateId, verdict: "wrong", ...reason },
    ]);
  });

  test.each([
    ["a refused request", () => api.rate.mockResolvedValueOnce({ status: 500 }), 1],
    ["no connection", () => api.rate.mockRejectedValueOnce(new Error("offline")), 1],
    ["another tenant in this session", () => confirmTenant.mockResolvedValueOnce(false), 0],
  ])("%s: says it was not saved, and a second press saves it", async (_name, fail, sent) => {
    await answered("stock", stockAnswerBody());
    fail();
    press("askRating.yes");
    expect((await screen.findByRole("alert")).textContent).toContain(t("askRating.failed"));
    expect(api.rate).toHaveBeenCalledTimes(sent);
    press("askRating.yes");
    await screen.findByRole("region", { name: t("askRating.thanks") });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a retry of a lost request keeps its key; another verdict and a retry after a 5xx do not", async () => {
    await answered("stock", stockAnswerBody());
    api.rate
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"));
    press("askRating.yes");
    await screen.findByRole("alert");
    press("askRating.yes");
    await waitFor(() => expect(api.rate).toHaveBeenCalledTimes(2));
    await screen.findByRole("alert");
    api.rate.mockResolvedValueOnce({ status: 500 });
    press("askRating.no");
    press("askRating.reason.none");
    await waitFor(() => expect(api.rate).toHaveBeenCalledTimes(3));
    await screen.findByRole("alert");
    press("askRating.reason.none");
    await screen.findByRole("region", { name: t("askRating.thanks") });
    const keys = api.rate.mock.calls.map(([, key]) => key);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
  });

  test("while the server asked to wait, no rating is sent", async () => {
    await answered("stock", stockAnswerBody());
    act(() => reportRateLimited(30));
    const yes = screen.getByRole<HTMLButtonElement>("button", { name: t("askRating.yes") });
    expect(yes.disabled).toBe(true);
    act(() => resetRateLimit());
    expect(yes.disabled).toBe(false);
  });

  test("a new answer starts unrated; a refusal has nothing to rate", async () => {
    await answered("stock", stockAnswerBody());
    press("askRating.yes");
    await screen.findByRole("region", { name: t("askRating.thanks") });
    const box = screen.getAllByRole("textbox").at(-1) as HTMLInputElement;
    fireEvent.submit(box.form as HTMLFormElement);
    await screen.findByRole("region", { name: t("askRating.ask") });

    const refusal = { kind: "refusal", code: "unsupported_question", locale: "en" };
    api.explain.mockResolvedValue({ status: 200, data: refusal });
    fireEvent.submit(box.form as HTMLFormElement);
    await waitFor(() => expect(api.explain).toHaveBeenCalledTimes(3));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: t("askRating.ask") })).toBeNull(),
    );
  });
});
