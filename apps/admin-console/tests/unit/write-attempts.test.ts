import { WriteAttempts, doubtReferences, withoutRefusal } from "@/lib/write-attempts";
import { describe, expect, test } from "vitest";

/** RTV-137: the key follows the details, and an unknown result is never forgotten by a refusal. */
const failed = { kind: "failed" as const, requestId: "req-1" };
const refused = { kind: "rejected" as const, code: "rate_limited" };

function setup() {
  let n = 0;
  const attempts = new WriteAttempts();
  const send = (fingerprint: string) =>
    attempts.next(fingerprint, () => ({ fingerprint, key: `key-${++n}` })).key;
  return { attempts, send };
}

describe("WriteAttempts", () => {
  test("the key is kept for the same details, new for others and after a recorded answer", () => {
    const { attempts, send } = setup();
    expect(send("a")).toBe("key-1");
    attempts.settle(refused);
    expect(send("a")).toBe("key-1");
    expect(send("b")).toBe("key-2");
    attempts.settle({ kind: "recorded" });
    expect(send("b")).toBe("key-3");
  });

  test("going back to the details in doubt reuses their key, also after another was refused", () => {
    const { attempts, send } = setup();
    send("a");
    attempts.settle(failed);
    expect(send("b")).toBe("key-2");
    expect(attempts.settle(refused)).toEqual({ ...refused, earlier: [{ requestId: "req-1" }] });
    expect(attempts.holds("a")).toBe(true);
    expect(attempts.holds("b")).toBe(false);
    expect(send("a")).toBe("key-1");
  });

  test("a refusal keeps the doubt until something is recorded", () => {
    const { attempts, send } = setup();
    send("a");
    attempts.settle(failed);
    send("a");
    expect(attempts.settle(refused)).toMatchObject({ earlier: [{ requestId: "req-1" }] });
    send("a");
    attempts.settle({ kind: "recorded" });
    send("a");
    expect(attempts.settle(refused)).toEqual(refused);
  });

  test("two attempts in doubt: both keep their key, and the answer names the other one", () => {
    const { attempts, send } = setup();
    send("a");
    attempts.settle(failed);
    send("b");
    expect(attempts.settle({ kind: "failed" as const, requestId: "req-2" })).toEqual({
      kind: "failed",
      requestId: "req-2",
      earlier: [{ requestId: "req-1" }],
    });
    expect([attempts.holds("a"), attempts.holds("b"), attempts.holds("c")]).toEqual([
      true,
      true,
      false,
    ]);
    expect(send("a")).toBe("key-1");
    expect(send("b")).toBe("key-2");
  });

  test("one recorded while another is in doubt: the answer still names the other, its key ends", () => {
    const { attempts, send } = setup();
    send("a");
    attempts.settle(failed);
    send("b");
    attempts.settle({ kind: "failed" as const });
    send("b");
    expect(attempts.settle({ kind: "recorded" as const })).toEqual({
      kind: "recorded",
      earlier: [{ requestId: "req-1" }],
    });
    expect(send("a")).toBe("key-3");
  });

  test("every reference in doubt is kept, also beside one that has none and after an edit", () => {
    const { attempts, send } = setup();
    send("a");
    attempts.settle(failed);
    send("b");
    attempts.settle({ kind: "failed" as const });
    send("c");
    const answer = attempts.settle(refused);
    expect(answer).toMatchObject({ earlier: [{ requestId: "req-1" }, {}] });
    expect(withoutRefusal(answer)).toMatchObject({
      kind: "failed",
      earlier: [{ requestId: "req-1" }],
    });
    expect(doubtReferences([{ requestId: "req-1" }, {}, { requestId: "req-3" }])).toBe(
      "req-1 · req-3",
    );
    expect(doubtReferences([{}])).toBeUndefined();
  });

  test("a resend with no answer at all keeps the reference of the try before it", () => {
    const { attempts, send } = setup();
    send("a");
    attempts.settle(failed);
    send("a");
    expect(attempts.settle({ kind: "failed" as const })).toEqual(failed);
  });

  test("a spent key is dropped, with the doubt when it was that attempt's", () => {
    const { attempts, send } = setup();
    const conflict = { kind: "rejected" as const, code: "idempotency_key_conflict" };
    send("a");
    attempts.settle(failed);
    send("b");
    expect(attempts.settle(conflict)).toMatchObject({ earlier: [{ requestId: "req-1" }] });
    expect(send("b")).toBe("key-3");
    send("a");
    expect(attempts.settle(conflict)).toEqual(conflict);
    expect(send("a")).toBe("key-4");
  });

  test("clearing a refusal leaves only an open doubt", () => {
    expect(withoutRefusal(refused)).toBeNull();
    expect(withoutRefusal({ ...refused, earlier: [{ requestId: "req-1" }] })).toEqual(failed);
    expect(withoutRefusal(failed)).toBe(failed);
    expect(withoutRefusal(null)).toBeNull();
  });
});
