import { setLocale } from "@/i18n/locale";
import { translate } from "@/i18n/translate";
import { createQueryClient } from "@/lib/query";
import { OpsAskMount } from "@/sale-sync/ask/OpsAskMount";
import type { OpsPage } from "@/sale-sync/ask/opsAskLogic";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  SALE_REF,
  STORE_A,
  TENANT_ID,
  opsAnswerBody,
  opsRefusalBody,
} from "./ai-manager-ops-fixtures";

/**
 * RT-1850 panel: role and availability gating, the request on the sync page (store filter) and on a
 * sale's page (that sale), the rules it keeps (a fresh Idempotency-Key per submit, OPS-06 explains
 * the last answer), and how an answer is shown (Unknown never zero, money and untrusted ids fenced,
 * no write control).
 */
interface Ctx {
  user?: { is_platform_admin?: boolean };
  active_tenant?: { id: string } | null;
  active_role_code?: string | null;
  memberships?: Array<{ tenant_id: string; store_access_kind?: "all" | "specific" }>;
}
let ctx: Ctx = {};
let sessionTenant: string | null = null;
let sessionUser: string | null = null;
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: { ...ctx, user: { id: "u1", ...ctx.user } },
    // RT-1852: the session's tenant as a fresh read sees it (another tab may have moved it).
    confirmTenant: async (id: string, user: string) =>
      id === (sessionTenant ?? ctx.active_tenant?.id) && user === (sessionUser ?? "u1"),
  }),
}));
const explain = vi.fn();
vi.mock("@/lib/ai-manager-ops-queries", () => ({
  consoleExplainOps: (...a: unknown[]) => explain(...a),
}));
const entitlements = vi.fn();
vi.mock("@/lib/ai-entitlements-queries", () => ({
  consoleGetTenantAiEntitlements: (...a: unknown[]) => entitlements(...a),
}));

const t = (key: Parameters<typeof translate>[1]) => translate("en", key);
const ok = (data: unknown) => ({ status: 200, data });
const SALE: OpsPage = { kind: "sale", saleRef: SALE_REF, storeId: STORE_A };
const SYNC_ALL: OpsPage = { kind: "sync", storeId: "", valid: true };

function role(code: string, kind: "all" | "specific" = "all"): Ctx {
  return {
    active_tenant: { id: TENANT_ID },
    active_role_code: code,
    memberships: [{ tenant_id: TENANT_ID, store_access_kind: kind }],
  };
}

/** `null`: no override, so the mount asks the server whether the feature is available. */
function mount(page: OpsPage, enabled: boolean | null = true) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <OpsAskMount page={page} enabled={enabled ?? undefined} />
    </QueryClientProvider>,
  );
}

async function ask(chip: string) {
  fireEvent.click(await screen.findByRole("button", { name: chip }));
  fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.ask") }));
}

beforeEach(() => {
  sessionTenant = null;
  sessionUser = null;
  ctx = role("owner");
  explain.mockReset();
  entitlements.mockReset();
  setLocale("en");
});
afterEach(() => cleanup());

describe("who gets the panel", () => {
  test("store managers and platform admins get nothing and nothing is requested", async () => {
    for (const c of [
      role("store_manager"),
      { ...role("owner"), user: { is_platform_admin: true } },
    ]) {
      ctx = c;
      const { container } = mount(SALE, null);
      await Promise.resolve();
      expect(container.innerHTML).toBe("");
      cleanup();
    }
    expect(entitlements).not.toHaveBeenCalled();
  });

  test("shown only when the server says the ops feature is available", async () => {
    entitlements.mockResolvedValue({
      status: 200,
      data: {
        view: "minimal",
        evaluatedAt: "2026-12-16T08:00:00Z",
        features: [{ featureId: "ai.manager_ops.ask_explain", availability: "available" }],
      },
    });
    mount(SALE, null);
    expect(await screen.findByRole("heading", { name: t("aiManagerOps.title") })).toBeTruthy();
    expect(entitlements).toHaveBeenCalledWith(TENANT_ID);
  });

  test("the panel is in Arabic when the locale is Arabic", async () => {
    setLocale("ar");
    mount(SALE);
    expect(
      await screen.findByRole("heading", { name: translate("ar", "aiManagerOps.title") }),
    ).toBeTruthy();
  });
});

describe("on a sale's page", () => {
  test("sends that sale and its store with a fresh key, and shows the answer as read", async () => {
    explain.mockResolvedValue(ok(opsAnswerBody()));
    mount(SALE);
    await ask(t("aiManagerOps.chip.OPS03"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0]).toEqual({
      templateId: "OPS-03",
      saleRef: SALE_REF,
      storeId: STORE_A,
      period: "current",
      locale: "en",
    });

    expect(await screen.findByText(t("aiManagerOps.st.undetermined"))).toBeTruthy();
    expect(screen.getByText(t("aiManagerOps.decline.postingNotProven"))).toBeTruthy();
    expect(screen.getByText(t("aiManagerOps.diag.boundary.undetermined"))).toBeTruthy();
    const table = screen.getByRole("table");
    // A null count and an unknown ERP state both read Unknown, never zero or "not posted".
    expect(t("aiManagerOps.state.unknown")).toBe(t("aiManagerOps.figure.unknown"));
    expect(within(table).getAllByText(t("aiManagerOps.figure.unknown"))).toHaveLength(2);
    expect(within(table).queryByText("0")).toBeNull();
    const money = within(table).getByText("-150.2500 EGP");
    expect(money.getAttribute("dir")).toBe("ltr");
    const id = within(table).getByText("SINV-0042");
    expect(id.tagName).toBe("BDI");
    expect(id.closest("a")).toBeNull();
    expect(screen.queryByRole("button", { name: /retry|repair|write off/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.ask") }));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(2));
    expect(explain.mock.calls[1][1]).not.toBe(explain.mock.calls[0][1]);
  });

  test("OPS-06 is offered after an answer and explains that answer", async () => {
    explain.mockResolvedValue(ok(opsAnswerBody()));
    mount(SALE);
    expect(screen.queryByRole("button", { name: t("aiManagerOps.chip.OPS06") })).toBeNull();
    await ask(t("aiManagerOps.chip.OPS03"));
    await screen.findByText(t("aiManagerOps.st.undetermined"));
    explain.mockResolvedValue(ok(opsAnswerBody({ templateId: "OPS-06", diagnosis: undefined })));
    await ask(t("aiManagerOps.chip.OPS06"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(2));
    expect(explain.mock.calls[1][0]).toMatchObject({
      templateId: "OPS-06",
      previousIntent: { templateId: "OPS-03", storeId: STORE_A, saleRef: SALE_REF },
    });
  });

  test("a repair request gets the refusal copy, never an action", async () => {
    explain.mockResolvedValue(ok(opsRefusalBody("write_action_not_supported")));
    mount(SALE);
    fireEvent.change(await screen.findByLabelText(t("aiManagerOps.question.label")), {
      target: { value: "retry this sale" },
    });
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.ask") }));
    expect(await screen.findByText(t("aiManagerOps.refusal.write"))).toBeTruthy();
    expect(explain.mock.calls[0][0]).toMatchObject({
      question: "retry this sale",
      saleRef: SALE_REF,
    });
  });
});

describe("OPS-06 explains only the answer on screen", () => {
  test("after OPS-06 another OPS-06 keeps the same intent; a typed question carries it too", async () => {
    explain.mockResolvedValue(ok(opsAnswerBody()));
    mount(SALE);
    await ask(t("aiManagerOps.chip.OPS03"));
    await screen.findByText(t("aiManagerOps.st.undetermined"));
    explain.mockResolvedValue(ok(opsAnswerBody({ templateId: "OPS-06", diagnosis: undefined })));
    await ask(t("aiManagerOps.chip.OPS06"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(2));
    await screen.findByRole("button", { name: t("aiManagerOps.chip.OPS06") });
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.ask") }));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(3));
    const intent = { templateId: "OPS-03", storeId: STORE_A, saleRef: SALE_REF };
    expect(explain.mock.calls[2][0].previousIntent).toEqual(intent);
    fireEvent.change(screen.getByLabelText(t("aiManagerOps.question.label")), {
      target: { value: "why unknown?" },
    });
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.ask") }));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(4));
    expect(explain.mock.calls[3][0]).toMatchObject({
      question: "why unknown?",
      previousIntent: intent,
    });
  });

  test("a refusal after an answer withdraws OPS-06", async () => {
    explain.mockResolvedValue(ok(opsAnswerBody()));
    mount(SALE);
    await ask(t("aiManagerOps.chip.OPS03"));
    await screen.findByRole("button", { name: t("aiManagerOps.chip.OPS06") });
    explain.mockResolvedValue(ok(opsRefusalBody("sale_not_found")));
    await ask(t("aiManagerOps.chip.OPS04"));
    await screen.findByText(t("aiManagerOps.refusal.saleNotFound"));
    expect(screen.queryByRole("button", { name: t("aiManagerOps.chip.OPS06") })).toBeNull();
  });

  test("a failed OPS-06 withdraws its selection: Ask asks for a new choice", async () => {
    explain.mockResolvedValue(ok(opsAnswerBody()));
    mount(SALE);
    await ask(t("aiManagerOps.chip.OPS03"));
    await screen.findByRole("button", { name: t("aiManagerOps.chip.OPS06") });
    explain.mockResolvedValue(ok(opsRefusalBody("sale_not_found")));
    await ask(t("aiManagerOps.chip.OPS06"));
    await screen.findByText(t("aiManagerOps.refusal.saleNotFound"));
    expect(screen.queryByRole("button", { name: t("aiManagerOps.chip.OPS06") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.ask") }));
    expect(await screen.findByText(t("aiManagerOps.error.noChoice"))).toBeTruthy();
    expect(explain).toHaveBeenCalledTimes(2);
  });

  test("a new scope restarts the panel: no old answer, no OPS-06", async () => {
    explain.mockResolvedValue(ok(opsAnswerBody({ templateId: "OPS-01", diagnosis: undefined })));
    const client = createQueryClient();
    const view = (page: OpsPage) => (
      <QueryClientProvider client={client}>
        <OpsAskMount page={page} enabled={true} />
      </QueryClientProvider>
    );
    const { rerender } = render(view({ kind: "sync", storeId: STORE_A, valid: true }));
    await ask(t("aiManagerOps.chip.OPS01"));
    expect(await screen.findByRole("table")).toBeTruthy();
    rerender(view({ kind: "sync", storeId: "", valid: true }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: t("aiManagerOps.chip.OPS06") })).toBeNull();
  });

  test("OPS-06 time basis codes read as copy", async () => {
    explain.mockResolvedValue(
      ok(
        opsAnswerBody({
          templateId: "OPS-06",
          diagnosis: undefined,
          blocks: [
            {
              type: "table",
              columns: ["as_of_kind"],
              rows: [[{ ref: "cat:scope:x.asOf", value: "read_time" }]],
            },
          ],
          citations: [],
        }),
      ),
    );
    mount(SALE);
    await ask(t("aiManagerOps.chip.OPS03"));
    const table = await screen.findByRole("table");
    expect(within(table).getByText(t("aiManagerOps.asOfKind.readTime"))).toBeTruthy();
  });
});

describe("on the sync page", () => {
  test("all stores is sent as null only with tenant-wide access", async () => {
    explain.mockResolvedValue(ok(opsAnswerBody({ templateId: "OPS-01", diagnosis: undefined })));
    mount(SYNC_ALL);
    await ask(t("aiManagerOps.chip.OPS01"));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(1));
    expect(explain.mock.calls[0][0]).toMatchObject({ templateId: "OPS-01", storeId: null });
  });

  test("a store-scoped caller must pick one store: nothing is sent", async () => {
    ctx = role("tenant_admin", "specific");
    mount(SYNC_ALL);
    await ask(t("aiManagerOps.chip.OPS02"));
    expect(await screen.findByText(t("aiManagerOps.error.oneStore"))).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();
  });

  test("a malformed filter is never sent", async () => {
    mount({ kind: "sync", storeId: "bad", valid: false });
    await ask(t("aiManagerOps.chip.OPS05"));
    expect(await screen.findByText(t("aiManagerOps.error.filter"))).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();
  });

  test("a 404 discloses nothing; a 425 offers a retry with a new key", async () => {
    explain.mockResolvedValueOnce({ status: 404, error: { error: { code: "not_found" } } });
    mount({ kind: "sync", storeId: STORE_A, valid: true });
    await ask(t("aiManagerOps.chip.OPS01"));
    expect(await screen.findByText(t("aiManagerOps.denied"))).toBeTruthy();
    explain.mockResolvedValueOnce({ status: 425 });
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.ask") }));
    expect(await screen.findByText(t("aiManagerOps.error.generic"))).toBeTruthy();
    explain.mockResolvedValueOnce(
      ok(opsAnswerBody({ templateId: "OPS-01", diagnosis: undefined })),
    );
    fireEvent.click(screen.getByRole("button", { name: t("aiManagerOps.retry") }));
    await waitFor(() => expect(explain).toHaveBeenCalledTimes(3));
    expect(explain.mock.calls[2][1]).not.toBe(explain.mock.calls[1][1]);
  });
});

describe("RT-1852: scope and tenant", () => {
  test("no membership in the context: all stores is never sent", async () => {
    ctx = { ...role("owner"), memberships: [] };
    mount(SYNC_ALL);
    await ask(t("aiManagerOps.chip.OPS02"));
    expect(await screen.findByText(t("aiManagerOps.error.oneStore"))).toBeTruthy();
    expect(explain).not.toHaveBeenCalled();
  });

  test("another tab moved the session while the answer was on its way: the answer is not shown", async () => {
    explain.mockImplementation(async () => {
      sessionTenant = "0190f000-0000-7000-8000-0000000000ff";
      return ok(opsAnswerBody({ templateId: "OPS-01", diagnosis: undefined }));
    });
    mount(SYNC_ALL);
    await ask(t("aiManagerOps.chip.OPS01"));
    expect(await screen.findByText(t("aiManagerOps.error.generic"))).toBeTruthy();
    expect(explain).toHaveBeenCalledTimes(1);
  });
});
