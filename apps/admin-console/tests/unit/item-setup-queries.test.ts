import { beforeEach, expect, test, vi } from "vitest";

const send = vi.fn();
vi.mock("@/generated/client", () => ({
  apiClient: Object.fromEntries(
    ["GET", "PUT", "POST"].map((m) => [m, (...a: unknown[]) => send(m, ...a)]),
  ),
}));

import {
  consoleAskItemSetupAgain,
  consoleChooseItemSetupUnit,
  consoleGetItemSetup,
  consoleListItemSetupProducts,
  consoleSetItemSetupMode,
  platformApproveItemCreation,
} from "@/lib/item-setup-queries";

/** RTV-147 wrappers: one generated-client call each, on Backend-Core's contract path, no retry. */
const T = "0190f000-0000-7000-8000-0000000000a1";
const P = "0190f000-0000-7000-8000-0000000000c1";
const BASE = "/api/v1/tenants/{tenant_id}/item-setup";
const path = { tenant_id: T };

function answer(status: number, data?: unknown, headers: Record<string, string> = {}) {
  send.mockResolvedValue({
    data,
    error: status >= 400 ? { error: { code: "x", message: "x" } } : undefined,
    response: new Response(null, { status, headers }),
  });
}
beforeEach(() => send.mockReset());

test("the reads", async () => {
  answer(200, { mode: "off" });
  await expect(consoleGetItemSetup(T)).resolves.toMatchObject({ data: { mode: "off" } });
  expect(send).toHaveBeenLastCalledWith("GET", BASE, { params: { path } });
  const query = { status: "needs_decision", reason: "unit_unknown", cursor: "opaque" } as const;
  await consoleListItemSetupProducts(T, query);
  expect(send).toHaveBeenLastCalledWith("GET", `${BASE}/products`, { params: { path, query } });
});

test("the writes each send their one body", async () => {
  answer(200, {});
  await consoleSetItemSetupMode(T, "check");
  expect(send).toHaveBeenLastCalledWith("PUT", `${BASE}/mode`, {
    params: { path },
    body: { mode: "check" },
  });
  await platformApproveItemCreation(T);
  expect(send).toHaveBeenLastCalledWith(
    "PUT",
    "/api/v1/platform/tenants/{tenant_id}/item-setup/creation-approval",
    { params: { path }, body: { approved: true } },
  );
  answer(204);
  await expect(consoleAskItemSetupAgain(T, [P])).resolves.toMatchObject({ data: true });
  expect(send).toHaveBeenLastCalledWith("POST", `${BASE}/products/ask-again`, {
    params: { path },
    body: { productIds: [P] },
  });
  await expect(consoleChooseItemSetupUnit(T, [P], "قطعة")).resolves.toMatchObject({ data: true });
  expect(send).toHaveBeenLastCalledWith("PUT", `${BASE}/products/unit`, {
    params: { path },
    body: { productIds: [P], unit: "قطعة" },
  });
  expect(send).toHaveBeenCalledTimes(4);
});

test("a refusal carries no data, and a 429 its wait; neither is retried", async () => {
  answer(429, undefined, { "Retry-After": "7" });
  const result = await consoleAskItemSetupAgain(T, [P]);
  expect(result).toMatchObject({ status: 429, retryAfter: 7 });
  expect(result.data).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(1);
});
