import { createQueryClient } from "@/lib/query";
import { sendKeyed, storeOf } from "@/stock-core/useWriteOffs";
import { expect, test } from "vitest";

/** RTV-30: a late answer must not drop the key and body a newer send holds in the same slot. */
test("an older completion leaves a newer attempt in the slot", async () => {
  const store = storeOf(createQueryClient());
  let finish: (value: never) => void = () => {};
  const answer = new Promise<never>((done) => {
    finish = done;
  });
  const first = sendKeyed(
    store,
    "slot",
    () => answer,
    () => "a",
  );
  // Discarded, then a second request is sent and lost.
  store.held.delete("slot");
  await sendKeyed(
    store,
    "slot",
    () => Promise.reject(new Error("offline")),
    () => "a",
  );
  const newer = store.held.get("slot");
  finish({ status: 201, data: { id: "w1" } } as never);
  await first;
  expect(store.held.get("slot")).toBe(newer);
});

test("a wait keeps an earlier unanswered send unanswered, under a new key too", async () => {
  const store = storeOf(createQueryClient());
  await sendKeyed(
    store,
    "slot",
    () => Promise.reject(new Error("offline")),
    () => "a",
  );
  await sendKeyed(
    store,
    "slot",
    () => Promise.resolve({ status: 429, retryAfter: 300 } as never),
    () => "b",
  );
  expect(store.held.get("slot")?.unknown).toBe(true);
});
