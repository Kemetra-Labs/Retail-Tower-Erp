import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { ShellProvider } from "@/next/frame/context";
import { orgWriteCopyFor } from "@/next/org/writeCopy";
import OrgPage from "@/next/pages/OrgPage";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Outlet, RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1792 (O3) Organization > Shift variance policy: change the tenant default in VNext. The request
 * is the classic one (`consolePublishTenantCashVariancePolicy`, the same body, an Idempotency-Key);
 * the key rules are classic (reused on 425 and 5xx, a new one once on a 400 key fault, dropped after
 * a save or a refusal) plus D10-A (a 429 keeps the key, held per tenant outside the sheet). A 409
 * stale keeps the draft, re-reads, shows the current default and sends against the newer revision.
 */
const ACTOR = "0190f000-0000-7000-8000-0000000007b1";
const REQUEST_ID = "0190f000-0000-7000-8000-0000000007e1";
const c = orgWriteCopyFor("en");

let role = "owner";
let allowed = ["/settings", "/audit", "/stores"];
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: {
      user: { id: "me", is_platform_admin: false },
      active_tenant: { id: "t1", name: "Nile Demo Retail" },
      active_store: null,
      active_role_code: role,
    },
  }),
}));
vi.mock("@/lib/useRateLimit", () => ({ useRateLimit: () => ({ active: false }) }));
vi.mock("@/lib/usePeopleNames", () => ({ usePeopleNames: () => new Map([[ACTOR, "Salma"]]) }));

const api = vi.hoisted(() => ({
  read: vi.fn(),
  revisions: vi.fn(),
  publish: vi.fn(),
}));
vi.mock("@/lib/cash-variance-policy-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/cash-variance-policy-queries")>()),
  consoleGetTenantCashVariancePolicy: api.read,
  consoleListTenantCashVariancePolicyRevisions: api.revisions,
  consolePublishTenantCashVariancePolicy: api.publish,
}));

function adapter(): VNextAdapter {
  return {
    userId: "me",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "Owner",
    tenantName: "Nile Demo Retail",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(allowed),
    destinations: [],
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (x) => x,
    salesAsk: null,
  };
}

function mount(path = "/next/org/cash-policy") {
  const client = createQueryClient();
  const router = createMemoryRouter(
    [
      {
        element: <Outlet />,
        children: [
          { path: "/next/org/:view?/:item?", element: <OrgPage /> },
          { path: "*", element: <p>elsewhere</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <ShellProvider value={{ adapter: adapter(), workspaces: [], pickScope: async () => true }}>
        <OverlayRootProvider value={document.body}>
          <RouterProvider router={router} />
        </OverlayRootProvider>
      </ShellProvider>
    </QueryClientProvider>,
  );
  return { client, router };
}

const ok = (data: unknown) => ({ status: 200, data, error: undefined });
const value = (amount: string) => ({ mode: "limit", limitAmount: amount, currencyCode: "EGP" });
const policy = (revisionId: string, amount: string) => ({
  tenantDefault: { policyValue: value(amount), policySource: "tenant" },
  latestRevisionId: revisionId,
  latestRevision: {
    revisionId,
    policyValue: value(amount),
    reason: `Set to ${amount}`,
    effectiveFrom: "2026-12-01T08:00:00Z",
    createdByUserId: ACTOR,
  },
});
const answer = (status: number, code?: string, data?: unknown) => ({
  status,
  data,
  error: code ? { error: { code, request_id: REQUEST_ID } } : undefined,
  headers: new Headers(),
});

beforeEach(() => {
  setLocale("en");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  role = "owner";
  allowed = ["/settings", "/audit", "/stores"];
  for (const fn of Object.values(api)) fn.mockReset();
  api.read.mockResolvedValue(ok(policy("r2", "250.00")));
  api.revisions.mockResolvedValue(ok({ items: [], nextCursor: null }));
});
afterEach(() => cleanup());

/** Opens the sheet, sets a 300 limit with a reason, and reviews it. */
async function fillAndReview(amount = "300", reason = "Busy season") {
  await screen.findAllByText(/Set to /);
  fireEvent.click(screen.getByRole("button", { name: "Change the default" }));
  const sheet = await screen.findByRole("dialog");
  fireEvent.change(within(sheet).getByLabelText("Variance limit"), { target: { value: amount } });
  fireEvent.change(within(sheet).getByLabelText("Reason"), { target: { value: reason } });
  fireEvent.click(within(sheet).getByRole("button", { name: c.review }));
  return sheet;
}

async function apply() {
  const confirm = await screen.findByRole("alertdialog");
  fireEvent.click(within(confirm).getByRole("button", { name: "Apply now" }));
  return confirm;
}

const keyOf = (call: number) => api.publish.mock.calls[call][2] as string;

describe("Organization: change the shift variance default (O3)", () => {
  test("only the roles that may configure the policy get the opener", async () => {
    role = "tenant_admin";
    mount();
    expect(await screen.findByRole("button", { name: "Change the default" })).toBeTruthy();
    cleanup();

    role = "store_manager";
    mount();
    await screen.findByText("Set to 250.00");
    expect(screen.queryByRole("button", { name: "Change the default" })).toBeNull();
  });

  test("the confirm names the organization and the change; one click sends the classic body once", async () => {
    api.publish.mockResolvedValue(answer(201, undefined, policy("r3", "300.00")));
    const { client } = mount();
    // A cached store read: a tenant publish can change every store's resolved policy (AC j).
    client.setQueryData(["cash-policy", "store", "s1"], { kind: "ok", data: {} });
    await fillAndReview();
    const confirm = await screen.findByRole("alertdialog");
    expect(within(confirm).getByText(c.publishBody("Nile Demo Retail"))).toBeTruthy();
    expect(within(confirm).getByText(c.publishUndo)).toBeTruthy();
    const apply = within(confirm).getByRole("button", { name: "Apply now" });
    fireEvent.click(apply);
    fireEvent.click(apply);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.publish).toHaveBeenCalledTimes(1);
    expect(api.publish).toHaveBeenCalledWith(
      "t1",
      {
        expectedRevisionId: "r2",
        policyValue: { mode: "limit", limitAmount: "300", currencyCode: "EGP" },
        reason: "Busy season",
      },
      expect.any(String),
    );
    // The 201 read replaces the cached read (no second GET); the history is read again.
    expect(await screen.findByText("Set to 300.00")).toBeTruthy();
    expect(api.read).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.revisions).toHaveBeenCalledTimes(2));
    expect(client.getQueryState(["cash-policy", "store", "s1"])?.isInvalidated).toBe(true);
  });

  test("the classic checks run before anything is asked or sent", async () => {
    mount();
    const sheet = await fillAndReview("12.345", " ");
    expect(within(sheet).getByText(/Enter a reason for the change/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.publish).not.toHaveBeenCalled();
  });

  test("a 5xx, a 425 and a 429 keep the key; the next Send replays with it", async () => {
    api.publish
      .mockResolvedValueOnce(answer(503, "unavailable"))
      .mockResolvedValueOnce(answer(425))
      .mockResolvedValueOnce(answer(429, "rate_limited"))
      .mockResolvedValueOnce(answer(201, undefined, policy("r3", "300.00")));
    mount();
    const sheet = await fillAndReview();
    await apply();
    expect(await within(sheet).findByText(c.unknown, { exact: false })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: c.review }));
    await apply();
    expect(await within(sheet).findByText(/still being processed/)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: c.review }));
    await apply();
    expect(await within(sheet).findByText(c.publishRateLimited, { exact: false })).toBeTruthy();
    expect(within(sheet).getByText(REQUEST_ID)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: c.review }));
    await apply();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.publish).toHaveBeenCalledTimes(4);
    expect(new Set([0, 1, 2, 3].map(keyOf)).size).toBe(1);
  });

  test("a 400 key fault is retried once, silently, with a new key", async () => {
    api.publish
      .mockResolvedValueOnce(answer(400, "idempotency_key_malformed"))
      .mockResolvedValueOnce(answer(201, undefined, policy("r3", "300.00")));
    mount();
    await fillAndReview();
    await apply();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.publish).toHaveBeenCalledTimes(2);
    expect(keyOf(0)).not.toBe(keyOf(1));
  });

  test("a 409 stale keeps the draft, shows the default now, and sends against the newer revision", async () => {
    api.publish
      .mockResolvedValueOnce(answer(409, "cash_variance_policy_changed_concurrently"))
      .mockResolvedValueOnce(answer(201, undefined, policy("r4", "300.00")));
    mount();
    const sheet = await fillAndReview();
    api.read.mockResolvedValue(ok(policy("r3", "100.00")));
    await apply();
    expect(await within(sheet).findByText(c.conflict, { exact: false })).toBeTruthy();
    expect(within(sheet).getByText(REQUEST_ID)).toBeTruthy();
    await within(sheet).findByText(c.nowCurrent, { exact: false });
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(2));
    expect((within(sheet).getByLabelText("Variance limit") as HTMLInputElement).value).toBe("300");
    await waitFor(() =>
      expect(within(sheet).getByRole("button", { name: c.review }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(within(sheet).getByRole("button", { name: c.review }));
    await apply();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.publish.mock.calls[1][1]).toMatchObject({ expectedRevisionId: "r3" });
    expect(keyOf(0)).not.toBe(keyOf(1));
  });

  test.each([
    [422, "policy_currency_unsupported", /Only EGP is available/],
    [403, "owner_approval_required", /owner/i],
    [403, "origin_rejected", /./],
  ])("a %i %s shows the catalog message and drops the key", async (status, code, words) => {
    api.publish
      .mockResolvedValueOnce(answer(status, code))
      .mockResolvedValueOnce(answer(201, undefined, policy("r3", "300.00")));
    mount();
    const sheet = await fillAndReview();
    await apply();
    const line = await within(sheet).findByRole("alert");
    expect(line.textContent).toMatch(words);
    expect(within(line).getByText(REQUEST_ID)).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: c.review }));
    await apply();
    await waitFor(() => expect(api.publish).toHaveBeenCalledTimes(2));
    expect(keyOf(0)).not.toBe(keyOf(1));
  });

  test("the key outlives the sheet: reopening after an unclear answer resends the same key", async () => {
    api.publish
      .mockResolvedValueOnce(answer(502, "bad_gateway"))
      .mockResolvedValueOnce(answer(201, undefined, policy("r3", "300.00")));
    mount();
    const sheet = await fillAndReview();
    await apply();
    await within(sheet).findByText(c.unknown, { exact: false });
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await fillAndReview();
    await apply();
    await waitFor(() => expect(api.publish).toHaveBeenCalledTimes(2));
    expect(keyOf(0)).toBe(keyOf(1));
  });

  test("no answer at all (offline) keeps the key; the next Send replays it", async () => {
    api.publish
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(answer(201, undefined, policy("r3", "300.00")));
    mount();
    const sheet = await fillAndReview();
    await apply();
    await within(sheet).findByText(c.unknown, { exact: false });
    fireEvent.click(within(sheet).getByRole("button", { name: c.review }));
    await apply();
    await waitFor(() => expect(api.publish).toHaveBeenCalledTimes(2));
    expect(keyOf(0)).toBe(keyOf(1));
  });

  test("after a stale answer, a failed re-read blocks Send until the value is read", async () => {
    api.publish.mockResolvedValueOnce(answer(409, "cash_variance_policy_changed_concurrently"));
    mount();
    const sheet = await fillAndReview();
    api.read.mockResolvedValue({ status: 500, data: undefined, error: undefined });
    await apply();
    expect(await within(sheet).findByText(c.rereadFailed)).toBeTruthy();
    expect(within(sheet).queryByText(c.nowCurrent, { exact: false })).toBeNull();
    expect(within(sheet).getByRole("button", { name: c.review }).hasAttribute("disabled")).toBe(
      true,
    );
    api.read.mockResolvedValue(ok(policy("r3", "100.00")));
    fireEvent.click(within(sheet).getByRole("button", { name: c.retry }));
    await within(sheet).findByText(c.nowCurrent, { exact: false });
    expect(api.publish).toHaveBeenCalledTimes(1);
  });
});
