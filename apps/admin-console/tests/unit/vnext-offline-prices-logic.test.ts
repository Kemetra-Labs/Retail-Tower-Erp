import {
  EMPTY_DRAFT,
  answerOf,
  edit,
  isDirty,
  mergeValue,
  needsReread,
  reasonProblem,
} from "@/next/offline-prices/logic";
import { describe, expect, test } from "vitest";

/**
 * RTV-20 B6: the offline price rules without React: an untouched field keeps its stored seconds,
 * the bounds and the two cross-field rules, the reason's length in code points, and what each
 * publish answer means.
 */
const BASE = {
  offlineMode: "allow_cached" as const,
  maxStalenessSeconds: 86_400,
  warnAfterSeconds: 5401,
  onlineWindowSeconds: 360,
  pollIntervalSeconds: 300,
};

describe("the value to send", () => {
  test("untouched fields keep their exact stored seconds", () => {
    const draft = edit(EMPTY_DRAFT, BASE, "maxStalenessSeconds", "48");
    expect(mergeValue(BASE, draft).value).toEqual({ ...BASE, maxStalenessSeconds: 172_800 });
  });

  test("a field put back to what it showed is untouched again", () => {
    const changed = edit(EMPTY_DRAFT, BASE, "maxStalenessSeconds", "2");
    expect(isDirty(changed)).toBe(true);
    const back = edit(changed, BASE, "maxStalenessSeconds", "24");
    expect(isDirty(back)).toBe(false);
    expect(isDirty(edit(EMPTY_DRAFT, BASE, "offlineMode", "allow_cached"))).toBe(false);
  });

  test("Arabic digits and the Arabic decimal mark are read as typed", () => {
    const draft = edit(EMPTY_DRAFT, BASE, "maxStalenessSeconds", "١٫٥");
    expect(mergeValue(BASE, draft).value.maxStalenessSeconds).toBe(5400);
  });

  test.each([
    ["maxStalenessSeconds", "73"],
    ["maxStalenessSeconds", "0"],
    ["maxStalenessSeconds", "-1"],
    ["onlineWindowSeconds", "1"],
    ["pollIntervalSeconds", "61"],
    ["warnAfterSeconds", ""],
  ] as const)("%s = %j is out of range", (key, text) => {
    expect(mergeValue(BASE, edit(EMPTY_DRAFT, BASE, key, text)).fields[key]).toBe("range");
  });

  test("the warning may not come after stale, and the window covers the check interval", () => {
    const stale = edit(EMPTY_DRAFT, BASE, "maxStalenessSeconds", "1");
    expect(mergeValue(BASE, stale).fields.warnAfterSeconds).toBe("warnAfterStale");
    const poll = edit(EMPTY_DRAFT, BASE, "pollIntervalSeconds", "6");
    expect(mergeValue(BASE, poll).fields.onlineWindowSeconds).toBe("windowUnderPoll");
  });

  test("the reason counts code points, after trimming", () => {
    expect(reasonProblem("   ")).toBe("empty");
    expect(reasonProblem("😀".repeat(200))).toBeUndefined();
    expect(reasonProblem("x".repeat(201))).toBe("long");
  });
});

describe("what a publish answer means", () => {
  const body = (code: string, details?: unknown) => ({
    error: { code, request_id: "r-1", details },
  });

  test.each([
    [201, undefined, "saved"],
    [400, body("validation_error"), "invalid"],
    [401, body("unauthorized"), "session"],
    [403, body("origin_rejected"), "forbidden"],
    [404, body("not_found"), "unavailable"],
    [409, body("pricing_offline_settings_changed_concurrently"), "stale"],
    [409, body("idempotency_key_conflict"), "unknown"],
    [422, body("override_looser_than_tenant"), "looser"],
    [422, body("override_not_active"), "notActive"],
    [422, body("something_else"), "invalid"],
    // The 425 body's `error` is a string, not the envelope.
    [425, { error: "idempotency_in_progress", retryAfterSec: 2 }, "unknown"],
    [429, body("rate_limited"), "limited"],
    [500, body("internal_error"), "unknown"],
    [502, "<html>", "unknown"],
  ])("%i", (status, error, kind) => {
    expect(answerOf(status, error).kind).toBe(kind);
  });

  test("the stores with a looser setting are kept, and the value is read again", () => {
    const answer = answerOf(
      422,
      body("store_overrides_looser_than_tenant", { storeIds: ["s-1", 2, "s-3"] }),
    );
    expect(answer).toMatchObject({ kind: "looserStores", storeIds: ["s-1", "s-3"] });
    expect(needsReread(answer)).toBe(true);
    expect(needsReread({ kind: "limited" })).toBe(false);
  });
});
