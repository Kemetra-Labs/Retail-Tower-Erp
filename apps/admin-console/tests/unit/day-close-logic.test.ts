import { describe, expect, test } from "vitest";
import {
  type CheckId,
  type DayCloseInput,
  dayCloseChecks,
  dayVerdict,
} from "../../src/lib/dayCloseLogic";

/**
 * RTV-156: each check done, not done and not known; one unknown line stops the clean result; a
 * running day is never clean; the store's own zone decides when the day ended.
 */
const DAY = "2026-10-22";
const AFTER = "2026-10-22T22:00:00Z"; // 01:00 on the 23rd in Cairo (UTC+3).
const BEFORE = "2026-10-22T20:00:00Z"; // 23:00 on the 22nd in Cairo.

const till = (over: Record<string, unknown> = {}, queue: Record<string, unknown> = {}) =>
  ({
    deviceId: "d1",
    label: "Till 1",
    trustState: "active",
    heartbeatAt: AFTER,
    saleQueue: {
      pending: 0,
      deadLetter: 0,
      heldPreviousPairing: 0,
      oldestPendingAt: null,
      ...queue,
    },
    ...over,
  }) as never;

const kpis = (posting: Record<string, number> = {}, repair = 0) =>
  ({
    erpPosting: { posted: 3, pending: 0, failed: 0, unknown: 0, beforeBooksStart: 0, ...posting },
    syncStatus: { captured: 0, synced: 3, failedRetryable: 0, failedNeedsRepair: repair },
  }) as never;

const currency = (over: Record<string, unknown> = {}) => ({
  currencyCode: "EGP",
  countedCloses: 2,
  closesWithDifference: 0,
  closesAtOrOverLimit: 0,
  ...over,
});

const store = (over: Record<string, unknown> = {}, row: Record<string, unknown> = {}) =>
  ({
    storeRef: "s1",
    currencies: [currency(row)],
    uncountedForcedCloses: 0,
    openShifts: 0,
    silentTills: 0,
    ...over,
  }) as never;

const ok = <T>(data: T) => ({ state: "ok", data }) as const;
const closes = (...items: Record<string, unknown>[]) =>
  ok({
    items: items.map((c) => ({
      deviceId: "d1",
      voidCashReported: true,
      voidCashToCheck: false,
      ...c,
    })) as never,
    more: false,
  });

const input = (over: Partial<DayCloseInput> = {}): DayCloseInput => ({
  date: DAY,
  timeZone: "Africa/Cairo",
  ended: true,
  tills: ok({ devices: [till()], more: false }),
  sales: ok(kpis()),
  quarantine: ok(false),
  cash: ok(store()),
  nextCash: ok(store()),
  nextCloses: closes(),
  closes: closes({}, {}),
  ...over,
});

const line = (over: Partial<DayCloseInput>, id: CheckId) => {
  const found = dayCloseChecks(input(over)).find((c) => c.id === id);
  return { status: found?.status, reasons: found?.reasons.map((r) => r.key) };
};
const verdict = (over: Partial<DayCloseInput> = {}) => {
  const built = input(over);
  return dayVerdict(dayCloseChecks(built), built.ended);
};

const tills = (...devices: never[]) => ok({ devices, more: false });

describe("each check in its three states", () => {
  test("all done on an ended day is clean", () => {
    expect(dayCloseChecks(input()).map((c) => c.status)).toEqual(Array(5).fill("done"));
    expect(verdict()).toBe("clean");
  });

  test("tills: unsent from the day is not done; silent or never reported is not known", () => {
    const pending = till({}, { pending: 1, oldestPendingAt: BEFORE });
    expect(line({ tills: tills(pending) }, "tills")).toEqual({
      status: "open",
      reasons: ["pending"],
    });
    // The oldest time skips held sales, so a newer one still proves nothing.
    const later = till({}, { pending: 1, oldestPendingAt: AFTER });
    expect(line({ tills: tills(later) }, "tills")).toEqual({
      status: "unknown",
      reasons: ["pendingNewer"],
    });
    expect(line({ tills: tills(till({}, { deadLetter: 2 })) }, "tills").status).toBe("open");
    expect(line({ tills: tills(till({}, { heldPreviousPairing: 1 })) }, "tills").status).toBe(
      "open",
    );
    expect(line({ tills: tills(till({ heartbeatAt: BEFORE })) }, "tills")).toEqual({
      status: "unknown",
      reasons: ["silent"],
    });
    expect(line({ tills: tills(till({ saleQueue: null })) }, "tills").reasons).toEqual([
      "neverReported",
    ]);
    expect(line({ tills: tills() }, "tills").reasons).toEqual(["noTill"]);
    expect(line({ tills: ok({ devices: [till()], more: true }) }, "tills").status).toBe("unknown");
    expect(line({ tills: { state: "failed" } }, "tills").reasons).toEqual(["noRead"]);
  });

  test("the store's zone decides when the day ended", () => {
    // 21:30Z is after midnight in Cairo and still the 22nd in UTC.
    const beat = tills(till({ heartbeatAt: "2026-10-22T21:30:00Z" }));
    expect(line({ tills: beat }, "tills").status).toBe("done");
    expect(line({ tills: beat, timeZone: "UTC" }, "tills").status).toBe("unknown");
  });

  test("posting", () => {
    expect(line({ sales: ok(kpis({ failed: 1 })) }, "posting").status).toBe("open");
    expect(line({ sales: ok(kpis({ pending: 1 })) }, "posting").status).toBe("open");
    expect(line({ sales: ok(kpis({ unknown: 1 })) }, "posting").status).toBe("unknown");
    expect(line({ sales: ok(null) }, "posting").status).toBe("unknown");
  });

  test("refused and repair", () => {
    expect(line({ sales: ok(kpis({}, 1)) }, "refused").reasons).toEqual(["needsRepair"]);
    expect(line({ quarantine: ok(true) }, "refused").reasons).toEqual(["quarantined"]);
    expect(line({ quarantine: { state: "failed" } }, "refused").status).toBe("unknown");
    expect(line({ sales: { state: "failed" } }, "refused").status).toBe("unknown");
  });

  test("shifts", () => {
    expect(line({ cash: ok(store({ openShifts: 1 })) }, "shifts").status).toBe("open");
    expect(line({ cash: ok(store({ uncountedForcedCloses: 1 })) }, "shifts").status).toBe("open");
    expect(line({ cash: ok(store({ silentTills: 1 })) }, "shifts").status).toBe("unknown");
    // Cash-up off: nothing received is not "every shift counted".
    expect(line({ cash: ok(store({ currencies: [] })) }, "shifts").reasons).toEqual(["noCount"]);
    expect(line({ cash: ok(null) }, "shifts").status).toBe("unknown");
  });

  test("cash differences", () => {
    expect(line({ cash: ok(store({}, { closesAtOrOverLimit: 1 })) }, "cash").status).toBe("open");
    const noLimit = { closesAtOrOverLimit: null, closesWithDifference: 1 };
    expect(line({ cash: ok(store({}, noLimit)) }, "cash").reasons).toEqual(["noLimit"]);
    expect(line({ cash: ok(store({ currencies: [] })) }, "cash").status).toBe("unknown");
    expect(line({ cash: ok(store({ openShifts: 1 })) }, "cash").status).toBe("unknown");
    expect(line({ cash: { state: "failed" } }, "cash").status).toBe("unknown");
  });
});

describe("what a single day's figures can miss", () => {
  const removed = (over: Record<string, unknown> = {}, queue: Record<string, unknown> = {}) =>
    till({ deviceId: "d2", trustState: "revoked", ...over }, queue);

  test("a removed till matters when it was heard from on or after the day", () => {
    const held = removed({ heartbeatAt: BEFORE }, { pending: 3 });
    expect(line({ tills: tills(till(), held) }, "tills")).toEqual({
      status: "open",
      reasons: ["pending", "revokedSilent"],
    });
    const gone = removed({ heartbeatAt: "2026-10-01T10:00:00Z" }, { pending: 3 });
    expect(line({ tills: tills(till(), gone) }, "tills").status).toBe("done");
    expect(line({ tills: tills(removed()) }, "tills").reasons).toEqual(["noTill"]);
    const quiet = tills(till(), removed({ heartbeatAt: BEFORE }));
    expect(line({ tills: quiet }, "cash").reasons).toContain("tillsUnheard");
  });

  test("each till in use needs its own counted close: shift count is set per till", () => {
    const two = tills(till(), till({ deviceId: "d2", label: "Till 2" }));
    expect(line({ tills: two }, "shifts").reasons).toEqual(["tillNotCounted"]);
    expect(line({ tills: two }, "cash").status).toBe("unknown");
    const both = closes({}, { deviceId: "d2" });
    expect(line({ tills: two, closes: both }, "shifts").status).toBe("done");
    expect(line({ tills: two, closes: both }, "cash").status).toBe("done");
    expect(line({ tills: { state: "failed" } }, "shifts").status).toBe("unknown");
    expect(line({ closes: { state: "failed" } }, "shifts").status).toBe("unknown");
  });

  test("a server that does not name the till cannot confirm two tills", () => {
    const two = tills(till(), till({ deviceId: "d2" }));
    const unnamed = closes({ deviceId: undefined });
    expect(line({ tills: two, closes: unnamed }, "shifts").reasons).toEqual(["tillsNotConfirmed"]);
    expect(line({ closes: unnamed }, "shifts").status).toBe("done");
  });

  test("a silent till leaves shifts and cash unknown", () => {
    const quiet = tills(till({ heartbeatAt: BEFORE }));
    expect(line({ tills: quiet }, "shifts").reasons).toEqual(["tillsUnheard"]);
    expect(line({ tills: quiet }, "cash").reasons).toEqual(["tillsUnheard"]);
  });

  test("a close made the next day may be this day's", () => {
    const forced = ok(store({ uncountedForcedCloses: 1 }));
    expect(line({ nextCash: forced }, "shifts").reasons).toEqual(["laterClose"]);
    const short = ok(store({}, { closesAtOrOverLimit: 1 }));
    expect(line({ nextCash: short }, "cash").reasons).toEqual(["laterShort"]);
    expect(line({ nextCash: { state: "failed" } }, "shifts").status).toBe("unknown");
  });

  test("void cash to check is not done; unreported void cash is not known", () => {
    expect(line({ closes: closes({ voidCashToCheck: true }) }, "cash")).toEqual({
      status: "open",
      reasons: ["voidCash"],
    });
    expect(line({ closes: closes({ voidCashReported: false }) }, "cash").reasons).toEqual([
      "voidCashUnknown",
    ]);
    expect(line({ closes: { state: "failed" } }, "cash").status).toBe("unknown");
  });
});

describe("closed after midnight, or a till not read", () => {
  test("a next-day close with void cash, or a difference with no limit, is a doubt", () => {
    const toCheck = closes({ voidCashToCheck: true });
    expect(line({ nextCloses: toCheck }, "cash").reasons).toEqual(["laterVoid"]);
    expect(line({ nextCloses: { state: "failed" } }, "cash").status).toBe("unknown");
    const unjudged = ok(store({}, { closesAtOrOverLimit: null, closesWithDifference: 1 }));
    expect(line({ nextCash: unjudged }, "cash").reasons).toEqual(["noLimit"]);
  });

  test("a till list with a further page proves nothing about the counts", () => {
    const paged = ok({ devices: [till()] as never, more: true });
    expect(line({ tills: paged }, "shifts").status).toBe("unknown");
    expect(line({ tills: paged }, "cash").status).toBe("unknown");
  });
});

describe("never clean while anything is unknown", () => {
  test("one unknown line stops the clean result", () => {
    expect(verdict({ quarantine: { state: "failed" } })).toBe("unknown");
  });

  test("a role that may not see system facts is told so, never done", () => {
    const hidden = { sales: { state: "hidden" }, quarantine: { state: "hidden" } } as const;
    expect(line(hidden, "posting")).toEqual({ status: "unknown", reasons: ["noRole"] });
    expect(line(hidden, "refused")).toEqual({ status: "unknown", reasons: ["noRole"] });
    expect(verdict(hidden)).toBe("unknown");
  });

  test("a running day has no done line", () => {
    const checks = dayCloseChecks(input({ ended: false }));
    expect(checks.map((c) => c.status)).toEqual(Array(5).fill("unknown"));
    expect(verdict({ ended: false })).toBe("unknown");
  });

  test("loading is not clean; something to fix is said at once", () => {
    expect(verdict({ cash: { state: "loading" } })).toBe("loading");
    expect(verdict({ cash: { state: "loading" }, quarantine: ok(true) })).toBe("open");
  });
});
