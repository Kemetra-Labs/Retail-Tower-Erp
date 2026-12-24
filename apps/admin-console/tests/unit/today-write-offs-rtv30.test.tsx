import { useWriteOffsFound } from "@/attention/todayPanels";
import type { OverviewSession } from "@/attention/useOverviewPanels";
import { setLocale } from "@/i18n/locale";
import { createQueryClient } from "@/lib/query";
import { Queue } from "@/next/today/Queue";
import { todayCopyFor } from "@/next/today/copy";
import { type Ctx, type Readings, SOURCES, buildQueue } from "@/next/today/queue";
import { writeOffReadings } from "@/next/today/writeOffs";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CAIRO, listOf, writeOff } from "./write-off-fixtures";

/** RTV-30: Today's two write-off rows. A count that could not be read is never zero. */
const list = vi.fn();
vi.mock("@/lib/write-off-queries", async (orig) => ({
  ...(await orig<typeof import("@/lib/write-off-queries")>()),
  listWriteOffRequests: (...a: unknown[]) => list(...a),
}));

const session = (role: string, activeStoreId: string | null = null) =>
  ({ tenantId: "t1", activeStoreId, role }) as unknown as OverviewSession;

async function read(role = "owner", store: string | null = null) {
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  const { result } = renderHook(() => useWriteOffsFound(session(role, store)), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  await waitFor(() => expect(result.current.status).not.toBe("loading"));
  return result.current;
}

const answer = (data: unknown) => list.mockResolvedValue({ status: 200, data });
const NOW = Date.parse("2026-12-24T10:00:00Z");
const ctx = (over: Partial<Ctx> = {}): Ctx => ({ role: "owner", access: "all", ...over });
const allOf = (readings: object) =>
  ({
    ...Object.fromEntries(SOURCES.map((d) => [d.id, { status: "hidden" }])),
    ...readings,
  }) as Readings;
const rowsOf = (readings: object, c: Ctx = ctx()) => {
  const model = buildQueue(c, allOf(readings));
  const all = [...model.tiers.flatMap((t) => t.rows), ...model.others];
  return all.filter((r) => r.def.id.startsWith("writeoffs"));
};

beforeEach(() => {
  setLocale("en");
  list.mockReset();
});

describe("the read", () => {
  test.each([
    [null, { state: "pending" }],
    [CAIRO, { state: "pending", storeId: CAIRO }],
  ])("asks for the waiting requests in scope (active %s)", async (store, query) => {
    answer(listOf([writeOff()], { waitingCount: 1 }));
    await read("owner", store);
    expect(list.mock.calls).toEqual([[query]]);
  });

  test.each(["waitingCount", "blockedCount", "ownExpiredCount", "oldestWaitingAt"])(
    "an answer without %s is a failure, not nothing waiting",
    async (field) => {
      answer(listOf([], { [field]: undefined }));
      expect((await read()).status).toBe("error");
    },
  );

  test("a role that cannot read stock makes no read", async () => {
    expect((await read("cashier")).status).toBe("hidden");
    expect(list).not.toHaveBeenCalled();
  });
});

describe("the rows", () => {
  test("the waiting count, its age, the blocked ones and my expired ones", async () => {
    answer(
      listOf([writeOff()], {
        waitingCount: 30,
        blockedCount: 2,
        ownExpiredCount: 1,
        oldestWaitingAt: "2026-12-20T10:00:00Z",
      }),
    );
    const [waiting, expired] = rowsOf(writeOffReadings(await read(), NOW));
    expect(waiting).toMatchObject({ n: 30, state: "row" });
    expect(waiting?.waiting).toEqual({ days: 4, blocked: 2 });
    expect(expired).toMatchObject({ n: 1 });
    const copy = todayCopyFor("en");
    expect(copy.waitingNote({ days: 4, blocked: 2 })).toEqual([
      "Oldest waiting 4 days.",
      "2 cannot be approved.",
    ]);
    // Nothing to add on the first day: no empty pill is drawn.
    expect(copy.waitingNote({ days: 0, blocked: 0 })).toEqual([]);
  });

  test("an expired request is placed in the chosen store", async () => {
    answer(listOf([], { waitingCount: 0, ownExpiredCount: 1 }));
    const chosen = writeOffReadings(await read("owner", CAIRO), NOW).writeoffsExpired;
    expect(chosen).toMatchObject({ storeIds: [CAIRO], partial: false });
    const all = writeOffReadings(await read(), NOW).writeoffsExpired;
    expect(all).toMatchObject({ storeIds: [], partial: true });
  });

  test.each([403, 404])("a %s hides both rows", async (status) => {
    list.mockResolvedValue({ status, error: {} });
    expect(rowsOf(writeOffReadings(await read(), NOW))).toEqual([]);
  });

  test("nothing waiting draws no row; a failed read draws an error for both", async () => {
    answer(listOf([], { waitingCount: 0 }));
    expect(rowsOf(writeOffReadings(await read(), NOW))).toEqual([]);
    list.mockResolvedValue({ status: 500, error: {} });
    expect(rowsOf(writeOffReadings(await read(), NOW)).map((r) => r.state)).toEqual([
      "error",
      "error",
    ]);
  });

  test("a person who cannot approve is not offered the fix", async () => {
    answer(listOf([writeOff()], { waitingCount: 1 }));
    const readings = writeOffReadings(await read(), NOW);
    const theirs = buildQueue(ctx({ canDecide: false }), allOf(readings));
    expect(theirs.tiers).toEqual([]);
    expect(theirs.others.map((r) => r.def.id)).toEqual(["writeoffs"]);
    expect(buildQueue(ctx({ canDecide: true }), allOf(readings)).others).toEqual([]);
  });
});

describe("the queue from the keyboard", () => {
  test("the arrows move between the rows and stop at both ends", async () => {
    answer(listOf([writeOff()], { waitingCount: 3, ownExpiredCount: 1 }));
    const model = buildQueue(ctx(), allOf(writeOffReadings(await read(), NOW)));
    render(
      <MemoryRouter>
        <Queue c={todayCopyFor("en")} model={model} selected={null} staleMinutes={null} />
      </MemoryRouter>,
    );
    const [first, last] = Array.from(document.querySelectorAll<HTMLElement>("a.t"));
    if (!first || !last) throw new Error("two rows expected");
    const press = (on: HTMLElement, key: string) => {
      on.focus();
      return fireEvent.keyDown(on, { key });
    };

    press(first, "ArrowDown");
    expect(document.activeElement).toBe(last);
    press(last, "ArrowDown");
    expect(document.activeElement).toBe(last);
    press(last, "ArrowUp");
    expect(document.activeElement).toBe(first);
    press(first, "ArrowUp");
    expect(document.activeElement).toBe(first);
    // An arrow is taken from the page; any other key is left alone.
    expect(press(first, "ArrowDown")).toBe(false);
    expect(press(first, "a")).toBe(true);
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });
});
