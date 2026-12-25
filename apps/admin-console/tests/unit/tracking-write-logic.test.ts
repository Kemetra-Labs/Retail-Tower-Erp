import {
  buildExpiryCommand,
  buildHoldCommand,
  buildRecallCommand,
  buildReleaseCommand,
  classifyWrite,
  keyFor,
  refusalHint,
  validateExpiry,
  validateReason,
  validateRecall,
  validateRelease,
} from "@/tracking/writeLogic";
import { describe, expect, test } from "vitest";

/**
 * RT-455 (owner approval, comment 15245): the four governed commands. The fixed
 * reason list, «أخرى» needs a trimmed note, the contract's lengths and counts,
 * no future effective time, the held Idempotency-Key, and an outcome that is a
 * success only on a 200 / 201 with a body (the 404 every command answers until
 * RT-453 is a refusal).
 */
const ID = "0190f000-0000-7000-8000-0000000007b1";
const ID2 = "0190f000-0000-7000-8000-0000000007b2";
const PRODUCT = "0190f000-0000-7000-8000-0000000007c1";

describe("reason and note", () => {
  test("a reason from the list is required", () => {
    expect(validateReason({ reason: "", note: "" }).reason).toBe("tracking.write.error.reason");
    expect(validateReason({ reason: "supplier_notice", note: "" })).toEqual({});
  });

  test("«أخرى» needs a note that is not blank once trimmed", () => {
    expect(validateReason({ reason: "other", note: "   " }).note).toBe(
      "tracking.write.error.noteRequired",
    );
    expect(validateReason({ reason: "other", note: "  label torn " })).toEqual({});
  });

  test("a note longer than 500 characters is refused before sending", () => {
    expect(validateReason({ reason: "label_misprint", note: "x".repeat(501) }).note).toBe(
      "tracking.write.error.noteLength",
    );
    expect(validateRelease("x".repeat(501)).note).toBe("tracking.write.error.noteLength");
    expect(validateRelease("")).toEqual({});
  });
});

describe("commands", () => {
  test("hold: identity and reason; a blank note is not sent; a note is trimmed", () => {
    expect(buildHoldCommand(ID, { reason: "label_misprint", note: "  " })).toEqual({
      trackingIdentityId: ID,
      reasonCode: "label_misprint",
    });
    expect(buildHoldCommand(ID, { reason: "other", note: " torn " }).note).toBe("torn");
  });

  test("release: an empty body without a note", () => {
    expect(buildReleaseCommand("")).toEqual({});
    expect(buildReleaseCommand(" ok ")).toEqual({ note: "ok" });
  });

  const recall = {
    productId: PRODUCT,
    identityIds: [ID, ID2, ID],
    reason: "authority_notice" as const,
    reference: " EDA-1 ",
    effectiveAt: "",
    note: "",
  };

  test("recall: distinct identities, trimmed reference, no effectiveAt when empty", () => {
    expect(validateRecall(recall)).toEqual({});
    expect(buildRecallCommand(recall)).toEqual({
      tenantProductRef: PRODUCT,
      trackingIdentityIds: [ID, ID2],
      reasonCode: "authority_notice",
      reference: "EDA-1",
    });
  });

  test("recall: 1 to 100 identities, a reference, and no future effective time", () => {
    const now = new Date("2026-11-03T12:00:00");
    expect(validateRecall({ ...recall, identityIds: [] }, now).identities).toBe(
      "tracking.write.error.identities",
    );
    const many = Array.from({ length: 101 }, (_, i) => `id-${i}`);
    expect(validateRecall({ ...recall, identityIds: many }, now).identities).toBe(
      "tracking.write.error.tooMany",
    );
    expect(validateRecall({ ...recall, reference: " " }, now).reference).toBe(
      "tracking.write.error.reference",
    );
    expect(validateRecall({ ...recall, reference: "x".repeat(201) }, now).reference).toBe(
      "tracking.write.error.reference",
    );
    expect(validateRecall({ ...recall, effectiveAt: "2026-11-04T09:00" }, now).effectiveAt).toBe(
      "tracking.write.error.effectiveAt",
    );
    expect(validateRecall({ ...recall, effectiveAt: "2026-11-01T09:00" }, now)).toEqual({});
    // The local time as this machine parses it, so the assertion holds in any zone.
    expect(buildRecallCommand({ ...recall, effectiveAt: "2026-11-01T09:00" }).effectiveAt).toBe(
      new Date("2026-11-01T09:00").toISOString(),
    );
  });

  test("expiry: a date, or null only when clearing is chosen explicitly", () => {
    const draft = {
      date: "2027-03-28",
      clear: false,
      reason: "label_misprint" as const,
      note: "",
    };
    expect(validateExpiry(draft)).toEqual({});
    expect(buildExpiryCommand(draft)).toEqual({
      expiryDate: "2027-03-28",
      reasonCode: "label_misprint",
    });
    // An empty field is not a request to clear (pr-review finding 2).
    expect(validateExpiry({ ...draft, date: "" }).date).toBe("tracking.write.error.dateRequired");
    expect(validateExpiry({ ...draft, date: "", clear: true })).toEqual({});
    expect(buildExpiryCommand({ ...draft, clear: true }).expiryDate).toBeNull();
    expect(validateExpiry({ ...draft, date: "28/03/2027" }).date).toBe("tracking.write.error.date");
    // A real calendar day, not only the YYYY-MM-DD shape.
    expect(validateExpiry({ ...draft, date: "2027-02-30" }).date).toBe("tracking.write.error.date");
    expect(validateExpiry({ ...draft, date: "2027-13-01" }).date).toBe("tracking.write.error.date");
    expect(validateExpiry({ ...draft, date: "2028-02-29" })).toEqual({});
  });
});

describe("idempotency and outcome", () => {
  test("the key is held while the command is unchanged, and new for another", () => {
    const first = keyFor(null, { a: 1 });
    expect(keyFor(first, { a: 1 })).toBe(first);
    const other = keyFor(first, { a: 2 });
    expect(other.key).not.toBe(first.key);
    expect(first.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("success only on 200 / 201 with a body", () => {
    expect(classifyWrite({ status: 201, data: { hold: {} } })).toEqual({ kind: "recorded" });
    expect(classifyWrite({ status: 200, data: { hold: {} } })).toEqual({ kind: "recorded" });
    expect(classifyWrite({ status: 409 }).kind).toBe("rejected");
    // The first try is still running: unknown, never «nothing was recorded».
    expect(classifyWrite({ status: 425, error: { error: "idempotency_in_progress" } })).toEqual({
      kind: "failed",
    });
  });

  test("an answer that does not say if it was recorded is unknown, with its request id", () => {
    const error = { error: { code: "internal_error", message: "x", request_id: "req-5" } };
    for (const status of [500, 502, 503, 504]) {
      expect(classifyWrite({ status, error })).toEqual({ kind: "failed", requestId: "req-5" });
    }
    // A gateway page has no envelope; a lost body on a success was recorded or not, nobody knows.
    expect(classifyWrite({ status: 502, error: "<html>" })).toEqual({ kind: "failed" });
    expect(classifyWrite({ status: 408 })).toEqual({ kind: "failed" });
    expect(classifyWrite({ status: 201 })).toEqual({ kind: "failed" });
  });

  test("the 404 until RT-453 is a refusal that keeps the server's words and has a console line", () => {
    const outcome = classifyWrite({
      status: 404,
      error: { error: { code: "not_found", message: "Not found", request_id: "req-1" } },
    });
    expect(outcome).toEqual({
      kind: "rejected",
      status: 404,
      code: "not_found",
      message: "Not found",
      requestId: "req-1",
      retryAfter: undefined,
    });
    expect(refusalHint(outcome)).toBe("tracking.write.hint.notFound");
  });

  test("known 409 codes, 403, and no hint otherwise", () => {
    const conflict = (code: string) => classifyWrite({ status: 409, error: { error: { code } } });
    expect(refusalHint(conflict("hold_already_active"))).toBe("tracking.write.hint.holdActive");
    expect(refusalHint(conflict("expiry_unchanged"))).toBe("tracking.write.hint.expiryUnchanged");
    expect(refusalHint(classifyWrite({ status: 403 }))).toBe("tracking.write.hint.forbidden");
    expect(refusalHint(classifyWrite({ status: 429 }))).toBe("inventory.error.rateLimited");
    expect(refusalHint(classifyWrite({ status: 400 }))).toBeUndefined();
    expect(refusalHint({ kind: "failed" })).toBeUndefined();
  });

  test("the ERPNext date refusal is explained only when its date came with it", () => {
    const refused = (details?: unknown) =>
      classifyWrite({ status: 409, error: { error: { code: "expiry_later_than_erp", details } } });
    const withDate = refused({ erpnextExpiryDate: "2027-06-30" });
    expect(withDate).toMatchObject({ erpnextExpiryDate: "2027-06-30" });
    expect(refusalHint(withDate)).toBe("tracking.write.hint.expiryLaterThanErp");
    expect(refusalHint(refused())).toBeUndefined();
  });

  test("a 403 is about the role only with the generic code", () => {
    const refused = (code: string) => classifyWrite({ status: 403, error: { error: { code } } });
    expect(refusalHint(refused("forbidden"))).toBe("tracking.write.hint.forbidden");
    expect(refusalHint(refused("origin_rejected"))).toBeUndefined();
  });
});
